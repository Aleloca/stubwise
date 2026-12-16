import { randomUUID } from "node:crypto";
import { automationRunInputs, automationRunLog, automationRuns, automations, automationVersions, customFieldGroups, customFields, emailMessages, projectTaskTypes, googleAccounts, googleWorkspaces, milestones, projectMembers as projectMembersTable, projects, tickets, type Db } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { addDepartmentMember, seedDepartment, startTestDb } from "@stubwise/db/testing";
import { GMAIL_MODIFY_SCOPE } from "@stubwise/google";
import { MAIL_SEND_SCOPE } from "@stubwise/notifications";
import type { AutomationFlow, Step } from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * LE ROTTE DELLE AUTOMATIONS (area 7, F1): chi può fare cosa (404 a chi non
 * vede il progetto, 403 senza `automations.manage`, e nessuna riga cambiata),
 * i codici, la bozza con `expectedRev`, la pubblicazione (zero errori di
 * configurazione, i permessi del nuovo proprietario, chi pubblica diventa
 * proprietario), la pausa e la riaccensione (input di controllo in coda), e
 * le decisioni sulle esecuzioni, che vanno SOLO in coda e valgono per il
 * passo che aspetta, da chi decide adesso.
 */

let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let adminCookie: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  ({ adminCookie } = await seedUsers(app));
}, 120_000);
afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function project() {
  const code = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
  const [p] = await db.insert(projects).values({ name: `P ${code}`, code, slug: `p-${randomUUID()}`, ingestionKey: randomUUID() }).returning();
  return { id: p!.id, code };
}
const person = () => createUserWithSession(app, `u-${randomUUID().slice(0, 8)}@acme.com`);
const call = (headers: { cookie: string }, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api${url}`, headers, ...(payload ? { payload } : {}) });

const auto = { mode: "auto" } as const;
const createTask = (over: Partial<Extract<Step, { kind: "createTask" }>> = {}): Step => ({
  id: `t-${randomUUID().slice(0, 6)}`,
  kind: "createTask",
  title: "Una task",
  description: "",
  assignee: null,
  dueInDays: null,
  project: { mode: "own" },
  milestoneRef: null,
  approval: auto,
  ...over,
});
const flowOf = (steps: Step[]): AutomationFlow => ({ trigger: { kind: "manual" }, steps, titleTemplate: "Run" });

async function setup() {
  const p = await project();
  const lead = await person();
  const dev = await person();
  const contributor = await person();
  const outsider = await person();
  await addMember(app, p.id, lead.id, "project_lead");
  await addMember(app, p.id, dev.id, "developer");
  await addMember(app, p.id, contributor.id, "contributor");
  return { p, lead, dev, contributor, outsider };
}

async function created(lead: { headers: { cookie: string } }, projectId: string, flow?: AutomationFlow) {
  const res = await call(lead.headers, "POST", "/automations", { name: "Onboarding", projectId, ...(flow ? { flow } : {}) });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; code: string; versions: { n: number; rev: number }[] };
}

describe("chi può fare cosa", () => {
  it("senza automations.manage (Developer, Contributor): 403 su ogni scrittura e nessuna riga cambiata; chi non vede il progetto: 404, come un codice che non esiste", async () => {
    const { p, lead, dev, contributor, outsider } = await setup();
    const a = await created(lead, p.id);
    const before = await db.select().from(automations).where(eq(automations.id, a.id));
    for (const who of [dev, contributor]) {
      expect((await call(who.headers, "POST", "/automations", { name: "X", projectId: p.id })).statusCode).toBe(403);
      expect((await call(who.headers, "PATCH", `/automations/${a.code}`, { name: "Rinominata" })).statusCode).toBe(403);
      expect((await call(who.headers, "PUT", `/automations/${a.code}/draft`, { flow: flowOf([]), expectedRev: 1 })).statusCode).toBe(403);
      expect((await call(who.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(403);
      // Leggere sì: è membro del progetto.
      expect((await call(who.headers, "GET", `/automations/${a.code}`)).statusCode).toBe(200);
    }
    expect(await db.select().from(automations).where(eq(automations.id, a.id))).toEqual(before);
    expect((await call(outsider.headers, "GET", `/automations/${a.code}`)).statusCode).toBe(404);
    expect((await call(outsider.headers, "PATCH", `/automations/${a.code}`, { name: "X" })).statusCode).toBe(404);
    expect((await call(outsider.headers, "GET", `/automations/NOPE-A999`)).statusCode).toBe(404);
    expect((await call(outsider.headers, "GET", `/automations`)).json()).toEqual({ items: [] });
    // Un full admin è membro implicito di ogni progetto.
    expect((await call({ cookie: adminCookie }, "GET", `/automations/${a.code}`)).statusCode).toBe(200);
  });
});

describe("i codici e la bozza", () => {
  it("due creazioni insieme prendono codici diversi; una bozza eliminata non libera il suo", async () => {
    const { p, lead } = await setup();
    const [x, y] = await Promise.all([created(lead, p.id), created(lead, p.id)]);
    expect(new Set([x.code, y.code]).size).toBe(2);
    expect((await call(lead.headers, "DELETE", `/automations/${y.code}/draft`)).statusCode).toBe(204);
    const z = await created(lead, p.id);
    expect([x.code, y.code]).not.toContain(z.code);
    expect(z.code).toBe(`${p.code}-A3`);
  });

  it("expectedRev: un'altra persona ha salvato dopo → 409 stale col rev attuale; i salvataggi propri di fila passano", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const a = await created(lead, p.id);
    const first = await call(lead.headers, "PUT", `/automations/${a.code}/draft`, { flow: flowOf([createTask()]), expectedRev: 1 });
    expect(first.statusCode).toBe(200);
    const rev = (first.json() as { versions: { rev: number }[] }).versions.at(-1)!.rev;
    expect(rev).toBe(2);
    // Lo stesso autore, di fila, anche con un rev vecchio.
    expect((await call(lead.headers, "PUT", `/automations/${a.code}/draft`, { flow: flowOf([]), expectedRev: 1 })).statusCode).toBe(200);
    const stale = await call(other.headers, "PUT", `/automations/${a.code}/draft`, { flow: flowOf([]), expectedRev: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "stale", rev: 3 });
  });

  it("rinominare non crea una bozza", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    await call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    const res = await call(lead.headers, "PATCH", `/automations/${a.code}`, { name: "Nuovo nome" });
    expect(res.json()).toMatchObject({ name: "Nuovo nome" });
    expect((res.json() as { versions: unknown[] }).versions).toHaveLength(1);
  });
});

describe("pubblicare e accendere", () => {
  it("con un errore di configurazione (un pezzo fuori dalla fetta: un'email con allegati, F2-5 = a) → 409 config con gli issues, e niente cambia", async () => {
    const { p, lead } = await setup();
    // Fino alla F3 era «avvia un'altra automazione», che la F4 rende disponibile.
    const email: Step = { id: "s1", kind: "sendEmail", to: "cliente@b.it", subject: "Ciao", body: "Testo", attachRefs: ["contratto"], approval: auto } as Step;
    const a = await created(lead, p.id, flowOf([email]));
    const res = await call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "config" });
    expect((res.json() as { issues: { code: string }[] }).issues.map((i) => i.code)).toContain("not_available");
    expect((await db.select().from(automations).where(eq(automations.id, a.id)))[0]).toMatchObject({ status: "draft", ownerId: null });
    // /check dice lo stesso su un flusso non salvato.
    const check = await call(lead.headers, "POST", `/automations/${a.code}/check`, { flow: flowOf([email]) });
    expect((check.json() as { issues: { code: string }[] }).issues.map((i) => i.code)).toContain("not_available");
  });

  it("Sviluppo prodotti, fetta 4.1: «traguardo creato» si pubblica, e un filtro su un campo personalizzato del progetto è un dato vero", async () => {
    const { p, lead } = await setup();
    const [g] = await db.insert(customFieldGroups).values({ projectId: p.id, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
    await db.insert(customFields).values({ projectId: p.id, groupId: g!.id, key: "budget", label: "Budget", type: "number", position: 1 });
    const flow = (key: string): AutomationFlow => ({
      trigger: { kind: "stubwise", event: "milestone_created", filter: { left: { ref: key }, op: "gt", right: { value: 100 } } },
      steps: [createTask({ as: "fase1", milestoneKey: "traguardo.id", dueDate: { from: "traguardo.data", days: 7 } })],
      titleTemplate: "{{traguardo.nome}}",
    });
    const codes = async (f: AutomationFlow, code: string) =>
      ((await call(lead.headers, "POST", `/automations/${code}/check`, { flow: f })).json() as { issues: { code: string }[] }).issues.map((i) => i.code);
    const a = await created(lead, p.id, flow("traguardo.campi.budget"));
    expect(await codes(flow("traguardo.campi.budget"), a.code)).toEqual([]);
    expect(await codes(flow("traguardo.campi.altro"), a.code)).toContain("unknown_ref");
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(200);
  });

  it("review D4: un tipo di task archiviato o un campo che il tipo non ha più sono errori del flusso", async () => {
    const { p, lead } = await setup();
    const [live] = await db.insert(projectTaskTypes).values({ projectId: p.id, name: "Budget", position: 1 }).returning();
    const [gone] = await db.insert(projectTaskTypes).values({ projectId: p.id, name: "Vecchio", position: 2, archivedAt: new Date() }).returning();
    const [g] = await db.insert(customFieldGroups).values({ projectId: p.id, name: "Budget", appliesTo: "task_type", taskTypeId: live!.id, position: 1 }).returning();
    await db.insert(customFields).values({ projectId: p.id, groupId: g!.id, key: "importo", label: "Importo", type: "number", position: 1 });
    const a = await created(lead, p.id);
    const codes = async (step: Step) =>
      ((await call(lead.headers, "POST", `/automations/${a.code}/check`, { flow: flowOf([step]) })).json() as { issues: { code: string }[] }).issues.map((i) => i.code);
    expect(await codes(createTask({ taskTypeId: live!.id, fields: [{ key: "importo", value: "1" }] }))).toEqual([]);
    expect(await codes(createTask({ taskTypeId: gone!.id }))).toEqual(["unknown_ref"]);
    expect(await codes(createTask({ taskTypeId: live!.id, fields: [{ key: "sparito", value: "1" }] }))).toEqual(["unknown_ref"]);
  });

  it("review B9: gli esempi di «traguardo creato» escludono i traguardi nati chiusi", async () => {
    const { p, lead } = await setup();
    await db.insert(milestones).values({ projectId: p.id, name: "Aperto" });
    await db.insert(milestones).values({ projectId: p.id, name: "Nato chiuso", status: "closed", closedAt: new Date() });
    const a = await created(lead, p.id, { trigger: { kind: "stubwise", event: "milestone_created" }, steps: [createTask()], titleTemplate: "x" });
    const view = (await call(lead.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as { items: { label: string }[] };
    expect(view.items.map((i) => i.label)).toEqual(["Aperto"]);
  });

  it("review F1, M5: un salvataggio concorrente non fa pubblicare un flusso non validato (la pubblicazione rilegge la bozza sotto il lock)", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    const email: Step = { id: "s1", kind: "sendEmail", to: "cliente@b.it", subject: "Ciao", body: "Testo", attachRefs: ["contratto"], approval: auto } as Step;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    // Un salvataggio che tiene il lock dell'automazione e scrive un flusso non valido.
    const saver = db.transaction(async (tx) => {
      await tx.select({ id: automations.id }).from(automations).where(eq(automations.id, a.id)).for("update");
      locked();
      await gate;
      await tx.update(automationVersions).set({ flow: flowOf([email]), rev: 2 }).where(eq(automationVersions.automationId, a.id));
    });
    await holding;
    const publishing = call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    await new Promise((r) => setTimeout(r, 300));
    release();
    await saver;
    const res = await publishing;
    expect(res.statusCode).toBe(409);
    expect((await db.select().from(automationVersions).where(eq(automationVersions.automationId, a.id)))[0]!.publishedAt).toBeNull();
  });

  it("chi pubblica diventa il proprietario, e da lì ascolta (active_since); senza il permesso di creare dove il flusso crea → 409 permission", async () => {
    const { p, lead } = await setup();
    const q = await project();
    await addMember(app, q.id, lead.id, "viewer");
    const fixed = await created(lead, p.id, flowOf([createTask({ project: { mode: "fixed", projectId: q.id } })]));
    const denied = await call(lead.headers, "POST", `/automations/${fixed.code}/publish`, {});
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({ code: "permission", permission: "tickets.create", projectId: q.id });
    const ok = await created(lead, p.id, flowOf([createTask()]));
    const res = await call(lead.headers, "POST", `/automations/${ok.code}/publish`, { expectedRev: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "active", ownerId: lead.id });
    const [row] = await db.select().from(automations).where(eq(automations.id, ok.id));
    expect(row!.activeSince).toBeInstanceOf(Date);
    expect((await call(lead.headers, "POST", `/automations/${ok.code}/publish`, {})).json()).toMatchObject({ code: "no_draft" });
  });

  it("la pausa mette in coda la sospensione delle esecuzioni ferme; la riaccensione la ripresa delle sospese", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    await call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    const [waiting] = await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "R", origin: "manual", status: "waiting_approval" }).returning();
    const paused = await call(lead.headers, "POST", `/automations/${a.code}/pause`);
    expect(paused.json()).toMatchObject({ status: "paused", pausedById: lead.id });
    expect((await db.select().from(automationRunInputs).where(eq(automationRunInputs.runId, waiting!.id))).map((i) => i.input)).toEqual([{ control: "suspend", byId: lead.id }]);
    expect((await db.select().from(automations).where(eq(automations.id, a.id)))[0]!.activeSince).toBeNull();
    await db.update(automationRuns).set({ status: "suspended" }).where(eq(automationRuns.id, waiting!.id));
    const back = await call(lead.headers, "POST", `/automations/${a.code}/activate`, {});
    expect(back.json()).toMatchObject({ status: "active", ownerId: lead.id });
    const inputs = (await db.select().from(automationRunInputs).where(eq(automationRunInputs.runId, waiting!.id))).map((i) => i.input);
    expect(inputs).toContainEqual({ control: "resume", byId: lead.id });
  });
});

describe("area 7, F2, S2: accendere e pubblicare con la casella", () => {
  const GMAIL_MODIFY = "https://www.googleapis.com/auth/gmail.modify";
  async function mailbox(userId: string, over: { scopes?: string[]; disabled?: boolean } = {}) {
    const [ws] = await db.insert(googleWorkspaces).values({ name: "W", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [acc] = await db
      .insert(googleAccounts)
      .values({ userId, workspaceId: ws!.id, email: `box-${randomUUID().slice(0, 6)}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r", scopes: over.scopes ?? [GMAIL_MODIFY], ...(over.disabled ? { disabledAt: new Date(), disabledReason: "invalid_grant" as const } : {}) })
      .returning();
    return acc!;
  }
  const sendEmail: Step = { id: "e1", kind: "sendEmail", to: "cliente@b.it", subject: "Ciao", body: "Testo", attachRefs: [], approval: auto };
  const row = async (id: string) => (await db.select().from(automations).where(eq(automations.id, id)))[0]!;

  it("un flusso che manda email vuole una casella di chi pubblica: mancante, d'un altro, scaduta, senza scope → rifiuto e niente salvato; la sua → accesa con quella", async () => {
    const { p, lead } = await setup();
    const stranger = await person();
    const a = await created(lead, p.id, flowOf([sendEmail]));
    const publish = (body: object) => call(lead.headers, "POST", `/automations/${a.code}/publish`, body);
    expect((await publish({})).json()).toMatchObject({ code: "mailbox_required" });
    // La casella di un altro risponde come una che non esiste (R-G5).
    expect((await publish({ mailboxAccountId: (await mailbox(stranger.id)).id })).statusCode).toBe(404);
    expect((await publish({ mailboxAccountId: randomUUID() })).statusCode).toBe(404);
    expect((await publish({ mailboxAccountId: (await mailbox(lead.id, { disabled: true })).id })).json()).toMatchObject({ code: "mailbox_expired" });
    const noScope = await publish({ mailboxAccountId: (await mailbox(lead.id, { scopes: [] })).id });
    expect(noScope.statusCode).toBe(409);
    expect(noScope.json()).toMatchObject({ code: "mailbox_scope", missingScopes: expect.arrayContaining([GMAIL_MODIFY]) });
    expect(await row(a.id)).toMatchObject({ status: "draft", ownerId: null, mailboxAccountId: null });
    const box = await mailbox(lead.id);
    const ok = await publish({ mailboxAccountId: box.id });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: "active", mailbox: box.email, mailboxAccountId: box.id });
    // Review F2, I2: manda soltanto, quindi non ascolta la posta.
    expect(await row(a.id)).toMatchObject({ ownerId: lead.id, mailboxAccountId: box.id, listensMail: false });
  });

  it("il contesto della prova dice la casella del proprietario che avrebbe (o perché non c'è); lo scope d'invio è quello della Posta", async () => {
    expect(MAIL_SEND_SCOPE).toBe(GMAIL_MODIFY_SCOPE);
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([sendEmail]));
    const ctx = async () => ((await call(lead.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as { context: { ownerMailbox: unknown } }).context.ownerMailbox;
    expect(await ctx()).toEqual({ ok: false, reason: "none" });
    await mailbox(lead.id, { scopes: [] });
    expect(await ctx()).toEqual({ ok: false, reason: "no_scope" });
    const box = await mailbox(lead.id);
    expect(await ctx()).toEqual({ ok: true, address: box.email });
  });

  it("S8: «email in arrivo» vuole la casella (la ascolta) anche senza mandare email; gli esempi sono la SUA posta solo per chi ne sarebbe il proprietario (R-J13)", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "mail_received" }, steps: [createTask()], titleTemplate: "t" };
    const a = await created(lead, p.id, flow);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).json()).toMatchObject({ code: "mailbox_required" });
    const box = await mailbox(lead.id);
    await db.insert(emailMessages).values({ accountId: box.id, gmailMessageId: `gm-${randomUUID()}`, threadId: "th", fromAddress: "cliente@b.it", subject: "Preventivo", receivedAt: new Date(), textExcerpt: "Vorrei un preventivo" });
    const items = async (who: { headers: { cookie: string } }, version: string) => ((await call(who.headers, "GET", `/automations/${a.code}/examples?version=${version}`)).json() as { items: { event: unknown }[] }).items;
    expect(await items(lead, "draft")).toEqual([expect.objectContaining({ event: { email: { mittente: "cliente@b.it", oggetto: "Preventivo", testo: "Vorrei un preventivo" } } })]);
    // Un altro lead che prova la stessa bozza: sarebbe lui il proprietario, e la posta di `lead` non la vede.
    expect(await items(other, "draft")).toEqual([]);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, { mailboxAccountId: box.id })).statusCode).toBe(200);
    expect((await db.select().from(automations).where(eq(automations.id, a.id)))[0]!.listensMail).toBe(true);
    // Pubblicata: il proprietario è `lead`; chi prova la versione 1 senza esserlo non vede gli esempi.
    expect(await items(lead, "1")).toHaveLength(1);
    expect(await items(other, "1")).toEqual([]);
  });

  it("S8, R-J13: di un'esecuzione partita da un'email solo il proprietario vede mittente, oggetto e testo; gli altri leggono `mailHidden` e il titolo col solo nome", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const a = await created(lead, p.id, flowOf([createTask()]));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(200);
    const [run] = await db
      .insert(automationRuns)
      .values({ automationId: a.id, n: 1, version: 1, title: "Email: Preventivo riservato", origin: "stubwise", status: "done", event: { email: { mittente: "cliente@b.it", oggetto: "Preventivo riservato", testo: "Segreto" } } })
      .returning();
    await db.insert(automationRunLog).values({ runId: run!.id, seq: 1, stepId: "t", path: "0", kind: "createTask", outcome: "ok", input: { titolo: "Rispondere: Preventivo riservato" } });
    const mine = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as { event: unknown; title: string };
    expect(mine).toMatchObject({ title: "Email: Preventivo riservato", event: { email: { oggetto: "Preventivo riservato" } } });
    const theirs = (await call(other.headers, "GET", `/automations/${a.code}/runs/1`)).json() as { event: unknown; title: string; mailHidden: boolean };
    expect(theirs).toMatchObject({ event: { email: { mittente: "", oggetto: "", testo: "" } }, mailHidden: true, title: "Onboarding" });
    for (const leak of ["Preventivo riservato", "cliente@b.it", "Segreto"]) {
      expect(JSON.stringify(theirs)).not.toContain(leak);
      expect(JSON.stringify((await call(other.headers, "GET", `/automation-runs?automation=${a.code}`)).json())).not.toContain(leak);
    }
  });

  it("review F2, C1: un altro gestore che ripubblica NON vede la posta del vecchio proprietario sulle esecuzioni partite dalla sua casella", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const boxA = await mailbox(lead.id);
    const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "mail_received" }, steps: [createTask()], titleTemplate: "t" };
    const a = await created(lead, p.id, flow);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, { mailboxAccountId: boxA.id })).statusCode).toBe(200);
    await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "Email: Riservato", origin: "stubwise", status: "done", mailboxAccountId: boxA.id, event: { email: { mittente: "c@b.it", oggetto: "Riservato", testo: "Segreto" } }, vars: { "risposta.testo": "Risposta segreta" } });
    // B ripubblica con la sua casella: diventa proprietario dell'automazione, ma la posta della run è di A.
    const boxB = await mailbox(other.id);
    expect((await call(other.headers, "PUT", `/automations/${a.code}/draft`, { flow, expectedRev: null })).statusCode).toBe(200);
    expect((await call(other.headers, "POST", `/automations/${a.code}/publish`, { mailboxAccountId: boxB.id })).statusCode).toBe(200);
    const seenByB = JSON.stringify((await call(other.headers, "GET", `/automations/${a.code}/runs/1`)).json());
    for (const leak of ["Riservato", "Segreto", "Risposta segreta", "c@b.it"]) expect(seenByB).not.toContain(leak);
    const seenByA = JSON.stringify((await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json());
    expect(seenByA).toContain("Segreto");
  });

  it("review renderer F2: chi ascolta soltanto chiede la LETTURA, non l'invio; senza lettura il codice è `mailbox_read_scope`; chi manda vuole l'invio", async () => {
    const { p, lead } = await setup();
    const listenOnly: AutomationFlow = { trigger: { kind: "stubwise", event: "mail_received" }, steps: [createTask()], titleTemplate: "t" };
    const readOnly = await mailbox(lead.id, { scopes: ["https://www.googleapis.com/auth/gmail.readonly"] });
    const a = await created(lead, p.id, listenOnly);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, { mailboxAccountId: readOnly.id })).statusCode).toBe(200);
    const b = await created(lead, p.id, listenOnly);
    const none = await call(lead.headers, "POST", `/automations/${b.code}/publish`, { mailboxAccountId: (await mailbox(lead.id, { scopes: [] })).id });
    expect(none.json()).toMatchObject({ code: "mailbox_read_scope" });
    const c = await created(lead, p.id, { ...listenOnly, steps: [sendEmail] });
    expect((await call(lead.headers, "POST", `/automations/${c.code}/publish`, { mailboxAccountId: readOnly.id })).json()).toMatchObject({ code: "mailbox_scope" });
  });

  it("un flusso senza email non chiede la casella; il proprietario che ripubblica tiene la sua; chi riaccende ne sceglie una sua", async () => {
    const { p, lead } = await setup();
    const plain = await created(lead, p.id, flowOf([createTask()]));
    const res = await call(lead.headers, "POST", `/automations/${plain.code}/publish`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mailbox: null, mailboxAccountId: null });
    const box = await mailbox(lead.id);
    const a = await created(lead, p.id, flowOf([sendEmail]));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, { mailboxAccountId: box.id })).statusCode).toBe(200);
    expect((await call(lead.headers, "PUT", `/automations/${a.code}/draft`, { flow: flowOf([sendEmail, createTask()]), expectedRev: null })).statusCode).toBe(200);
    // Lo stesso proprietario, senza indicarla: resta la sua.
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).json()).toMatchObject({ mailboxAccountId: box.id });
    // Un altro lead la mette in pausa e la riaccende: diventa proprietario, e la casella dev'essere sua.
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    expect((await call(other.headers, "POST", `/automations/${a.code}/pause`, {})).statusCode).toBe(200);
    expect((await call(other.headers, "POST", `/automations/${a.code}/activate`, {})).json()).toMatchObject({ code: "mailbox_required" });
    expect((await call(other.headers, "POST", `/automations/${a.code}/activate`, { mailboxAccountId: box.id })).statusCode).toBe(404);
    const mine = await mailbox(other.id);
    expect((await call(other.headers, "POST", `/automations/${a.code}/activate`, { mailboxAccountId: mine.id })).json()).toMatchObject({ status: "active", ownerId: other.id, mailbox: mine.email, mailboxAccountId: mine.id });
  });
});

