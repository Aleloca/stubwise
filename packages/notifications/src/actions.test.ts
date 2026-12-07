import { describe, expect, it } from "vitest";
import {
  actionsFor,
  actorAllows,
  isAdminOnlyKind,
  kindOffers,
  KINDS_WITH_OPTIONS,
  openUrl,
  stateAllows,
  type ActionActor,
  type ActionId,
} from "./actions.js";
import { PRESET_ROLES, type ProjectPermission } from "@stubwise/shared";
import { sampleEvents, type NotificationEvent, type NotificationKind } from "./format.js";

/**
 * Test PURI del catalogo delle azioni: nessun DB, nessun container.
 *
 * Provenienza: questi casi stavano in `apps/server/src/services/inbox.test.ts`
 * (che gira su un Postgres reale via testcontainers). Con `actionsFor` spostata
 * qui — la usa anche il worker per i bottoni del DM Slack — sono stati SPOSTATI
 * (non duplicati): il servizio inbox continua a ri-esportare la funzione, ma i
 * suoi test coprono ciò che ha davvero bisogno del DB (executeAction, listInbox).
 */

/** I permessi di un ruolo preset di progetto: chi agisce li ha NEL progetto della card. */
function preset(key: string): ReadonlySet<ProjectPermission> {
  const role = PRESET_ROLES.find((r) => r.key === key);
  if (!role) throw new Error(`preset ${key} assente`);
  return new Set(role.permissions as ProjectPermission[]);
}

// Il «maintainer» è chi ha `plans.approve` nel progetto (Project Lead, anche
// senza essere full admin); l'«operatore» è il Legacy Member della conversione.
const maintainer: ActionActor = { id: "u-admin", permissions: preset("project_lead") };
const operator: ActionActor = { id: "u-member", permissions: preset("legacy_member") };

