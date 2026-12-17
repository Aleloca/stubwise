import { validateFlow } from "@stubwise/shared";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agentQuestions,
  applyClosure,
  aiJobs,
  backlogItems,
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectDecisions,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { roleInsert, seedEmailMessage, seedRepository, startTestDb } from "@stubwise/db/testing";
import { mailProposalCloseExecutor } from "@stubwise/notifications";
import { createTicket } from "../db/tickets.js";

/**
 * ⚠️ INVARIANTE DELLA FASE 5, VERIFICATA — **il registro decisioni non è mai
 * scritto dall'AI.**
 *
 * Le decisioni sono la fonte di verità sui FATTI compiuti da persone: le legge
 * la chat (come contesto), i Docs di progetto, il tool MCP e il brief
 * settimanale. Se una sola di quelle righe fosse prosa generata, tutto ciò che
 * ci si appoggia diventerebbe narrativa che cita sé stessa — e il brief, che è
 * narrativa dichiarata, sta esattamente in piedi perché il registro non lo è.
 *
 * Il test la verifica su DUE piani, perché nessuno dei due basta da solo:
 *
 *  - **a runtime**: `@anthropic-ai/sdk` — l'unica superficie AI raggiungibile
 *    dal server (`routes/chat-llm.ts`) — è mockato con delle spie, e i tre
 *    writer automatici girano davvero, contro un Postgres vero, fino a
 *    scrivere la loro riga. Le spie devono restare a zero;
 *  - **sul sorgente**: i quattro moduli del percorso non nominano nessun
 *    esecutore di agenti. Copre anche il caso che un domani il worker (dove
 *    vivono `runAgentText` e `runner.run`) diventasse importabile da qui.
 *
 * Chi aggiunge un "riassunto migliore" a una decisione fa fallire questo test.
 * È il punto: la riga giusta da cambiare non è questa, è quella scelta.
 *
 * ⚠️ ECCEZIONE, 3 dic 2026, decisione del maintainer: una proposta della posta
 * che una mail del thread dice FATTA si chiude da sola ESEGUENDO le sue
 * azioni, `record_decision` compresa. Quella riga del registro nasce dal
 * GIUDIZIO del modello («questa mail dice che è fatta»), senza una persona
 * (`decided_by_user_id` null, `auto: true` nel `source_ref`). Il TESTO resta
 * però un template (`decision.email.*`): il modello decide SE la riga nasce,
 * mai cosa dice. Lo verifica il caso «la chiusura automatica» qui sotto.
 */

const anthropicSpies = vi.hoisted(() => ({
  construct: vi.fn(),
  create: vi.fn(),
  stream: vi.fn(),
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: anthropicSpies.create, stream: anthropicSpies.stream };
    constructor(...args: unknown[]) {
      anthropicSpies.construct(...args);
    }
  },
}));

import { confirmClosure } from "./closures.js";
import { alreadyDoneMailProposal, confirmMailProposal } from "./mail-proposals-decide.js";
import { PROJECT_PERMISSIONS, type ProjectPermission } from "@stubwise/shared";
import { preApprovePlan, resolvePlan, type Actor } from "./jobs.js";
import { proceedWithProposal } from "./pulse.js";
import { answerQuestion } from "./questions.js";

let testDb: TestDb;
let db: Db;
let projectId: string;
let maintainer: Actor;
/** I permessi di progetto del maintainer (full admin: tutti). */
const LEAD: ReadonlySet<ProjectPermission> = new Set(PROJECT_PERMISSIONS);

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  ({ projectId } = await seedRepository(db));
  const [row] = await db
    .insert(users)
    .values({ email: `admin-${randomUUID()}@example.com`, passwordHash: "x", role: "admin" })
    .returning({ id: users.id, role: users.role });
  maintainer = { id: row!.id, role: row!.role };
}, 120_000);

afterAll(async () => {
  await testDb.stop();
});

async function seedTicket(title: string): Promise<string> {
  const ticket = await createTicket(db, {
    projectId,
    title,
    type: "bug",
    priority: "medium",
    source: "manual",
    actorId: null,
  });
  return ticket.id;
}

/** Nessuna delle spie AI è stata toccata da quando il test è iniziato. */
function expectNoAgentCalled(): void {
  expect(anthropicSpies.construct).not.toHaveBeenCalled();
  expect(anthropicSpies.create).not.toHaveBeenCalled();
  expect(anthropicSpies.stream).not.toHaveBeenCalled();
}