describe("area 7, F3, S4: la tinta e le classi (F3-1)", () => {
  it("«email in arrivo → Claude → email a un destinatario scelto da Claude» senza approvazione ha `untrusted_target`; con «chiede a» no; rispondere al mittente (dato grezzo) sì senza approvazione", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    const claude: Step = { id: "c", kind: "claude", instruction: "Chi deve saperlo?", inputs: ["email.testo"], outcomes: [], fields: [{ key: "destinatario", label: "Destinatario", type: "email" }], branches: {} };
    const mail = (to: string, approval: Step extends never ? never : { mode: "auto" } | { mode: "ask"; who: { owner: true } }): Step => ({ id: "m", kind: "sendEmail", to, subject: "s", body: "b", attachRefs: [], approval });
    const flow = (steps: Step[]): AutomationFlow => ({ trigger: { kind: "stubwise", event: "mail_received" }, steps, titleTemplate: "t" });
    const issues = async (f: AutomationFlow) => ((await call(lead.headers, "POST", `/automations/${a.code}/check`, { flow: f })).json() as { issues: { code: string }[] }).issues.map((i) => i.code);
    expect(await issues(flow([claude, mail("{{destinatario}}", { mode: "auto" })]))).toContain("untrusted_target");
    expect(await issues(flow([claude, mail("{{destinatario}}", { mode: "ask", who: { owner: true } })]))).not.toContain("untrusted_target");
    expect(await issues(flow([mail("{{email.mittente}}", { mode: "auto" })]))).not.toContain("untrusted_target");
  });
});