describe("actionsFor", () => {
  it("job.plan_review in attesa + admin → approva, rifiuta, apri, snooze, gestita", () => {
    expect(
      actionsFor(
        { kind: "job.plan_review", requestedByUserId: null },
        "awaiting_plan_approval",
        maintainer,
      ),
    ).toEqual(["approve_plan", "reject_plan", "open", "snooze", "handled"]);
  });

  it("job.plan_review in attesa + member → nessuna decisione sul piano", () => {
    expect(
      actionsFor(
        { kind: "job.plan_review", requestedByUserId: null },
        "awaiting_plan_approval",
        operator,
      ),
    ).toEqual(["open", "snooze", "handled"]);
  });

  it("job.plan_review con job già in lavorazione → niente approve/reject nemmeno all'admin", () => {
    expect(
      actionsFor({ kind: "job.plan_review", requestedByUserId: null }, "fixing", maintainer),
    ).toEqual(["open", "snooze", "handled"]);
  });

  it("job.budget_held → relaunch solo all'admin", () => {
    expect(
      actionsFor({ kind: "job.budget_held", requestedByUserId: null }, "held", maintainer),
    ).toEqual(["relaunch", "open", "snooze", "handled"]);
    expect(
      actionsFor({ kind: "job.budget_held", requestedByUserId: null }, "held", operator),
    ).toEqual(["open", "snooze", "handled"]);
  });

  it("job.held → relaunch anche al member", () => {
    expect(actionsFor({ kind: "job.held", requestedByUserId: null }, "held", operator)).toEqual([
      "relaunch",
      "open",
      "snooze",
      "handled",
    ]);
  });

  it("job.failed e job.pr_closed → relaunch a tutti", () => {
    expect(
      actionsFor({ kind: "job.failed", requestedByUserId: null }, "failed", operator),
    ).toContain("relaunch");
    expect(
      actionsFor({ kind: "job.pr_closed", requestedByUserId: null }, "pr_merged", operator),
    ).toContain("relaunch");
  });

  it("job.failed con l'ultimo job del ticket in volo → niente relaunch", () => {
    expect(
      actionsFor({ kind: "job.failed", requestedByUserId: null }, "queued", maintainer),
    ).toEqual(["open", "snooze", "handled"]);
  });

  it("job.failed con l'ultimo job fermo su una domanda → niente relaunch", () => {
    // `awaiting_input` è uno stato IN VOLO: il job non è finito, aspetta una
    // risposta e tiene viva la sessione CLI da riprendere. Rilanciarlo la
    // butterebbe via. Se sparisse da `IN_FLIGHT_JOB_STATUSES`, qui comparirebbe
    // un `relaunch` che non deve esistere.
    expect(
      actionsFor({ kind: "job.failed", requestedByUserId: null }, "awaiting_input", maintainer),
    ).toEqual(["open", "snooze", "handled"]);
  });

  it("job.awaiting_input: il RICHIEDENTE (anche member) può rispondere", () => {
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: operator.id },
        "awaiting_input",
        operator,
      ),
    ).toEqual(["answer", "open", "snooze"]);
  });

  it("job.awaiting_input: un ALTRO member non può rispondere (è identità, non ruolo)", () => {
    const estraneo: ActionActor = { id: "u-altro-member", permissions: preset("legacy_member") };
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: operator.id },
        "awaiting_input",
        estraneo,
      ),
    ).toEqual(["open", "snooze"]);
  });

  it("job.awaiting_input: l'admin può rispondere anche se non è il richiedente", () => {
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: operator.id },
        "awaiting_input",
        maintainer,
      ),
    ).toEqual(["answer", "open", "snooze"]);
  });

  it("job.awaiting_input di un run dell'automazione (nessun richiedente): solo l'admin risponde", () => {
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: null },
        "awaiting_input",
        maintainer,
      ),
    ).toEqual(["answer", "open", "snooze"]);
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: null },
        "awaiting_input",
        operator,
      ),
    ).toEqual(["open", "snooze"]);
  });

  it("job.awaiting_input con il job ripartito (non più in attesa) → niente answer", () => {
    expect(
      actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: operator.id },
        "fixing",
        operator,
      ),
    ).toEqual(["open", "snooze"]);
    expect(
      actionsFor({ kind: "job.awaiting_input", requestedByUserId: operator.id }, null, maintainer),
    ).toEqual(["open", "snooze"]);
  });

  it("job.awaiting_input NON offre `handled`: una domanda si chiude solo rispondendo", () => {
    for (const actor of [maintainer, operator]) {
      const actions = actionsFor(
        { kind: "job.awaiting_input", requestedByUserId: operator.id },
        "awaiting_input",
        actor,
      );
      expect(actions).not.toContain("handled");
      expect(actions).toContain("open");
      expect(actions).toContain("snooze");
    }
    // Il catalogo lo dice anche fuori da `actionsFor`: la rotta `handled` su
    // questo kind è una richiesta senza senso, non un permesso mancante.
    expect(kindOffers("job.awaiting_input", "handled")).toBe(false);
    expect(kindOffers("job.plan_review", "handled")).toBe(true);
  });

  it("project.pulse: il catalogo offre `answer` ed è ARCHIVIABILE (ignorare un suggerimento si può)", () => {
    // Il contrapposto della domanda dell'agente: là `handled` è negata perché
    // archiviarla lascerebbe un job fermo, qui non c'è nessun job dietro e non
    // dare seguito a una proposta è una risposta legittima.
    expect(kindOffers("project.pulse", "answer")).toBe(true);
    expect(kindOffers("project.pulse", "handled")).toBe(true);
    expect(kindOffers("project.pulse", "relaunch")).toBe(false);
    expect(kindOffers("project.pulse", "approve_plan")).toBe(false);
  });

  it("project.brief: informativo e ARCHIVIABILE — nessuna decisione da prendere", () => {
    // Il brief si legge; non chiede niente a nessuno. Al contrario del pulse
    // (che ha la stessa ancora al progetto) non offre `answer`.
    expect(kindOffers("project.brief", "answer")).toBe(false);
    expect(kindOffers("project.brief", "handled")).toBe(true);
    expect(kindOffers("project.brief", "open")).toBe(true);
    expect(kindOffers("project.brief", "snooze")).toBe(true);
    expect(kindOffers("project.brief", "relaunch")).toBe(false);
    expect(kindOffers("project.brief", "approve_plan")).toBe(false);
  });

  it("kind informativi → solo apri, snooze, gestita", () => {
    for (const kind of [
      "job.pr_opened",
      "review.completed",
      "ticket.created",
      "docs.limit_paused",
      "monitor.alert",
      "monitor.recovered",
    ] as const) {
      expect(actionsFor({ kind, requestedByUserId: null }, null, maintainer)).toEqual([
        "open",
        "snooze",
        "handled",
      ]);
    }
  });
});