/** Le decisioni scritte per il ticket dato. */
async function decisionsOf(ticketId: string) {
  return db.select().from(projectDecisions).where(eq(projectDecisions.ticketId, ticketId));
}

describe("il registro decisioni non è mai scritto dall'AI — a runtime", () => {
  it("la risposta a una domanda scrive la decisione senza chiamare nessun agente", async () => {
    const ticketId = await seedTicket("Ticket con domanda");
    const [job] = await db
      .insert(aiJobs)
      .values({ ticketId, status: "awaiting_input", cliSessionId: "sess" })
      .returning({ id: aiJobs.id });
    await db.insert(agentQuestions).values({
      jobId: job!.id,
      ticketId,
      round: 1,
      question: "Quale formato per l'export?",
      options: [{ label: "CSV", consequence: "Nessuna dipendenza nuova" }, { label: "XLSX" }],
      allowFreeText: true,
    });

    expect(
      (await answerQuestion(db, { jobId: job!.id, actor: maintainer, answer: { optionIndex: 0 } }))
        .ok,
    ).toBe(true);

    expect(await decisionsOf(ticketId)).toHaveLength(1);
    expectNoAgentCalled();
  });

  it("l'approvazione del piano scrive la decisione senza chiamare nessun agente", async () => {
    const ticketId = await seedTicket("Ticket col piano");
    await db.insert(aiJobs).values({
      ticketId,
      status: "awaiting_plan_approval",
      planText: "## Piano\n1. Passo",
      // Il riassunto "in breve" ESISTE ed è generato: la decisione lo ignora.
      planSummary: "Riassunto scritto da un agente.",
      planApprovalRequired: true,
    });

    expect(
      (await resolvePlan(db, { ticketId, actor: { ...maintainer, permissions: LEAD }, mode: "execute" })).ok,
    ).toBe(true);

    const rows = await decisionsOf(ticketId);
    expect(rows).toHaveLength(1);
    // La prova che il riassunto generato non è entrato nel fatto registrato.
    expect(JSON.stringify(rows[0])).not.toContain("Riassunto scritto da un agente");
    expectNoAgentCalled();
  });

  it("la pre-approvazione del piano scrive la decisione senza chiamare nessun agente (fase 7, Task 3)", async () => {
    const ticketId = await seedTicket("Ticket col piano da pre-approvare");
    await db.update(tickets).set({ implementationPlan: "## Piano\n1. Passo" }).where(eq(tickets.id, ticketId));

    expect(
      (await preApprovePlan(db, { ticketId, actor: { ...maintainer, permissions: LEAD } })).ok,
    ).toBe(true);

    expect(await decisionsOf(ticketId)).toHaveLength(1);
    expectNoAgentCalled();
  });

  it("il «Procedi» del pulse scrive la decisione senza chiamare nessun agente", async () => {
    const [item] = await db
      .insert(backlogItems)
      .values({
        projectId,
        title: "Ricerca full-text nell'archivio",
        source: "manual",
        status: "ready",
        document: "# Design\n\nCorpo.",
        urgency: "high",
        effort: 2,
      })
      .returning({ id: backlogItems.id, title: backlogItems.title });
    const [row] = await db
      .insert(notifications)
      .values({
        userId: maintainer.id,
        projectId,
        kind: "project.pulse",
        status: "open",
        event: {
          kind: "project.pulse",
          pulseId: randomUUID(),
          proposals: [{ backlogItemId: item!.id, title: item!.title }],
        },
      })
      .returning({ id: notifications.id });

    const result = await proceedWithProposal(db, {
      notificationId: row!.id,
      actor: maintainer,
      optionIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(await decisionsOf(result.ticketId)).toHaveLength(1);
    expectNoAgentCalled();
  });

  it("la conferma di una proposta Google registra la decisione senza chiamare nessun agente", async () => {
    const ticketId = await seedTicket("Ticket dalla posta");
    const [workspace] = await db
      .insert(googleWorkspaces)
      .values({
        name: "Acme",
        domains: ["acme.test"],
        clientId: "client-id",
        clientSecretEncrypted: "blob",
      })
      .returning({ id: googleWorkspaces.id });
    const [account] = await db
      .insert(googleAccounts)
      .values({
        userId: maintainer.id,
        workspaceId: workspace!.id,
        email: `mailbox-${randomUUID()}@acme.test`,
        googleSub: `sub-${randomUUID()}`,
        refreshTokenEncrypted: "blob",
      })
      .returning({ id: googleAccounts.id });
    const [message] = await db
      .insert(emailMessages)
      .values({
        accountId: account!.id,
        gmailMessageId: `m-${randomUUID()}`,
        threadId: `t-${randomUUID()}`,
        fromAddress: "laura@cliente.test",
        receivedAt: new Date(),
        projectId,
        status: "proposed",
      })
      .returning({ id: emailMessages.id });
    // Revisione della #164: la posta si decide solo dalle proposte CONDIVISE
    // (`mail_recipients`, la classificazione nuova), con `confirmMailProposal`;
    // le card della posta di prima rispondono `already_handled`.
    const rfcMessageId = `<${randomUUID()}@cliente.test>`;
    const [emailProposal] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: message!.id,
        projectId,
        rfcMessageId,
        audience: "mail_recipients",
        status: "proposed",
        classification: {
          version: 2,
          summary: "Rinviamo il rilascio?",
          actions: [
            {
              type: "record_decision",
              args: {
                ticketId,
                // Anche il TITOLO dell'azione l'ha scritto il modello (1 dic
                // 2026): una stringa marcata che nel registro non deve comparire.
                title: "MARCATO-TITOLO-DEL-MODELLO",
                // Testo che, se finisse nel registro, farebbe fallire questo
                // stesso test: la conferma NON lo deve mai usare.
                decision: "Testo generato dal modello, mai usato nel registro.",
              },
            },
          ],
        },
      })
      .returning({ id: emailProposals.id });
    const [notification] = await db
      .insert(notifications)
      .values({ userId: maintainer.id, projectId, kind: "google.proposal", status: "open", event: { kind: "google.proposal", proposalId: emailProposal!.id } })
      .returning({ id: notifications.id });
    await db.insert(emailProposalRecipients).values({ proposalId: emailProposal!.id, userId: maintainer.id, notificationId: notification!.id });

    const result = await confirmMailProposal(db, { id: maintainer.id }, emailProposal!.id, {}, "it");
    expect(result).toMatchObject({ ok: true });

    const rows = await decisionsOf(ticketId);
    expect(rows).toHaveLength(1);
    // La prova che la prosa del classificatore non è entrata nel fatto
    // registrato: solo `from`/`subject`/l'etichetta templata dell'opzione.
    expect(JSON.stringify(rows[0])).not.toContain("Testo generato dal modello");
    // Sul CAMPO, non sugli import: né il titolo né la decisione del modello
    // in nessuna colonna della riga (titolo, decisione, riferimenti).
    expect(JSON.stringify(rows[0])).not.toContain("MARCATO-TITOLO-DEL-MODELLO");
    // E la riga dice comunque cosa è stato confermato: l'etichetta del tipo d'azione.
    expect(rows[0]!.decision).toContain("registrare la decisione");
    expectNoAgentCalled();
  });
});