describe("le esecuzioni e le decisioni", () => {
  async function waitingRun(who: Step["kind"] extends never ? never : { owner: true } | { personId: string } | { projectRole: string }) {
    const s = await setup();
    const a = await created(s.lead, s.p.id, flowOf([createTask({ approval: { mode: "ask", who } })]));
    await call(s.lead.headers, "POST", `/automations/${a.code}/publish`, {});
    const [run] = await db
      .insert(automationRuns)
      .values({ automationId: a.id, n: 1, version: 1, title: "R", origin: "manual", status: "waiting_approval", cursor: { path: "0" }, pending: { approverIds: [], preview: {}, path: "0", round: 0 } })
      .returning();
    return { ...s, a, run: run! };
  }
  const inputsOf = (runId: string) => db.select().from(automationRunInputs).where(eq(automationRunInputs.runId, runId));

  it("approva solo chi decide ADESSO; un passo diverso o un giro diverso → 409 stale; e la decisione va SOLO in coda", async () => {
    const { a, run, lead, dev } = await waitingRun({ projectRole: "project_lead" });
    expect((await call(dev.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).statusCode).toBe(403);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "1" })).json()).toMatchObject({ code: "stale" });
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0", expectedRound: 1 })).json()).toMatchObject({ code: "stale" });
    expect(await inputsOf(run.id)).toEqual([]);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).statusCode).toBe(204);
    expect((await inputsOf(run.id)).map((i) => i.input)).toEqual([{ kind: "approved", path: "0", byId: lead.id }]);
    // L'esecuzione resta com'è: la muove il worker.
    expect((await db.select().from(automationRuns).where(eq(automationRuns.id, run.id)))[0]!.status).toBe("waiting_approval");
    // Una seconda decisione della stessa persona sullo stesso passo, prima che il worker applichi la prima: `pending` (review del renderer).
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/reject`, { expectedPath: "0" })).json()).toMatchObject({ code: "pending" });
  });

  it("review F1, M4: la decisione di un ALTRO già in coda → stale; una sospensione in coda → suspended; due approvazioni insieme → una sola in coda", async () => {
    const { a, run, lead, p } = await waitingRun({ projectRole: "project_lead" });
    const second = await person();
    await addMember(app, p.id, second.id, "project_lead");
    const both = await Promise.all([lead, second].map((who) => call(who.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect(await inputsOf(run.id)).toHaveLength(1);
    const winner = (await inputsOf(run.id))[0]!.byId;
    const loser = winner === lead.id ? second : lead;
    // Il dettaglio dice a chi ha deciso che la sua decisione è in coda; all'altro no.
    const winnerHeaders = winner === lead.id ? lead.headers : second.headers;
    expect((await call(winnerHeaders, "GET", `/automations/${a.code}/runs/1`)).json()).toMatchObject({ inputQueued: true });
    expect((await call(loser.headers, "GET", `/automations/${a.code}/runs/1`)).json()).toMatchObject({ inputQueued: false });
    expect((await call(loser.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).json()).toMatchObject({ code: "stale" });
    await db.delete(automationRunInputs).where(eq(automationRunInputs.runId, run.id));
    await db.insert(automationRunInputs).values({ runId: run.id, input: { control: "suspend", byId: lead.id }, byId: lead.id });
    expect((await call(second.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).json()).toMatchObject({ code: "suspended" });
  });

  it("un ex approvatore (non ha più il ruolo) → 403; sospesa → 409 suspended; chi non la vede → 404", async () => {
    const { a, run, lead, outsider, p } = await waitingRun({ projectRole: "project_lead" });
    await addMember(app, p.id, lead.id, "developer");
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).statusCode).toBe(403);
    await addMember(app, p.id, lead.id, "project_lead");
    await db.update(automationRuns).set({ status: "suspended" }).where(eq(automationRuns.id, run.id));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).json()).toMatchObject({ code: "suspended" });
    expect((await call(outsider.headers, "GET", `/automations/${a.code}/runs/1`)).statusCode).toBe(404);
    expect((await call(outsider.headers, "POST", `/automations/${a.code}/runs/1/approve`, { expectedPath: "0" })).statusCode).toBe(404);
  });

  it("il dettaglio dice chi decide e cosa può fare chi guarda; l'elenco globale filtra per progetto visibile", async () => {
    const { a, lead, dev, outsider } = await waitingRun({ owner: true });
    const detail = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json();
    expect(detail).toMatchObject({ code: `${a.code} #1`, deciders: [lead.id], ownerId: lead.id, permissions: { manage: true, approve: true, chooseProject: false }, round: 0 });
    expect((await call(dev.headers, "GET", `/automations/${a.code}/runs/1`)).json()).toMatchObject({ permissions: { manage: false, approve: false } });
    expect(((await call(lead.headers, "GET", `/automation-runs?automation=${a.code}`)).json() as { items: { code: string }[] }).items.map((r) => r.code)).toEqual([`${a.code} #1`]);
    expect((await call(outsider.headers, "GET", `/automation-runs?automation=${a.code}`)).json()).toMatchObject({ items: [] });
  });

  it("Annulla/Riprova/Salta: chi gestisce; Riprova su un'esecuzione in attesa → 409 not_failed; vanno in coda", async () => {
    const { a, run, lead, dev } = await waitingRun({ owner: true });
    expect((await call(dev.headers, "POST", `/automations/${a.code}/runs/1/cancel`)).statusCode).toBe(403);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/retry`)).json()).toMatchObject({ code: "not_failed" });
    expect((await call(lead.headers, "POST", `/automations/${a.code}/runs/1/cancel`)).statusCode).toBe(204);
    expect((await inputsOf(run.id)).map((i) => i.input)).toEqual([{ control: "cancel", byId: lead.id }]);
  });

  it("«Run now»: un'esecuzione manuale dovuta, che il client legge subito", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    await call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    const res = await call(lead.headers, "POST", `/automations/${a.code}/runs`, {});
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ n: 1, status: "running", origin: "manual", code: `${a.code} #1` });
    const [row] = await db.select().from(automationRuns).where(and(eq(automationRuns.automationId, a.id), eq(automationRuns.n, 1)));
    expect(row).toMatchObject({ startedBy: lead.id });
  });

  it("review F1, I4: «Run now» con un evento a mano: solo i campi dell'inizio, valori semplici e un tetto; per un inizio non manuale chi avvia passa i controlli di chi pubblica", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const q = await project();
    await addMember(app, q.id, lead.id, "project_lead");
    const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "task_created" }, steps: [createTask({ project: { mode: "fixed", projectId: q.id } })], titleTemplate: "Per {{task.titolo}}" };
    const a = await created(lead, p.id, flow);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(200);
    const runs = async () => (await db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id))).length;
    // Chi non può creare dove il flusso crea non inietta dati in un'esecuzione a nome del proprietario.
    const denied = await call(other.headers, "POST", `/automations/${a.code}/runs`, { event: { task: { titolo: "Iniettata" } } });
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({ code: "permission" });
    // Un campo che l'inizio non ha, un valore non semplice, un testo troppo lungo → 400.
    for (const event of [{ task: { titolo: "x", segreto: "y" } }, { task: { titolo: { nested: true } } }, { task: { titolo: "x".repeat(20_000) } }, { altro: 1 }]) {
      expect((await call(lead.headers, "POST", `/automations/${a.code}/runs`, { event })).statusCode).toBe(400);
    }
    expect(await runs()).toBe(0);
    // Il proprietario, coi campi dell'inizio: parte.
    const ok = await call(lead.headers, "POST", `/automations/${a.code}/runs`, { event: { task: { titolo: "Contratto", codice: "X-1" } } });
    expect(ok.statusCode).toBe(201);
    expect(await runs()).toBe(1);
  });

  it("/tested: segna la revisione provata; una revisione vecchia → 409 stale", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/tested`, { version: 1, rev: 1 })).statusCode).toBe(204);
    expect((await db.select().from(automationVersions).where(eq(automationVersions.automationId, a.id)))[0]!.testedRev).toBe(1);
    expect((await call(lead.headers, "POST", `/automations/${a.code}/tested`, { version: 1, rev: 0 })).json()).toMatchObject({ code: "stale", rev: 1 });
  });
});

describe("le letture personali e la card d'inbox", () => {
  async function waiting() {
    const s = await setup();
    const a = await created(s.lead, s.p.id, flowOf([createTask({ approval: { mode: "ask", who: { projectRole: "project_lead" } } })]));
    await call(s.lead.headers, "POST", `/automations/${a.code}/publish`, {});
    const [run] = await db
      .insert(automationRuns)
      .values({ automationId: a.id, n: 1, version: 1, title: "Contratto", origin: "manual", status: "waiting_approval", cursor: { path: "0" }, pending: { approverIds: [], preview: { titolo: "X" }, path: "0", round: 0 } })
      .returning();
    return { ...s, a, run: run! };
  }

  it("«Da decidere» elenca solo ciò che aspetta chi chiama ADESSO; il blocco Home dice perché", async () => {
    const { a, lead, dev } = await waiting();
    const mine = (await call(lead.headers, "GET", "/me/automation-approvals")).json() as { items: { code: string; kind: string; cursor: string; round: number; stepKind: string }[] };
    expect(mine.items).toEqual([expect.objectContaining({ code: `${a.code} #1`, kind: "approval", cursor: "0", round: 0, stepKind: "createTask" })]);
    expect((await call(dev.headers, "GET", "/me/automation-approvals")).json()).toEqual({ items: [] });
    const home = (await call(lead.headers, "GET", "/me/automation-runs")).json() as { items: { code: string; concern: string }[] };
    expect(home.items).toEqual([expect.objectContaining({ code: `${a.code} #1`, concern: "waiting_me" })]);
    expect((await call(dev.headers, "GET", "/me/automation-runs")).json()).toEqual({ items: [] });
  });

  it("review F1, I5 e renderer: «Da decidere» filtra sul progetto dell'APPROVAZIONE (un destinatario fisso che vede solo quello la trova); una decisione già in coda la toglie", async () => {
    const { p, lead } = await setup();
    const q = await project();
    await addMember(app, q.id, lead.id, "project_lead");
    const approver = await person();
    await addMember(app, q.id, approver.id, "developer");
    const a = await created(lead, p.id, flowOf([createTask({ project: { mode: "fixed", projectId: q.id }, approval: { mode: "ask", who: { personId: approver.id } } })]));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(200);
    const [run] = await db
      .insert(automationRuns)
      .values({ automationId: a.id, n: 1, version: 1, title: "Altrove", origin: "manual", status: "waiting_approval", cursor: { path: "0" }, pending: { approverIds: [approver.id], preview: { titolo: "X", progetto: q.id }, path: "0", round: 0 } })
      .returning();
    const list = async () => ((await call(approver.headers, "GET", "/me/automation-approvals")).json() as { items: { code: string; projectId: string | null }[] }).items;
    expect(await list()).toEqual([expect.objectContaining({ code: `${a.code} #1`, projectId: q.id })]);
    await db.insert(automationRunInputs).values({ runId: run!.id, input: { kind: "approved", path: "0", byId: approver.id }, byId: approver.id });
    expect(await list()).toEqual([]);
  });

  it("review del renderer, I3: `log=none` dà gli elenchi senza registro; il dettaglio lo ha sempre", async () => {
    const { a, run, lead } = await waiting();
    await db.insert(automationRunLog).values({ runId: run.id, seq: 1, stepId: "s1", path: "0", kind: "createTask", outcome: "waiting", reason: "In attesa" });
    const logs = (body: unknown) => ((body as { items: { log: unknown[] }[] }).items).map((r) => r.log.length);
    expect(logs((await call(lead.headers, "GET", `/automation-runs?automation=${a.code}`)).json())).toEqual([1]);
    expect(logs((await call(lead.headers, "GET", `/automation-runs?automation=${a.code}&log=none`)).json())).toEqual([0]);
    expect(logs((await call(lead.headers, "GET", "/me/automation-runs")).json())).toEqual([1]);
    expect(logs((await call(lead.headers, "GET", "/me/automation-runs?log=none")).json())).toEqual([0]);
    expect(((await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as { log: unknown[] }).log).toHaveLength(1);
  });

  it("area 7, F2, R-J16: il testo della risposta del cliente lo vede solo il proprietario; per gli altri è vuoto e la riga lo dice", async () => {
    const { a, run, lead, p } = await waiting();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    await db.update(automationRuns).set({ vars: { "risposta.arrivata": true, "risposta.testo": "Firmo domani" } }).where(eq(automationRuns.id, run.id));
    await db.insert(automationRunLog).values([
      { runId: run.id, seq: 1, stepId: "w", path: "0", kind: "wait", outcome: "ok", output: { "risposta.arrivata": true, "risposta.testo": "Firmo domani" } },
      { runId: run.id, seq: 2, stepId: "t", path: "1", kind: "createTask", outcome: "ok", input: { titolo: "Dopo: Firmo domani" } },
    ]);
    type Detail = { vars: Record<string, unknown>; log: { output: Record<string, unknown>; input: Record<string, unknown>; replyHidden?: boolean }[] };
    const mine = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as Detail;
    expect(mine.vars["risposta.testo"]).toBe("Firmo domani");
    expect(mine.log.some((e) => e.replyHidden)).toBe(false);
    const theirs = (await call(other.headers, "GET", `/automations/${a.code}/runs/1`)).json() as Detail;
    expect(theirs.vars).toMatchObject({ "risposta.arrivata": true, "risposta.testo": "" });
    expect(theirs.log[0]).toMatchObject({ output: { "risposta.testo": "" }, replyHidden: true });
    expect(theirs.log[1]).toMatchObject({ input: { titolo: "" }, replyHidden: true });
    expect(JSON.stringify((await call(other.headers, "GET", `/automation-runs?automation=${a.code}`)).json())).not.toContain("Firmo domani");
  });

  it("area 7, F3, C-F3-7: la motivazione di Claude su un input tinto (la risposta di un cliente) la legge solo il proprietario; per gli altri `reasonHidden`, e i campi di testo tolti", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const flow: AutomationFlow = {
      trigger: { kind: "manual" },
      steps: [{ id: "c", kind: "claude", instruction: "Riassumi la risposta.", inputs: ["risposta.testo"], outcomes: ["si", "no"], fields: [{ key: "sintesi", label: "Sintesi", type: "text" }], branches: {} }],
      titleTemplate: "t",
    };
    const a = await created(lead, p.id, flow);
    // La lettura, non la validazione: la versione si pubblica direttamente.
    await db.update(automationVersions).set({ publishedAt: new Date(), publishedBy: lead.id }).where(eq(automationVersions.automationId, a.id));
    await db.update(automations).set({ ownerId: lead.id, status: "active" }).where(eq(automations.id, a.id));
    const [run] = await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "R", origin: "manual", status: "done" }).returning();
    await db.insert(automationRunLog).values({ runId: run!.id, seq: 1, stepId: "c", path: "0", kind: "claude", outcome: "ok", input: {}, output: { uscita: "si", sintesi: "Il cliente parafrasato firma" }, reason: "Il cliente dice in sostanza che firma" });
    type Detail = { log: { reason: string | null; output: Record<string, unknown>; reasonHidden?: boolean }[] };
    const mine = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as Detail;
    expect(mine.log[0]).toMatchObject({ reason: "Il cliente dice in sostanza che firma", output: { sintesi: "Il cliente parafrasato firma" } });
    expect(mine.log[0]!.reasonHidden).toBeUndefined();
    const theirs = (await call(other.headers, "GET", `/automations/${a.code}/runs/1`)).json() as Detail;
    expect(theirs.log[0]).toMatchObject({ reason: null, reasonHidden: true });
    expect(theirs.log[0]!.output).toEqual({ uscita: "si" });
  });

  it("review F3, I3: l'uscita di Claude su un dato tinto non trapela da `vars`, dalle righe dopo, dal titolo né da un'uscita rifiutata", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const flow: AutomationFlow = {
      trigger: { kind: "manual" },
      steps: [
        { id: "c", kind: "claude", instruction: "Riassumi.", inputs: ["risposta.testo"], outcomes: ["si", "no"], fields: [{ key: "sintesi", label: "Sintesi", type: "text" }, { key: "contatti", label: "Contatti", type: "list" }, { key: "chi", label: "Chi", type: "email" }], branches: {} },
        createTask({ title: "Seguire: {{sintesi}}" }),
      ],
      titleTemplate: "Run {{sintesi}}",
    };
    const a = await created(lead, p.id, flow);
    await db.update(automationVersions).set({ publishedAt: new Date(), publishedBy: lead.id }).where(eq(automationVersions.automationId, a.id));
    await db.update(automations).set({ ownerId: lead.id, status: "active" }).where(eq(automations.id, a.id));
    const [run] = await db
      .insert(automationRuns)
      .values({ automationId: a.id, n: 1, version: 1, title: "Run Il cliente parafrasato firma", origin: "manual", status: "done", vars: { sintesi: "Il cliente parafrasato firma", contatti: ["segreto@cliente.it"], chi: "capo@cliente.it" } })
      .returning();
    await db.insert(automationRunLog).values([
      { runId: run!.id, seq: 1, stepId: "c", path: "0", kind: "claude", outcome: "ok", output: { uscita: "si", sintesi: "Il cliente parafrasato firma", contatti: ["segreto@cliente.it"], chi: "capo@cliente.it" }, reason: "x" },
      { runId: run!.id, seq: 2, stepId: "t", path: "1", kind: "createTask", outcome: "ok", input: { titolo: "Seguire: Il cliente parafrasato firma" } },
    ]);
    const [failedRun] = await db.insert(automationRuns).values({ automationId: a.id, n: 2, version: 1, title: "R2", origin: "manual", status: "failed", error: "unknown_outcome" }).returning();
    await db.insert(automationRunLog).values({ runId: failedRun!.id, seq: 1, stepId: "c", path: "0", kind: "claude", outcome: "failed", output: { uscita: "il-cliente-dice-firmo" }, reason: "x", why: { code: "unknownOutcome", params: { outcome: "il-cliente-dice-firmo" } } });
    const leaks = ["parafrasato", "segreto@cliente.it", "capo@cliente.it", "il-cliente-dice-firmo"];
    const mine = JSON.stringify([(await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json(), (await call(lead.headers, "GET", `/automations/${a.code}/runs/2`)).json()]);
    for (const l of leaks) expect(mine).toContain(l);
    for (const url of [`/automations/${a.code}/runs/1`, `/automations/${a.code}/runs/2`, `/automation-runs?automation=${a.code}`]) {
      const theirs = JSON.stringify((await call(other.headers, "GET", url)).json());
      for (const l of leaks) expect(theirs, `${url}: ${l}`).not.toContain(l);
    }
  });

  it("la card automation.approval: derivata a lettura — aspetta me finché il passo aspetta; deciso, lo dice; chi non la vede: objectGone", async () => {
    const { a, run, lead, p } = await waiting();
    const second = await person();
    await addMember(app, p.id, second.id, "project_lead");
    const { publishNotification } = await import("@stubwise/notifications");
    for (const who of [lead.id, second.id]) {
      await publishNotification(
        db,
        { kind: "automation.approval", projectId: p.id, automationId: a.id, automationCode: a.code, automationName: "Onboarding", runId: run.id, runNumber: 1, path: "0" },
        { projectId: p.id, accountUserId: who },
      );
    }
    const cardOf = async (h: { cookie: string }) =>
      ((await call(h, "GET", "/inbox")).json() as { items: { kind: string; automation: unknown; objectGone: boolean }[] }).items.find((i) => i.kind === "automation.approval");
    expect(await cardOf(second.headers)).toMatchObject({ objectGone: false, automation: { automationCode: a.code, runCode: `${a.code} #1`, waitingOnYou: true, decided: false } });
    // Un ex approvatore (non ha più il ruolo, resta membro): la card non aspetta più lui.
    await addMember(app, p.id, second.id, "developer");
    expect(await cardOf(second.headers)).toMatchObject({ automation: { waitingOnYou: false, decided: false } });
    await addMember(app, p.id, second.id, "project_lead");
    // Uno decide (il worker ha mosso l'esecuzione): la card dell'altro lo dice.
    await db.update(automationRuns).set({ status: "done", cursor: { path: null } }).where(eq(automationRuns.id, run.id));
    expect(await cardOf(second.headers)).toMatchObject({ automation: { waitingOnYou: false, decided: true, runStatus: "done" } });
    // L'automazione eliminata: la card resta, ma senza oggetto (né link).
    await db.delete(automations).where(eq(automations.id, a.id));
    expect(await cardOf(lead.headers)).toMatchObject({ objectGone: true, automation: null });
    // Uscito dal progetto: la card non gli arriva più affatto (il filtro di visibilità dell'inbox).
    await db.delete(projectMembersTable).where(and(eq(projectMembersTable.projectId, p.id), eq(projectMembersTable.userId, second.id)));
    expect(await cardOf(second.headers)).toBeUndefined();
  });
});