/**
 * `answer` NON è più l'azione di un solo kind: la offre ogni kind CON OPZIONI.
 * I due che ci sono oggi la trattano in modo diverso su entrambi i predicati —
 * stato (la domanda vuole un job fermo, il pulse no) e attore (la domanda è
 * rivolta al richiedente, il pulse a tutti i destinatari) — e la tabella qui
 * sotto è il posto dove le due colonne si leggono affiancate.
 */
describe("`answer` per kind", () => {
  const estraneo: ActionActor = { id: "u-estraneo", permissions: preset("legacy_member") };

  it("il Set dei kind con opzioni e il catalogo dicono la stessa cosa", () => {
    // Il Set accende i bottoni delle opzioni (card web, blocchi Slack); il
    // catalogo decide l'azione. Divergerebbero in silenzio: un kind nel Set che
    // non offre `answer` mostrerebbe bottoni che danno sempre errore.
    expect([...KINDS_WITH_OPTIONS].sort()).toEqual([
      "google.proposal",
      "google.proposal_handed",
      "job.awaiting_input",
      "project.pulse",
    ]);
    // Nel Set ⇒ offre `answer`: bottoni che portano a un'azione che esiste.
    for (const kind of KINDS_WITH_OPTIONS) expect(kindOffers(kind, "answer")).toBe(true);
    // E il contrario, che è il verso pericoloso: un kind che offre `answer`
    // senza essere nel Set avrebbe l'azione ma nessun modo di sceglierne
    // l'opzione — card e DM mostrerebbero solo testo. `sampleEvents` è
    // l'elenco esaustivo dei kind (un esempio per ciascuno, verificato in
    // format.test.ts), così un kind aggiunto domani passa comunque di qui.
    for (const { kind } of sampleEvents("https://stubwise.test")) {
      expect(KINDS_WITH_OPTIONS.has(kind)).toBe(kindOffers(kind, "answer"));
    }
  });

  const TABELLA: {
    kind: NotificationKind;
    jobStatus: string | null;
    /** Azioni attese per il MAINTAINER, che è chi ne vede di più. */
    attese: ActionId[];
  }[] = [
    // Domanda dell'agente: `answer` solo col job davvero fermo su una domanda.
    {
      kind: "job.awaiting_input",
      jobStatus: "awaiting_input",
      attese: ["answer", "open", "snooze"],
    },
    { kind: "job.awaiting_input", jobStatus: "fixing", attese: ["open", "snooze"] },
    // Pulse: nessun job dietro (`jobStatus` è per forza null) e `answer` c'è
    // comunque — lo stato che conta è quello della NOTIFICA, e lo verifica il
    // servizio che esegue l'azione, non il catalogo.
    { kind: "project.pulse", jobStatus: null, attese: ["answer", "open", "snooze", "handled"] },
    // Proposta dalla posta: stessa forma del pulse — nessun job dietro, quindi
    // `answer` c'è comunque — ma il pubblico è UNO SOLO (audience
    // `mailbox_owner`). Archiviabile: non dare seguito a una email è una
    // risposta legittima, e dietro non c'è nessun job fermo ad aspettare.
    {
      kind: "google.proposal",
      jobStatus: null,
      attese: ["answer", "open", "snooze", "handled"],
    },
    // Brief: nessun job e nessuna decisione — solo l'igiene dell'inbox.
    { kind: "project.brief", jobStatus: null, attese: ["open", "snooze", "handled"] },
    // Kind senza opzioni: `answer` non compare in nessuno stato.
    {
      kind: "job.plan_review",
      jobStatus: "awaiting_plan_approval",
      attese: ["approve_plan", "reject_plan", "open", "snooze", "handled"],
    },
    { kind: "ticket.created", jobStatus: null, attese: ["open", "snooze", "handled"] },
  ];

  it.each(TABELLA)("$kind con job $jobStatus → $attese", ({ kind, jobStatus, attese }) => {
    expect(actionsFor({ kind, requestedByUserId: null }, jobStatus, maintainer)).toEqual(attese);
  });

  it("il pulse la offre a ogni destinatario che può avviare un run, non solo al maintainer", () => {
    // La proposta è rivolta a tutti quelli che l'hanno ricevuta (audience
    // broadcast) e possono avviare un run (`runs.start`): l'ownership della
    // riga di notifica la verifica `executeAction`.
    const pulse = { kind: "project.pulse", requestedByUserId: null } as const;
    for (const actor of [maintainer, operator, estraneo]) {
      expect(actionsFor(pulse, null, actor)).toEqual(["answer", "open", "snooze", "handled"]);
      expect(actorAllows(pulse, "answer", actor)).toBe(true);
    }
  });

  it("la proposta dalla posta la offre al destinatario, qualunque permesso abbia", () => {
    // ⚠️ Il destinatario di `google.proposal` è UNO: il proprietario della
    // casella (audience `mailbox_owner`), che quasi sempre è un operatore.
    // Chiedere il ruolo admin toglierebbe la proposta proprio all'unica persona
    // a cui è rivolta — e la darebbe a nessun altro, perché nessun altro la
    // riceve. Il controllo che conta ("questa riga è tua") è il `WHERE`
    // sull'utente in `executeAction`.
    const proposta = { kind: "google.proposal", requestedByUserId: null } as const;
    for (const actor of [maintainer, operator, estraneo]) {
      expect(actionsFor(proposta, null, actor)).toEqual(["answer", "open", "snooze", "handled"]);
      expect(actorAllows(proposta, "answer", actor)).toBe(true);
    }
  });

  it("stateAllows: solo la domanda dell'agente guarda lo stato del job", () => {
    expect(stateAllows("job.awaiting_input", "answer", "awaiting_input")).toBe(true);
    expect(stateAllows("job.awaiting_input", "answer", "fixing")).toBe(false);
    expect(stateAllows("job.awaiting_input", "answer", null)).toBe(false);
    // Il pulse passa sempre: non c'è nessun job di cui leggere lo stato.
    expect(stateAllows("project.pulse", "answer", null)).toBe(true);
    // E la proposta dalla posta pure, per la stessa ragione: sono i due kind
    // di `KINDS_WITHOUT_JOB`. Ciò che deve essere ancora aperto è la RIGA.
    expect(stateAllows("google.proposal", "answer", null)).toBe(true);
    // Le altre azioni non cambiano comportamento col kind.
    expect(stateAllows("project.pulse", "relaunch", "queued")).toBe(false);
    expect(stateAllows("job.plan_review", "approve_plan", "awaiting_plan_approval")).toBe(true);
  });
});