describe("il registro decisioni non è mai scritto dall'AI — «Già fatta»", () => {
  it("«Già fatta» su una proposta della posta scrive la sua riga da template, senza chiamare nessun agente", async () => {
    const ticketId = await seedTicket("Ticket da segnare già fatto");
    const [workspace] = await db
      .insert(googleWorkspaces)
      .values({ name: "Acme", domains: ["acme.test"], clientId: "client-id", clientSecretEncrypted: "blob" })
      .returning({ id: googleWorkspaces.id });
    const [account] = await db
      .insert(googleAccounts)
      .values({ userId: maintainer.id, workspaceId: workspace!.id, email: `done-${randomUUID()}@acme.test`, googleSub: `sub-${randomUUID()}`, refreshTokenEncrypted: "blob" })
      .returning({ id: googleAccounts.id });
    const [message] = await db
      .insert(emailMessages)
      .values({ accountId: account!.id, gmailMessageId: `m-${randomUUID()}`, threadId: `t-${randomUUID()}`, fromAddress: "laura@cliente.test", subject: "Fatto", receivedAt: new Date(), projectId, status: "proposed" })
      .returning({ id: emailMessages.id });
    const [proposal] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: message!.id,
        projectId,
        rfcMessageId: `<${randomUUID()}@cliente.test>`,
        audience: "mail_recipients",
        status: "proposed",
        classification: {
          version: 2,
          summary: "Fatto",
          actions: [
            { type: "create_task", args: { title: "Prosa del modello come titolo", description: "", assigneeId: null, dueDate: null } },
            { type: "record_decision", args: { ticketId, title: "x", decision: "Testo generato dal modello, mai usato nel registro." } },
          ],
        },
      })
      .returning({ id: emailProposals.id });
    await db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: maintainer.id, notificationId: null });

    const result = await alreadyDoneMailProposal(db, { id: maintainer.id }, proposal!.id, {}, "it");
    expect(result).toMatchObject({ ok: true, status: "confirmed", alreadyDone: true });

    const [row] = await db.select().from(projectDecisions).where(eq(projectDecisions.sourceKey, `email:already_done:${proposal!.id}`));
    expect(row!.title).toBe("Già fatta: Fatto");
    // Né il testo né il titolo del modello: solo template, mittente, oggetto e codici.
    expect(JSON.stringify(row)).not.toContain("Testo generato dal modello");
    expect(JSON.stringify(row)).not.toContain("Prosa del modello");
    expectNoAgentCalled();
  });
});