describe("la sezione del progetto e la riga d'origine", () => {
  it("la sezione: le automazioni e le esecuzioni aperte del progetto, canCreate con automations.manage; 404 a chi non lo vede", async () => {
    const { p, lead, dev, outsider } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "Aperta", origin: "manual", status: "waiting_approval" });
    await db.insert(automationRuns).values({ automationId: a.id, n: 2, version: 1, title: "Finita", origin: "manual", status: "done" });
    const view = (await call(lead.headers, "GET", `/projects/${p.id}/automations`)).json();
    expect(view).toMatchObject({ show: true, canCreate: true, general: [] });
    expect((view as { runs: { title: string }[] }).runs.map((r) => r.title)).toEqual(["Aperta"]);
    expect((view as { automations: { code: string }[] }).automations.map((x) => x.code)).toEqual([a.code]);
    expect((await call(dev.headers, "GET", `/projects/${p.id}/automations`)).json()).toMatchObject({ canCreate: false, show: true });
    expect((await call(outsider.headers, "GET", `/projects/${p.id}/automations`)).statusCode).toBe(404);
  });

  it("l'origine di una task creata da un'esecuzione: codice, nome, numero e la riga del registro; chi non vede il progetto: 404; una task non creata da un'automazione: 404", async () => {
    const { p, lead, outsider } = await setup();
    const a = await created(lead, p.id, flowOf([createTask()]));
    const [run] = await db.insert(automationRuns).values({ automationId: a.id, n: 3, version: 1, title: "R", origin: "manual", status: "done" }).returning();
    const [t] = await db.insert(tickets).values({ projectId: p.id, number: 41, title: "Creata", type: "task", priority: "medium", source: "automation", automationRunId: run!.id }).returning();
    await db.insert(automationRunLog).values({ runId: run!.id, seq: 1, stepId: "s", path: "0", kind: "createTask", outcome: "ok", effects: [{ kind: "task", code: `${p.code}-41` }] });
    expect((await call(lead.headers, "GET", `/automation-origin?task=${p.code}-41`)).json()).toEqual({ visible: true, code: a.code, name: "Onboarding", n: 3, entry: "0" });
    expect((await call(outsider.headers, "GET", `/automation-origin?task=${p.code}-41`)).statusCode).toBe(404);
    await db.insert(tickets).values({ projectId: p.id, number: 42, title: "A mano", type: "task", priority: "medium", source: "manual" });
    expect((await call(lead.headers, "GET", `/automation-origin?task=${p.code}-42`)).statusCode).toBe(404);
    void t;
    // Una task in un progetto che vedo, creata da un'automazione di un progetto che NON vedo: solo «da un'automazione».
    const q = await project();
    const qMember = await person();
    await addMember(app, q.id, qMember.id, "developer");
    await db.insert(tickets).values({ projectId: q.id, number: 1, title: "Altrove", type: "task", priority: "medium", source: "automation", automationRunId: run!.id });
    expect((await call(qMember.headers, "GET", `/automation-origin?task=${q.code}-1`)).json()).toEqual({ visible: false });
  });
});