describe("actorAllows su answer", () => {
  it("richiedente o admin, chiunque altro no", () => {
    const domanda = { kind: "job.awaiting_input", requestedByUserId: operator.id } as const;
    expect(actorAllows(domanda, "answer", operator)).toBe(true);
    expect(actorAllows(domanda, "answer", maintainer)).toBe(true);
    expect(actorAllows(domanda, "answer", { id: "u-altro", permissions: preset("legacy_member") })).toBe(false);
  });

  it("`answer` non esiste sugli altri kind, nemmeno per l'admin", () => {
    expect(
      actorAllows(
        { kind: "job.plan_review", requestedByUserId: maintainer.id },
        "answer",
        maintainer,
      ),
    ).toBe(false);
  });
});

describe("openUrl: i link derivati a lettura (revisione dei link, I4)", () => {
  const B = "https://stubwise.test";
  const sample = (kind: string) => sampleEvents("https://x.test").find((e) => e.kind === kind)!;
  // Card di PRIMA: nel jsonb i link del web vecchio. Il link deve venire dai codici di adesso.
  const legacy = <T extends object>(event: T, patch: Record<string, unknown>) => ({ ...event, ...patch }) as T;

  it("pulse → le richieste del progetto; brief → la panoramica col brief aperto; proposta passata → la panoramica", () => {
    const ctx = { projectCode: "TRI2" };
    expect(openUrl(legacy(sample("project.pulse"), { projectUrl: `${B}/backlog?projectId=p1` }), B, ctx)).toBe(`${B}/#/p/TRI2/requests`);
    const brief = sample("project.brief") as { briefId: string };
    expect(openUrl(legacy(sample("project.brief"), { projectUrl: `${B}/projects/p1/roadmap` }), B, ctx)).toBe(`${B}/#/p/TRI2/overview?brief=${brief.briefId}`);
    expect(openUrl(legacy(sample("google.proposal_handed"), { projectUrl: `${B}/projects/p1` }), B, ctx)).toBe(`${B}/#/p/TRI2/overview`);
  });

  it("Docs → lo spazio del repository (lo slug), o i Docs del progetto senza slug", () => {
    for (const kind of ["docs.limit_paused", "docs.nightly_attention"]) {
      const old = legacy(sample(kind), { docsUrl: `${B}/docs/8b1f6c2e-1111-4222-8333-444455556666` });
      expect(openUrl(old, B, { projectCode: "TRI2", repositorySlug: "web" })).toBe(`${B}/#/p/TRI2/docs/web`);
      expect(openUrl(old, B, { projectCode: "TRI2" })).toBe(`${B}/#/p/TRI2/docs`);
    }
  });

  it("request.created → la voce nelle richieste (backlog) o la task (bug, funzionalità)", () => {
    const backlog = legacy(sample("request.created"), { requestKind: "backlog", backlogItemId: "i1", url: `${B}/backlog/i1` });
    expect(openUrl(backlog, B, { projectCode: "TRI2" })).toBe(`${B}/#/p/TRI2/requests?request=i1`);
    const bug = legacy(sample("request.created"), { requestKind: "bug", backlogItemId: undefined, url: `${B}/tickets/t1` });
    expect(openUrl(bug, B, { taskCode: "TRI2-4" })).toBe(`${B}/#/p/TRI2/tasks?task=TRI2-4`);
  });

  it("server.diagnosis_ready → la task della diagnosi, o il server nel progetto", () => {
    const withTask = legacy(sample("server.diagnosis_ready"), { taskCode: "TRI2-9" });
    expect(openUrl(withTask, B, {})).toBe(`${B}/#/p/TRI2/tasks?task=TRI2-9`);
    const manual = legacy(sample("server.diagnosis_ready"), { taskCode: null });
    expect(openUrl(manual, B, { projectCode: "TRI2", serverCode: "SRV-3" })).toBe(`${B}/#/p/TRI2/servers/SRV-3`);
  });

  it("senza codici (oggetto sparito) o senza PUBLIC_URL resta il link dell'evento, mai /p//", () => {
    const pulse = sample("project.pulse") as { projectUrl: string };
    expect(openUrl(pulse as never, B, {})).toBe(pulse.projectUrl);
    expect(openUrl(pulse as never, undefined, { projectCode: "TRI2" })).toBe(pulse.projectUrl);
    // Anche le card di una task (e request.created senza voce): senza radice
    // pubblica un link derivato sarebbe RELATIVO, e l'app e le push non lo aprono.
    for (const event of sampleEvents("https://x.test").filter((e) => ["ticket.created", "job.failed", "request.created"].includes(e.kind))) {
      const url = openUrl({ ...event, backlogItemId: null } as never, undefined, { taskCode: "TRI2-4", projectCode: "TRI2" });
      expect(url, event.kind).toMatch(/^https:\/\/x\.test\//);
    }
  });
});

describe("openUrl: le card di una task, anche quelle di prima (ritiro del web vecchio)", () => {
  it("job.* e ticket.created col codice della task aprono la task nella nuova app, anche con /tickets/:id del web vecchio nel jsonb; senza codice resta il link dell'evento", () => {
    for (const event of sampleEvents("https://x.test").filter((e) => ["ticket.created", "job.held", "job.failed", "job.plan_review", "job.budget_held", "job.pr_closed"].includes(e.kind))) {
      const legacy = { ...event, ticketUrl: "https://stubwise.test/tickets/7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff" } as typeof event;
      expect(openUrl(legacy, "https://stubwise.test", { taskCode: "ACQ-12" })).toBe("https://stubwise.test/#/p/ACQ/tasks?task=ACQ-12");
      expect(openUrl(legacy, "https://stubwise.test")).toBe("https://stubwise.test/tickets/7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff");
    }
  });

  it("member.added porta ai membri del progetto nella nuova app (non a #/projects/<id>/members, che non è una rotta)", () => {
    const event = sampleEvents("https://x.test").find((e) => e.kind === "member.added")!;
    expect(openUrl(event, "https://stubwise.test")).toBe(`https://stubwise.test/#/p/${(event as { projectCode: string }).projectCode}/settings/members`);
  });
});

describe("chiusure automatiche: closure.applied (design §5)", () => {
  const applied = sampleEvents("https://x.test").find((e) => e.kind === "closure.applied")!;

  it("solo `open` e l'igiene: nessuna decisione sulla card («Riapri» sta sulla voce)", () => {
    expect(kindOffers("closure.applied", "approve_plan")).toBe(false);
    expect(kindOffers("closure.applied", "handled")).toBe(true);
  });

  it("«Apri» porta alla task (col codice di adesso se c'è) o alla richiesta nella nuova app; senza radice pubblica nessun link", () => {
    expect(openUrl(applied, "https://stubwise.test", { taskCode: "ACQ-9" })).toBe("https://stubwise.test/#/p/ACQ/tasks?task=ACQ-9");
    expect(openUrl(applied, "https://stubwise.test")).toBe("https://stubwise.test/#/p/NEG/tasks?task=NEG-57");
    const req = { ...applied, targetKind: "request", targetCode: "NEG-R3" } as typeof applied;
    expect(openUrl(req, "https://stubwise.test")).toMatch(/^https:\/\/stubwise\.test\/#\/p\/NEG\/requests/);
    expect(openUrl(applied)).toBe("");
  });
});

describe("openUrl", () => {
  it("gli eventi il cui soggetto è la PR portano alla PR, gli altri al ticket", () => {
    expect(
      openUrl({
        kind: "job.pr_opened",
        ticketNumber: 1,
        ticketTitle: "t",
        projectName: "p",
        prUrl: "https://git.test/pr/1",
        ticketUrl: "https://stubwise.test/tickets/1",
      }),
    ).toBe("https://git.test/pr/1");
    expect(
      openUrl({
        kind: "job.pr_closed",
        ticketNumber: 1,
        ticketTitle: "t",
        projectName: "p",
        prUrl: "https://git.test/pr/1",
        ticketUrl: "https://stubwise.test/tickets/1",
      }),
    ).toBe("https://stubwise.test/tickets/1");
  });

  it("docs.nightly_attention non ha ticket: `Apri` porta ai Docs del repository", () => {
    expect(
      openUrl({
        kind: "docs.nightly_attention",
        reason: "item_failing",
        repositoryId: "r1",
        repositoryName: "api",
        projectId: "p1",
        projectName: "Apollo",
        night: "2026-10-16",
        docsUrl: "https://stubwise.test/docs/r1",
      }),
    ).toBe("https://stubwise.test/docs/r1");
  });

  it("request.created: `Apri` porta alla pagina del ticket o della voce, e solo admin", () => {
    const event = {
      kind: "request.created" as const,
      requestKind: "backlog" as const,
      projectId: "p1",
      projectName: "Apollo",
      title: "Idea",
      requesterEmail: "m@example.com",
      merged: false,
      url: "https://stubwise.test/backlog/b1",
    };
    expect(openUrl(event)).toBe("https://stubwise.test/backlog/b1");
    expect(
      actionsFor({ kind: "request.created", requestedByUserId: null }, null, maintainer),
    ).toEqual(["open", "snooze", "handled"]);
    // Rivolto ai soli admin dal routing, ma senza decisione riservata: se
    // fosse adminOnly, le UI lo metterebbero in «in attesa di un maintainer».
    expect(isAdminOnlyKind("request.created")).toBe(false);
  });

  it("decisioni, attività, pianificazione e assegnazione portano alla task nella nuova app, dal codice derivato a lettura", () => {
    for (const event of sampleEvents("https://x.test").filter((e) =>
      ["decision.requested", "decision.answered", "ticket.activity", "planning.changed", "task.assigned"].includes(e.kind),
    )) {
      expect(openUrl(event, "https://stubwise.test/", { taskCode: "ACQ-12" })).toBe("https://stubwise.test/#/p/ACQ/tasks?task=ACQ-12");
      // Senza codice (task sparita) o senza PUBLIC_URL nessun link: mai il web vecchio.
      expect(openUrl(event, "https://stubwise.test/")).toBe("");
      expect(openUrl(event)).toBe("");
      expect(actionsFor({ kind: event.kind, requestedByUserId: null }, null, maintainer)).toEqual([
        "open",
        "snooze",
        "handled",
      ]);
    }
  });

  it("security.alert porta a Impostazioni → Sicurezza, con l'URL ASSOLUTO di PUBLIC_URL", () => {
    const event = { kind: "security.alert" as const, subject: "locked" as const, actorEmail: null };
    // Assoluto: lo stesso link va nel bottone del DM Slack, fuori dalla SPA.
    expect(openUrl(event, "https://stubwise.test")).toBe("https://stubwise.test/#/preferences/security");
    // Uno slash finale nella configurazione non raddoppia.
    expect(openUrl(event, "https://stubwise.test/")).toBe("https://stubwise.test/#/preferences/security");
    // Senza PUBLIC_URL nessun link: la stringa vuota che inbox e DM scartano.
    expect(openUrl(event)).toBe("");
  });

  it("il pulse non ha ticket: `Apri` porta alla pagina backlog del progetto", () => {
    expect(
      openUrl({
        kind: "project.pulse",
        pulseId: "1c9e4f70-5555-4666-8777-888899990000",
        projectName: "webapp",
        projectUrl: "https://stubwise.test/projects/p1/backlog",
        idleDays: 3,
        question: "Da quale proposta partiamo?",
        options: [{ label: "Export CSV" }],
        recommendedIndex: 0,
        allowFreeText: false,
        proposals: [
          {
            backlogItemId: "aa11bb22-1111-4222-8333-444455556666",
            title: "Export CSV",
            urgency: "high",
            effort: 2,
          },
        ],
      }),
    ).toBe("https://stubwise.test/projects/p1/backlog");
  });
});

describe("actorAllows per permesso di progetto", () => {
  const developer: ActionActor = { id: "u-dev", permissions: preset("developer") };
  const contributor: ActionActor = { id: "u-contrib", permissions: preset("contributor") };
  const outsider: ActionActor = { id: "u-out", permissions: null };

  it("approvare un piano vuole `plans.approve`: Developer no, Project Lead sì", () => {
    const piano = { kind: "job.plan_review", requestedByUserId: null } as const;
    expect(actorAllows(piano, "approve_plan", developer)).toBe(false);
    expect(actorAllows(piano, "reject_plan", developer)).toBe(false);
    expect(actorAllows(piano, "approve_plan", maintainer)).toBe(true);
    expect(actorAllows(piano, "approve_plan", outsider)).toBe(false);
  });

  it("rilanciare vuole `runs.start`; sbloccare un fermo per budget `plans.approve`", () => {
    const fallito = { kind: "job.failed", requestedByUserId: null } as const;
    expect(actorAllows(fallito, "relaunch", developer)).toBe(true);
    expect(actorAllows(fallito, "relaunch", contributor)).toBe(false);
    expect(actorAllows({ kind: "job.held", requestedByUserId: null }, "relaunch", developer)).toBe(true);
    const budget = { kind: "job.budget_held", requestedByUserId: null } as const;
    expect(actorAllows(budget, "relaunch", developer)).toBe(false);
    expect(actorAllows(budget, "relaunch", maintainer)).toBe(true);
  });

  it("la domanda dell'agente: il richiedente solo finché vede il progetto", () => {
    const domanda = { kind: "job.awaiting_input", requestedByUserId: "u-req" } as const;
    expect(actorAllows(domanda, "answer", { id: "u-req", permissions: preset("contributor") })).toBe(true);
    expect(actorAllows(domanda, "answer", { id: "u-req", permissions: null })).toBe(false);
    // Chi ha `plans.approve` la sblocca per lui; un Developer no.
    expect(actorAllows(domanda, "answer", maintainer)).toBe(true);
    expect(actorAllows(domanda, "answer", developer)).toBe(false);
  });

  it("il pulse vuole `runs.start` (fa nascere un ticket e un run); la proposta dalla posta nessuno", () => {
    const pulse = { kind: "project.pulse", requestedByUserId: null } as const;
    expect(actorAllows(pulse, "answer", developer)).toBe(true);
    expect(actorAllows(pulse, "answer", contributor)).toBe(false);
    expect(actorAllows(pulse, "answer", outsider)).toBe(false);
    const proposta = { kind: "google.proposal", requestedByUserId: null } as const;
    expect(actorAllows(proposta, "answer", outsider)).toBe(true);
  });

  it("l'igiene non chiede permessi", () => {
    const piano = { kind: "job.plan_review", requestedByUserId: null } as const;
    expect(actorAllows(piano, "snooze", outsider)).toBe(true);
    expect(actorAllows(piano, "handled", contributor)).toBe(true);
  });
});

describe("isAdminOnlyKind", () => {
  it("è true solo per i kind con almeno una decisione adminOnly", () => {
    // Gli unici due nel catalogo oggi (job.plan_review, job.budget_held) —
    // scritti qui esplicitamente, non ricavati dal catalogo stesso: un test
    // che rilegge `CATALOG_FOR_KIND` per costruire la sua stessa aspettativa
    // non scoprirebbe mai un errore nel catalogo.
    expect(isAdminOnlyKind("job.plan_review")).toBe(true);
    expect(isAdminOnlyKind("job.budget_held")).toBe(true);
    const allKinds = sampleEvents("https://stubwise.test").map((event) => event.kind);
    const nonAdminKinds = allKinds.filter(
      (kind) => kind !== "job.plan_review" && kind !== "job.budget_held",
    );
    for (const kind of nonAdminKinds) {
      expect(isAdminOnlyKind(kind)).toBe(false);
    }
  });
});

describe("openUrl, area 11 F2: la doc di prodotto", () => {
  it("apre la pagina nell'app nuova dai codici; senza PUBLIC_URL niente link", () => {
    const mention = sampleEvents("https://app.example.com").find((e) => e.kind === "product_doc.mention")!;
    expect(openUrl(mention, "https://app.example.com/")).toBe("https://app.example.com/#/p/NEG/docs/product/NEG-D12");
    expect(openUrl(mention)).toBe("");
  });
});

describe("openUrl: il webhook spento di una chiave (fetta 3 delle API pubbliche)", () => {
  it("porta alla pagina del webhook, non all'elenco delle chiavi: la radice la sceglie l'app a lettura", () => {
    const B = "https://app.example.com";
    const event = sampleEvents(B).find((e) => e.kind === "api_key.webhook_disabled") as Extract<NotificationEvent, { kind: "api_key.webhook_disabled" }>;
    expect(openUrl(event, B)).toBe(`${B}/#/api-keys/${event.keyId}/webhooks/${event.webhookId}`);
  });
});