describe("il registro decisioni non è mai scritto dall'AI — la chiusura automatica di una proposta (eccezione del 3 dic 2026)", () => {
  it("il `record_decision` di una proposta che una mail dice fatta nasce senza persona, col segno `auto`, da template, senza chiamare nessun agente", async () => {
    const [workspace] = await db
      .insert(googleWorkspaces)
      .values({ name: "Acme", domains: ["acme.test"], clientId: "client-id", clientSecretEncrypted: "blob" })
      .returning({ id: googleWorkspaces.id });
    const [account] = await db
      .insert(googleAccounts)
      .values({ userId: maintainer.id, workspaceId: workspace!.id, email: `auto-${randomUUID()}@acme.test`, googleSub: `sub-${randomUUID()}`, refreshTokenEncrypted: "blob" })
      .returning({ id: googleAccounts.id });
    const threadId = `t-${randomUUID()}`;
    const mail = (subject: string) =>
      db
        .insert(emailMessages)
        .values({ accountId: account!.id, gmailMessageId: `m-${randomUUID()}`, threadId, rfcMessageId: `<${randomUUID()}@cliente.test>`, fromAddress: "laura@cliente.test", subject, receivedAt: new Date() })
        .returning({ id: emailMessages.id, rfc: emailMessages.rfcMessageId });
    const [first] = await mail("Decisione");
    const [reply] = await mail("Re: Decisione");
    const [proposal] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: first!.id,
        projectId,
        rfcMessageId: first!.rfc,
        audience: "mail_recipients",
        status: "proposed",
        classification: { version: 2, summary: "x", actions: [{ type: "record_decision", args: { title: "Titolo scritto dal modello", decision: "Testo generato dal modello, mai usato nel registro." } }] },
      })
      .returning({ id: emailProposals.id });

    const result = await db.transaction((tx) =>
      applyClosure(tx, {
        target: { kind: "email_proposal", id: proposal!.id, projectId },
        source: { kind: "email", emailMessageId: reply!.id },
        auto: true,
        actorId: null,
        executeProposal: mailProposalCloseExecutor("it"),
      }),
    );
    expect(result).toMatchObject({ ok: true, execution: { executed: true } });

    const rows = await db.select().from(projectDecisions).where(sql`${projectDecisions.sourceRef}->>'proposalId' = ${proposal!.id}`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "email", decidedByUserId: null, sourceRef: { auto: true, byEmailMessageId: reply!.id } });
    expect(rows[0]!.title).toBe("Decisione dalla posta: Decisione");
    expect(JSON.stringify(rows[0])).not.toContain("dal modello");
    // Nessuna riga riassuntiva di «Già fatta»: nessuno ha deciso.
    expect(await db.select().from(projectDecisions).where(eq(projectDecisions.sourceKey, `email:already_done:${proposal!.id}`))).toEqual([]);
    expectNoAgentCalled();
  });
});