describe("la prova: gli esempi e il contesto", () => {
  it("un inizio di Stubwise: gli oggetti veri più recenti che passano il filtro, coi campi dell'esecuzione; un avvio a mano: la data di oggi", async () => {
    const { p, lead, dev } = await setup();
    const flow: AutomationFlow = {
      trigger: { kind: "stubwise", event: "task_created", filter: { left: { ref: "task.titolo" }, op: "contains", right: { value: "Contratto" } } },
      steps: [createTask()],
      titleTemplate: "R",
    };
    const a = await created(lead, p.id, flow);
    await db.insert(tickets).values([
      { projectId: p.id, number: 7, title: "Contratto Rossi", type: "task", priority: "medium", source: "manual" },
      { projectId: p.id, number: 8, title: "Altro", type: "task", priority: "medium", source: "manual" },
    ]);
    const view = (await call(lead.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as { items: { label: string; code: string; event: { task: { codice: string; progetto: string } } }[] };
    expect(view.items.map((i) => i.label)).toEqual(["Contratto Rossi"]);
    expect(view.items[0]).toMatchObject({ code: `${p.code}-7`, event: { task: { codice: `${p.code}-7`, progetto: p.code } } });
    expect((await call(dev.headers, "GET", `/automations/${a.code}/examples?version=draft`)).statusCode).toBe(403);
    const manual = await created(lead, p.id, flowOf([createTask()]));
    const today = new Date().toISOString().slice(0, 10);
    expect((await call(lead.headers, "GET", `/automations/${manual.code}/examples?version=1`)).json()).toMatchObject({ items: [{ label: today, event: { avvio: { data: today } } }] });
  });

  it("lotto 6, voce 5: senza un esempio vero, quello scritto dalla regola deterministica (chi prova, il progetto, il filtro); con uno vero, `passes` è null", async () => {
    const { p, lead } = await setup();
    const flow: AutomationFlow = {
      trigger: { kind: "stubwise", event: "task_created", filter: { left: { ref: "task.titolo" }, op: "contains", right: { value: "Contratto" } } },
      steps: [createTask()],
      titleTemplate: "R",
    };
    const a = await created(lead, p.id, flow);
    type W = { items: unknown[]; written: { passes: { task: Record<string, unknown> } | null; fails: { task: Record<string, unknown> } | null } };
    const view = async () => (await call(lead.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as W;
    const empty = await view();
    expect(empty.items).toEqual([]);
    expect(empty.written.passes!.task).toMatchObject({ titolo: "Contratto", progetto: p.code });
    expect(empty.written.fails!.task).toMatchObject({ titolo: "" });
    await db.insert(tickets).values({ projectId: p.id, number: 7, title: "Contratto Rossi", type: "task", priority: "medium", source: "manual" });
    const real = await view();
    expect(real.items).toHaveLength(1);
    expect(real.written.passes).toBeNull();
    expect(real.written.fails).not.toBeNull();
    const manual = await created(lead, p.id, flowOf([createTask()]));
    expect(((await call(lead.headers, "GET", `/automations/${manual.code}/examples?version=1`)).json() as W).written).toEqual({ passes: null, fails: null });
  });

  it("review F1, I3: per una versione non pubblicata il proprietario che avrebbe è chi prova (pubblicando lo diventa), e un progetto che non vede non dice niente del proprietario attuale", async () => {
    const { p, lead } = await setup();
    const other = await person();
    await addMember(app, p.id, other.id, "project_lead");
    const q = await project();
    await addMember(app, q.id, lead.id, "project_lead");
    // `lead` pubblica e resta proprietario; `other` scrive una bozza che crea in Q, chiedendo al proprietario.
    const a = await created(lead, p.id, flowOf([createTask()]));
    expect((await call(lead.headers, "POST", `/automations/${a.code}/publish`, {})).statusCode).toBe(200);
    const flow = flowOf([createTask({ project: { mode: "fixed", projectId: q.id }, approval: { mode: "ask", who: { owner: true } } })]);
    expect((await call(other.headers, "PUT", `/automations/${a.code}/draft`, { flow, expectedRev: null })).statusCode).toBe(200);
    const ctx = ((await call(other.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as { context: { ownerId: string; projects: { id: string; seenBy: string[]; ownerCan: Record<string, boolean>; gone: boolean }[] } }).context;
    expect(ctx.ownerId).toBe(other.id);
    expect(ctx.projects.find((x) => x.id === q.id)).toMatchObject({ seenBy: [], gone: false, ownerCan: { createTask: false, createMilestone: false, createRequest: false } });
    // /check dice ciò che direbbe la pubblicazione di `other`: in Q il proprietario (lui) non c'è, quindi nessuno approva.
    const check = (await call(other.headers, "POST", `/automations/${a.code}/check`, { flow })).json() as { issues: { code: string }[] };
    const publish = await call(other.headers, "POST", `/automations/${a.code}/publish`, {});
    expect(publish.statusCode).toBe(409);
    expect(check.issues.length).toBeGreaterThan(0);
    expect(publish.json()).toMatchObject({ code: "config" });
    expect(check.issues.map((i) => i.code).sort()).toEqual(((publish.json() as { issues: { code: string }[] }).issues.map((i) => i.code)).sort());
  });

  it("il contesto: il proprietario che avrebbe (chi prova, per una bozza mai accesa), chi vede, cosa può creare, chi ha i ruoli; un progetto fisso che chi prova non vede resta muto (R-G5)", async () => {
    const { p, lead, dev } = await setup();
    const hidden = await project();
    // Un reparto con una persona che vede SOLO il progetto nascosto: nessuno deve nominarla.
    const dept = await seedDepartment(db);
    const stranger = await person();
    await addMember(app, hidden.id, stranger.id, "developer");
    await addDepartmentMember(db, dept.id, stranger.id);
    const tell: Step = { id: "n1", kind: "notify", who: { departmentId: dept.id }, text: "x", approval: auto };
    const a = await created(lead, p.id, flowOf([createTask({ approval: { mode: "ask", who: { projectRole: "developer" } } }), createTask({ project: { mode: "fixed", projectId: hidden.id } }), tell]));
    await db.insert(milestones).values([{ projectId: p.id, name: "Kickoff" }, { projectId: hidden.id, name: "Segreto" }]);
    const ctx = ((await call(lead.headers, "GET", `/automations/${a.code}/examples?version=draft`)).json() as { context: Record<string, unknown> }).context as {
      ownerId: string;
      draft: boolean;
      rev: number;
      projects: { id: string; code: string; name: string; seenBy: string[]; ownerCan: Record<string, boolean>; roleHolders: Record<string, string[]> }[];
      people: { id: string }[];
    };
    expect(ctx).toMatchObject({ ownerId: lead.id, draft: true, rev: 1 });
    const own = ctx.projects.find((x) => x.id === p.id)!;
    expect(own).toMatchObject({ code: p.code, ownerCan: { createTask: true, createMilestone: true, createRequest: true } });
    expect(own.seenBy).toEqual(expect.arrayContaining([lead.id, dev.id]));
    expect(own.roleHolders.developer).toEqual([dev.id]);
    const other = ctx.projects.find((x) => x.id === hidden.id)!;
    expect(other).toMatchObject({ code: "", name: "", seenBy: [], roleHolders: {}, departmentMembers: {}, ownerCan: { createTask: false } });
    // Review del renderer: i nomi dei traguardi già usati, solo dove chi prova vede.
    expect((own as unknown as { milestoneNames: string[] }).milestoneNames).toEqual(["Kickoff"]);
    expect((other as unknown as { milestoneNames: string[] }).milestoneNames).toEqual([]);
    expect(ctx.people.map((x) => x.id)).not.toContain(stranger.id);
    expect(other.roleHolders).toEqual({});
    expect((other as unknown as { departmentMembers: unknown }).departmentMembers).toEqual({});
    expect(ctx.people.map((x) => x.id)).toEqual(expect.arrayContaining([lead.id, dev.id]));
  });
});

describe("l'anteprima condivisa del passo in attesa (pendingEffect)", () => {
  it("una task da approvare: titolo dall'anteprima, incaricato risolto coi piani dell'esecutore; anche in «Da decidere»", async () => {
    const { p, lead, dev } = await setup();
    const a = await created(lead, p.id, flowOf([createTask({ title: "Contratto", assignee: { projectRole: "developer" }, dueInDays: 3, approval: { mode: "ask", who: { owner: true } } })]));
    await call(lead.headers, "POST", `/automations/${a.code}/publish`, {});
    await db.insert(automationRuns).values({
      automationId: a.id,
      n: 1,
      version: 1,
      title: "R",
      origin: "manual",
      status: "waiting_approval",
      cursor: { path: "0" },
      pending: { approverIds: [lead.id], preview: { titolo: "Contratto", descrizione: "" }, path: "0", round: 0 },
    });
    await db.insert(automationRunLog).values({ runId: (await db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id)))[0]!.id, seq: 1, stepId: "trigger", path: "trigger", kind: "trigger", outcome: "ok" });
    const detail = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as { pendingEffect: Record<string, unknown> | null };
    expect(detail.pendingEffect).toMatchObject({ kind: "task", path: "0", title: "Contratto", assigneeId: dev.id, assignedBy: "role", role: "developer", project: { id: p.id, code: p.code }, dueInDays: 3 });
    const decisions = (await call(lead.headers, "GET", "/me/automation-approvals")).json() as { items: { effect: Record<string, unknown> | null }[] };
    expect(decisions.items[0]!.effect).toMatchObject({ kind: "task", assigneeId: dev.id });
  });
});

describe("la ricerca ⌘K", () => {
  it("trova le automazioni per nome o codice e le esecuzioni per codice o titolo, solo nei progetti che chi cerca vede", async () => {
    const { p, lead, outsider } = await setup();
    const a = await created(lead, p.id);
    await db.update(automations).set({ name: "Benvenuto cliente zibaldone" }).where(eq(automations.id, a.id));
    await db.insert(automationRuns).values({ automationId: a.id, n: 4, version: 1, title: "Onboarding zibaldone Rossi", origin: "manual", status: "done" });
    const hits = ((await call(lead.headers, "GET", "/search?q=zibaldone")).json() as { automations: { items: { kind: string; code: string; route: string }[] } }).automations.items;
    expect(hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "automation", code: a.code, route: `#/automations/${a.code}` }),
        expect.objectContaining({ kind: "run", code: `${a.code} #4`, route: `#/automations/${a.code}/runs/4` }),
      ]),
    );
    const byCode = ((await call(lead.headers, "GET", `/search?q=${encodeURIComponent(`${a.code} #4`)}`)).json() as { automations: { items: { code: string }[] } }).automations.items;
    expect(byCode.map((h) => h.code)).toContain(`${a.code} #4`);
    expect(((await call(outsider.headers, "GET", "/search?q=zibaldone")).json() as { automations: { items: unknown[] } }).automations.items).toEqual([]);
  });
});

describe("R-J12: il registro come lo legge chi guarda", () => {
  it("un progetto che chi guarda non vede, dentro un'esecuzione, è senza id; ciò che vi è stato creato non ha codice", async () => {
    const { p, lead, dev } = await setup();
    const hidden = await project();
    await addMember(app, hidden.id, lead.id, "project_lead");
    const a = await created(lead, p.id);
    const [run] = await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "R", origin: "manual", status: "done", projectIds: [p.id, hidden.id] }).returning();
    await db.insert(automationRunLog).values({ runId: run!.id, seq: 1, stepId: "t1", path: "0", kind: "createTask", outcome: "ok", input: { progetto: hidden.id, titolo: "Altrove" }, effects: [{ kind: "task", code: `${hidden.code}-1` }] });
    const seenByLead = (await call(lead.headers, "GET", `/automations/${a.code}/runs/1`)).json() as { log: { input: { progetto: string }; effects: { code: string }[] }[]; projectIds: string[] };
    expect(seenByLead.log[0]).toMatchObject({ input: { progetto: hidden.id }, effects: [{ code: `${hidden.code}-1` }] });
    const seenByDev = (await call(dev.headers, "GET", `/automations/${a.code}/runs/1`)).json() as typeof seenByLead;
    expect(seenByDev.log[0]).toMatchObject({ input: { progetto: "", titolo: "Altrove" }, effects: [{ code: "" }] });
    expect(seenByDev.projectIds).toEqual([p.id]);
  });
});

describe("i traguardi creati da un'automazione", () => {
  it("automationCreated dice SE chiedere la riga d'origine: vero per un traguardo creato da un'esecuzione, falso per uno a mano", async () => {
    const { p, lead } = await setup();
    const a = await created(lead, p.id);
    const [run] = await db.insert(automationRuns).values({ automationId: a.id, n: 1, version: 1, title: "R", origin: "manual", status: "done" }).returning();
    await db.insert(milestones).values([
      { projectId: p.id, name: "Dall'automazione", automationRunId: run!.id },
      { projectId: p.id, name: "A mano" },
    ]);
    const list = (await call(lead.headers, "GET", `/milestones?projectId=${p.id}`)).json() as { items?: { name: string; automationCreated: boolean }[] } | { name: string; automationCreated: boolean }[];
    const items = Array.isArray(list) ? list : (list.items ?? []);
    expect(Object.fromEntries(items.map((m) => [m.name, m.automationCreated]))).toEqual({ "Dall'automazione": true, "A mano": false });
  });
});