describe("il registro decisioni non è mai scritto dall'AI — la conferma di una chiusura", () => {
  it("«Chiudi» su una card «Sembra fatta» scrive la decisione da template, senza chiamare nessun agente", async () => {
    const [task] = await db
      .insert(tickets)
      .values({ projectId, number: 9001, title: "Task dalla posta", type: "task", priority: "medium", source: "email", ...roleInsert(projectId, "in_progress") })
      .returning({ id: tickets.id });
    // La fonte è una mail il cui estratto, se finisse nel registro, farebbe fallire il test.
    const mail = await seedEmailMessage(db);
    await db.update(emailMessages).set({ textExcerpt: "Estratto della mail, mai nel registro." }).where(eq(emailMessages.id, mail.messageId));
    const [card] = await db
      .insert(closures)
      .values({ projectId, targetKind: "task", targetId: task!.id, source: "email", sourceRef: mail.messageId, state: "suggested" })
      .returning({ id: closures.id });
    // La conferma rivalida: la task deve essere del THREAD della mail, cioè nata
    // da una proposta confermata del thread (`email_proposals.results`).
    const [threadMessage] = await db.select({ accountId: emailMessages.accountId, threadId: emailMessages.threadId }).from(emailMessages).where(eq(emailMessages.id, mail.messageId));
    const [origin] = await db
      .insert(emailMessages)
      .values({ accountId: threadMessage!.accountId, threadId: threadMessage!.threadId, gmailMessageId: `g-${randomUUID()}`, fromAddress: "cliente@acme.test", receivedAt: new Date(Date.now() - 60_000) })
      .returning({ id: emailMessages.id });
    await db.insert(emailProposals).values({
      emailMessageId: origin!.id,
      projectId,
      audience: "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "Riassunto del modello, mai nel registro.", actions: [] },
      results: [{ kind: "task", id: task!.id, code: null }],
    });
    const admin = { id: maintainer.id, instancePermissions: new Set(["instance.full_admin"]) } as unknown as Parameters<typeof confirmClosure>[1];

    const result = await confirmClosure(db, admin, card!.id);
    expect(result).toMatchObject({ ok: true });

    const rows = await decisionsOf(task!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe("closure");
    expect(JSON.stringify(rows[0])).not.toContain("Estratto della mail");
    expect(JSON.stringify(rows[0])).not.toContain("Riassunto del modello");
    expectNoAgentCalled();
  });
});

describe("il registro decisioni non è mai scritto dall'AI — sul sorgente", () => {
  /**
   * Nomi che indicano un ESECUTORE di agenti, non un dato già scritto. Non c'è
   * `planSummary`: leggere quella colonna sarebbe lecito, è metterla in una
   * decisione che non lo è — e quello lo copre il test a runtime qui sopra.
   */
  const AGENT_MARKERS = [
    "@anthropic-ai/sdk",
    "runAgentText",
    "runner.run",
    "createRunner",
    "@stubwise/worker",
  ];

  const MODULES = [
    "../../../../packages/db/src/decisions.ts",
    "./questions.ts",
    "./jobs.ts",
    "./pulse.ts",
    // Fase 6, Task 11: l'esecuzione delle proposte Google (email + calendario)
    // scrive nel registro decisioni (`record_decision`) da un template i18n,
    // mai dal testo che il classificatore ha suggerito — vedi il docblock del
    // modulo.
    "./google-proposal.ts",
    // Chat con Claude, fetta 3: l'esecutore delle azioni di Claude e le sue
    // proposte NON scrivono nel registro decisioni (confermare non è una
    // decisione registrata) e non nominano esecutori di agenti: eseguono
    // servizi delle rotte, mai un run. Il divieto di toccare il registro sta
    // in `claude-actions-never.test.ts` (`projectDecisions`, `recordDecision`).
    "../claude-actions/catalog.ts",
    "../claude-actions/execute.ts",
    "../claude-actions/proposals.ts",
    "../claude-actions/undo.ts",
    // Area 4, fetta 3: @Claude nella Chat. La chiamata, le risposte, le domande
    // e le loro proposte non scrivono nel registro decisioni (una domanda della
    // Chat non è una decisione del progetto) e il server non esegue agenti:
    // il turno è del worker.
    "../chat/claude.ts",
    "../chat/service.ts",
    // Area 6, F5a: le riunioni registrate in lettura. Il riassunto è
    // NARRATIVA (lo genera il worker, `apps/worker/src/google/meetings.ts`,
    // che a sua volta non tocca il registro: lo verifica `meetings.test.ts`).
    "./meetings.ts",
    // Review F5a, punto 4: chi conferma una proposta (anche di una riunione)
    // scrive nel registro da TEMPLATE (`decision.meeting.*`), mai un run.
    "./mail-proposals-decide.ts",
    // «Già fatta» (1 dic 2026): lo stato finale di ciò che nasce e la riga
    // del registro da TEMPLATE (`decision.alreadyDone.*`), per posta e calendario.
    // Dal 3 dic 2026 l'implementazione sta nel package (il server la ri-esporta).
    "./already-done.ts",
    "../../../../packages/notifications/src/already-done.ts",
    // 3 dic 2026: l'esecutore condiviso delle azioni di una proposta (conferma,
    // «Già fatta», chiusura automatica): `record_decision` da TEMPLATE, mai un run.
    "../../../../packages/notifications/src/mail-proposal-actions.ts",
    // Chiusure automatiche: la conferma di una card «Sembra fatta» scrive nel
    // registro da TEMPLATE (`decision.closure.*`), e lo scrittore unico delle
    // chiusure non esegue run (le automatiche non entrano nel registro).
    "./closures.ts",
    "../../../../packages/db/src/closures.ts",
    // Area 11, F5: lo scrittore delle modifiche di Claude alla doc di prodotto
    // (worker e risposte del server): applica FATTI già validati, non esegue
    // run e non scrive nel registro (`product-docs/job.test.ts` lo verifica
    // anche sui nomi delle tabelle).
    "../../../../packages/notifications/src/product-docs-write.ts",
    // Area 11, F5, Task 4: i segni e le domande di Claude. «Undo», «Update it»,
    // «Keep it» e «Open a request» sono gesti di una PERSONA, non decisioni del
    // registro, e non eseguono run.
    "./product-claude.ts",
    "./product-questions.ts",
    // Revisione di F5: l'origine della richiesta da una domanda e le card di Claude. Il lavoro del
    // worker (`product-docs/job.ts`) NON sta qui: esegue il modello per costruzione; che non scriva nel
    // registro lo controlla sul sorgente `product-docs/job.test.ts` («non scrive nel registro»).
    "./product-question-origin.ts",
    "./product-claude-cards.ts",
    // Area 11, F6: la prima versione (il server la accoda e la legge; la scrittura delle pagine è del package).
    "./product-first-version.ts",
    "./product-wireframes.ts",
    "../../../../packages/notifications/src/product-first-version.ts",
    // Sviluppo prodotti, fetta 4.2 (D11): «registra decisione» delle automazioni. I testi sono
    // i modelli di chi costruisce coi dati del flusso; un dato di Claude è un errore
    // di configurazione (`claude_in_decision`). Il piano, l'effetto e lo scrittore
    // delle richieste non nominano esecutori.
    "../../../../packages/shared/src/automations/plans.ts",
    "../../../../packages/notifications/src/decision-requests.ts",
    "../../../worker/src/automations/effects.ts",
  ];

  it.each(MODULES)("%s non nomina nessun esecutore di agenti", async (relative) => {
    const source = await readFile(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    for (const marker of AGENT_MARKERS) {
      expect(source).not.toContain(marker);
    }
  });
});

describe("il registro decisioni non è mai scritto dall'AI — «registra decisione» delle automazioni (sviluppo prodotti, fetta 4.2, D11)", () => {
  it("l'effetto delle automazioni non chiama il passo di Claude: il suo esecutore sta altrove", async () => {
    const source = await readFile(fileURLToPath(new URL("../../../worker/src/automations/effects.ts", import.meta.url)), "utf8");
    for (const marker of ["callClaudeModel", "claude-step", "claudeStep(", "fakeClaude"]) expect(source).not.toContain(marker);
    // Uno scrittore solo, col source `automation` e la chiave di passo e giro.
    expect(source).toContain('source: "automation"');
  });

  it("un flusso che manda un campo di Claude nel registro non si pubblica (`claude_in_decision`)", () => {
    const issues = validateFlow(
      {
        trigger: { kind: "manual" },
        titleTemplate: "T",
        steps: [
          { id: "cl", kind: "claude", instruction: "Riassumi", inputs: [], outcomes: [], fields: [{ key: "sintesi", label: "Sintesi", type: "text" }], branches: {} },
          { id: "r", kind: "recordDecision", title: "T", decision: "{{sintesi}}", context: "", consequences: "", taskKey: null, decidedBy: null, approval: { mode: "auto" } },
        ],
      },
      { sources: [], canApprove: () => true, projectId: "p" },
    );
    expect(issues.map((i) => i.code)).toContain("claude_in_decision");
  });
});
