import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aiJobs,
  comments,
  instanceSettings,
  notifications,
  planDigest,
  prCorrections,
  projectDecisions,
  repositories,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import { t } from "@stubwise/i18n";
import { cancelOpenCorrections } from "@stubwise/notifications";
import { createTicket } from "../db/tickets.js";
import { PRESET_ROLES, type ProjectPermission } from "@stubwise/shared";
import {
  IN_FLIGHT,
  preApprovePlan,
  resolvePlan,
  revokePlanApproval,
  startRun,
  type ProjectActor,
} from "./jobs.js";

let testDb: TestDb;
let db: Db;
/** Progetto in cui nascono tutti i ticket del file. */
let projectId: string;
/** Project Lead: ha `plans.approve` (il maintainer di prima). */
let maintainer: ProjectActor;
/** Legacy Member: tutto ciò che un `member` aveva, senza `plans.approve` né `prs.adopt`. */
let operator: ProjectActor;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  ({ projectId } = await seedRepository(db));
  maintainer = await seedUser("project_lead");
  operator = await seedUser("legacy_member");
}, 120_000);

afterAll(async () => {
  await testDb.stop();
});

/** I permessi di progetto di un ruolo preset, come li calcola il server. */
function presetPermissions(key: string): ReadonlySet<ProjectPermission> {
  const role = PRESET_ROLES.find((r) => r.key === key);
  if (!role) throw new Error(`preset ${key} assente`);
  return new Set(role.permissions as ProjectPermission[]);
}

/**
 * Inserisce un utente e lo restituisce come attore coi permessi del ruolo di
 * progetto `presetKey`: serve un id REALE per la FK requested_by_user_id. Il
 * servizio legge solo i permessi che gli si passano (li calcola la rotta).
 */
async function seedUser(presetKey: string): Promise<ProjectActor> {
  const [row] = await db
    .insert(users)
    .values({
      // `admin-…` per il Project Lead: alcune asserzioni leggono il nome di chi decide.
      email: `${presetKey === "project_lead" ? "admin" : presetKey}-${randomUUID()}@example.com`,
      passwordHash: "x",
      // Il Project Lead è anche admin d'istanza: le notifiche `admins` si
      // instradano ancora sul ruolo d'istanza (fino al passaggio ai permessi).
      role: presetKey === "project_lead" ? "admin" : "member",
    })
    .returning({ id: users.id });
  return { id: row!.id, permissions: presetPermissions(presetKey) };
}

/** Crea un ticket nel progetto di test, con `implementationPlan` opzionale. */
async function seedTicket(plan?: string): Promise<string> {
  const ticket = await createTicket(db, {
    projectId,
    title: "Ticket di servizio",
    type: "bug",
    priority: "medium",
    source: "manual",
    actorId: null,
    ...(plan === undefined ? {} : { implementationPlan: plan }),
  });
  return ticket.id;
}

/** Legge il job per id (comodo per asserire lo stato persistito). */
async function readJob(jobId: string) {
  const [job] = await db.select().from(aiJobs).where(eq(aiJobs.id, jobId));
  return job;
}

/** Commenti del ticket in ordine di inserimento (createdAt, id come spareggio). */
async function readComments(ticketId: string) {
  return db
    .select()
    .from(comments)
    .where(eq(comments.ticketId, ticketId))
    .orderBy(asc(comments.createdAt), asc(comments.id));
}

/** Imposta la lingua dei contenuti dell'istanza (singleton id=1). */
async function setContentLanguage(lang: "en" | "it"): Promise<void> {
  await db
    .insert(instanceSettings)
    .values({ id: 1, contentLanguage: lang })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { contentLanguage: lang } });
}

/** Attesa breve, per osservare che una promise sia ancora pendente. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("startRun", () => {
  it("ticket inesistente → ticket_not_found", async () => {
    const result = await startRun(db, { ticketId: randomUUID(), actor: maintainer });
    expect(result).toEqual({ ok: false, error: "ticket_not_found" });
  });

  it("senza runs.start (Viewer) → forbidden e nessun job, anche chiamando il servizio direttamente", async () => {
    const ticketId = await seedTicket("Piano");
    const viewer = await seedUser("viewer");
    const result = await startRun(db, { ticketId, actor: viewer });
    expect(result).toEqual({ ok: false, error: "forbidden" });
    expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId))).toEqual([]);
  });

  it("admin + piano salvato → job queued in execute diretto, col piano e l'autore", async () => {
    const piano = "## Piano salvato\n1. Passo A";
    const ticketId = await seedTicket(piano);

    const result = await startRun(db, { ticketId, actor: maintainer });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.status).toBe("queued");
    expect(job?.resumeMode).toBe("execute");
    expect(job?.planText).toBe(piano);
    expect(job?.manualTrigger).toBe(true);
    expect(job?.requestedByUserId).toBe(maintainer.id);
    // Il maintainer approva implicitamente lanciando: nessun gate sul piano.
    expect(job?.planApprovalRequired).toBe(false);
  });

  it("senza plans.approve (Legacy Member) + piano salvato → job parcheggiato in awaiting_plan_approval col piano", async () => {
    const piano = "## Piano dell'operatore\n1. Passo A";
    const ticketId = await seedTicket(piano);

    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.status).toBe("awaiting_plan_approval");
    expect(job?.planText).toBe(piano);
    expect(job?.resumeMode).toBe("execute");
    expect(job?.manualTrigger).toBe(true);
    expect(job?.requestedByUserId).toBe(operator.id);
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("senza plans.approve, senza piano → queued col gate planApprovalRequired acceso", async () => {
    const ticketId = await seedTicket();

    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.status).toBe("queued");
    expect(job?.planApprovalRequired).toBe(true);
    expect(job?.resumeMode).toBeNull();
    expect(job?.planText).toBeNull();
    expect(job?.requestedByUserId).toBe(operator.id);
  });

  it("il gate segue il PERMESSO, non il ruolo: un Developer (runs.start, prs.adopt, niente plans.approve) passa dal gate", async () => {
    const developer = await seedUser("developer");
    const piano = "## Piano del Developer\n1. Passo A";
    const ticketId = await seedTicket(piano);

    const result = await startRun(db, { ticketId, actor: developer });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "awaiting_plan_approval" });
    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("member + piano salvato → notifica job.plan_review in inbox all'admin, agganciata al job", async () => {
    const ticketId = await seedTicket("## Piano dell'operatore da approvare");

    const result = await startRun(db, {
      ticketId,
      actor: operator,
      publicUrl: "https://stubwise.example.com",
    });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });
    const jobId = result.ok ? result.jobId : "";

    // Il parcheggio è la richiesta di approvazione: chi può approvare (admin)
    // se la deve trovare in inbox, agganciata a progetto, ticket e job.
    const rows = await db.select().from(notifications).where(eq(notifications.jobId, jobId));
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.userId).toBe(maintainer.id);
    expect(row.kind).toBe("job.plan_review");
    expect(row.projectId).toBe(projectId);
    expect(row.ticketId).toBe(ticketId);
    expect(row.event).toMatchObject({
      kind: "job.plan_review",
      ticketUrl: expect.stringMatching(/^https:\/\/stubwise\.example\.com\/#\/p\/[A-Z0-9]+\/tasks\?task=[A-Z0-9]+-\d+$/),
    });
  });

  it("admin che lancia (nessun parcheggio) → nessuna notifica job.plan_review", async () => {
    const ticketId = await seedTicket("## Piano che parte subito");

    const result = await startRun(db, { ticketId, actor: maintainer });
    expect(result.ok && result.status).toBe("queued");

    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.jobId, result.ok ? result.jobId : ""));
    expect(rows).toHaveLength(0);
  });

  it("admin + requirePlanApproval senza piano → queued col gate acceso", async () => {
    // Il flag è il guardrail dei run che nascono da una proposta del sistema
    // (il "Procedi con X" del pulse): nemmeno un maintainer scavalca il gate,
    // perché nessuno ha ancora letto un piano.
    const ticketId = await seedTicket();

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      requirePlanApproval: true,
    });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planApprovalRequired).toBe(true);
    expect(job?.requestedByUserId).toBe(maintainer.id);
  });

  it("admin + requirePlanApproval + piano salvato → parcheggio in awaiting_plan_approval, con notifica", async () => {
    const piano = "## Piano della proposta\n1. Passo A";
    const ticketId = await seedTicket(piano);

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      requirePlanApproval: true,
      publicUrl: "https://stubwise.example.com",
    });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });
    const jobId = result.ok ? result.jobId : "";

    const job = await readJob(jobId);
    expect(job?.status).toBe("awaiting_plan_approval");
    expect(job?.planText).toBe(piano);
    expect(job?.resumeMode).toBe("execute");
    expect(job?.planApprovalRequired).toBe(true);

    // Il parcheggio nato qui (non dal worker) deve comunque chiedere
    // l'approvazione a voce alta: stessa notifica del ramo operator.
    const rows = await db.select().from(notifications).where(eq(notifications.jobId, jobId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("job.plan_review");
    expect(rows[0]!.ticketId).toBe(ticketId);
  });

  it("member + piano salvato + mode:ai_plan → flusso normale queued (il piano non si usa)", async () => {
    const ticketId = await seedTicket("## Piano da NON usare");

    const result = await startRun(db, { ticketId, actor: operator, mode: "ai_plan" });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.resumeMode).toBeNull();
    expect(job?.planText).toBeNull();
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("withInstructions su ticket senza piano → resumeMode=fix", async () => {
    const ticketId = await seedTicket();

    const result = await startRun(db, { ticketId, actor: maintainer, withInstructions: true });
    expect(result.ok).toBe(true);

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.resumeMode).toBe("fix");
    expect(job?.planText).toBeNull();
  });

  it("il piano salvato VINCE su withInstructions", async () => {
    const piano = "## Piano che vince";
    const ticketId = await seedTicket(piano);

    const result = await startRun(db, { ticketId, actor: maintainer, withInstructions: true });
    expect(result.ok).toBe(true);

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.resumeMode).toBe("execute");
    expect(job?.planText).toBe(piano);
  });

  it.each(IN_FLIGHT)(
    "ultimo job in %s → job_in_flight, e il job NON viene toccato",
    async (status) => {
      const ticketId = await seedTicket();
      const [existing] = await db
        .insert(aiJobs)
        .values({ ticketId, status, planText: "piano in volo", error: "vecchio errore" })
        .returning();

      const result = await startRun(db, { ticketId, actor: maintainer });
      expect(result).toEqual({ ok: false, error: "job_in_flight", jobStatus: status });

      const job = await readJob(existing!.id);
      expect(job?.status).toBe(status);
      expect(job?.planText).toBe("piano in volo");
      expect(job?.error).toBe("vecchio errore");
      expect(job?.requestedByUserId).toBeNull();
      // Nessun job nuovo accodato accanto a quello in volo.
      const all = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
      expect(all).toHaveLength(1);
    },
  );

  it.each(["held", "failed", "pr_closed", "skipped", "pr_opened", "pr_merged"] as const)(
    "ultimo job in %s → riusa la riga, azzerando started/finished/error",
    async (status) => {
      const ticketId = await seedTicket();
      const [existing] = await db
        .insert(aiJobs)
        .values({
          ticketId,
          status,
          startedAt: new Date(),
          finishedAt: new Date(),
          error: "vecchio errore",
          manualTrigger: false,
          lastActivityAt: new Date(Date.now() - 60_000),
        })
        .returning();

      const result = await startRun(db, { ticketId, actor: maintainer });
      expect(result).toEqual({ ok: true, jobId: existing!.id, status: "queued" });

      const job = await readJob(existing!.id);
      expect(job?.status).toBe("queued");
      expect(job?.manualTrigger).toBe(true);
      expect(job?.startedAt).toBeNull();
      expect(job?.finishedAt).toBeNull();
      expect(job?.error).toBeNull();
      expect(job?.requestedByUserId).toBe(maintainer.id);
      expect(job!.lastActivityAt.getTime()).toBeGreaterThan(existing!.lastActivityAt.getTime());
      // Riuso, non duplicazione.
      const all = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
      expect(all).toHaveLength(1);
    },
  );

  it("due startRun concorrenti su un ticket vergine: UN solo job, l'altro job_in_flight", async () => {
    const ticketId = await seedTicket();

    const results = await Promise.all([
      startRun(db, { ticketId, actor: maintainer }),
      startRun(db, { ticketId, actor: maintainer }),
    ]);

    const started = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);
    expect(started).toHaveLength(1);
    expect(rejected).toEqual([{ ok: false, error: "job_in_flight", jobStatus: "queued" }]);

    const jobs = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe("queued");
  });

  it("startRun ATTENDE chi tiene il lock del ticket, poi ne vede il job", async () => {
    const ticketId = await seedTicket();

    // Scrittore concorrente: prende il lock del ticket, accoda un job e tiene
    // la transazione APERTA. È lo scenario che il solo `select` di startRun non
    // vedrebbe (il job non è ancora committato) e che senza lock lo porterebbe
    // ad accodarne un secondo.
    let release!: () => void;
    const holdOpen = new Promise<void>((resolve) => {
      release = resolve;
    });
    // BARRIERA: `db.transaction(...)` parte ma non è atteso, quindi senza
    // questo segnale non c'è NIENTE che garantisca che il writer abbia già il
    // lock quando `startRun` parte. Su un runner lento vinceva `startRun`: lock
    // preso per primo, nessun job ancora inserito da vedere, e la race con
    // `delay(250)` si risolveva con un `{ ok: true, status: "queued" }` invece
    // che col simbolo `pending`. Era il test a essere in corsa con sé stesso,
    // non il codice: la CI l'ha colto una volta, e un `await delay(50)` prima
    // del lock lo riproduce in locale ogni volta.
    let lockHeld!: () => void;
    const writerReady = new Promise<void>((resolve) => {
      lockHeld = resolve;
    });
    const writer = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticketId}))`);
      await tx.insert(aiJobs).values({ ticketId, status: "queued" });
      lockHeld();
      await holdOpen;
    });

    try {
      // Da qui in poi il writer tiene DAVVERO il lock e il job è inserito (non
      // committato): è la precondizione che lo scenario descrive.
      await writerReady;
      const running = startRun(db, { ticketId, actor: maintainer });
      // Finché il writer non committa, startRun deve restare bloccato sul lock.
      const pending = Symbol("pending");
      const raced = await Promise.race([running, delay(250).then(() => pending)]);
      expect(raced).toBe(pending);

      release();
      await writer;

      // Sbloccato, legge lo stato REALE del ticket: c'è già un job in coda.
      await expect(running).resolves.toEqual({
        ok: false,
        error: "job_in_flight",
        jobStatus: "queued",
      });
    } finally {
      release();
      await writer.catch(() => undefined);
    }

    const jobs = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
    expect(jobs).toHaveLength(1);
  });

  // --- Il job di una CORREZIONE (ciclo post-PR) -----------------------------

  /**
   * Numero di PR diverso per ogni seed: l'indice unico parziale
   * `pr_corrections_queued_unique` è su `(repository_id, pr_number)`, e tutti i
   * ticket del file stanno sulla stessa repository.
   */
  let nextPrNumber = 4200;

  async function seedCorrectionJob(
    ticketId: string,
    opts: {
      correctionStatus: "queued" | "done";
      jobStatus: "held" | "pr_opened" | "failed" | "queued" | "fixing";
      /** Solo per `held`; default `budget`. */
      heldReason?: "budget" | "limit" | "other";
    },
  ) {
    const [repo] = await db
      .select({ id: repositories.id })
      .from(repositories)
      .where(eq(repositories.projectId, projectId));
    const [correction] = await db
      .insert(prCorrections)
      .values({
        ticketId,
        repositoryId: repo!.id,
        prNumber: nextPrNumber++,
        trigger: "review",
        status: opts.correctionStatus,
      })
      .returning();
    const [job] = await db
      .insert(aiJobs)
      .values({
        ticketId,
        status: opts.jobStatus,
        correctionId: correction!.id,
        manualTrigger: false,
        ...(opts.jobStatus === "held" ? { heldReason: opts.heldReason ?? "budget" } : {}),
      })
      .returning();
    return { correction: correction!, job: job! };
  }

  it("l'ultimo job è di una CORREZIONE conclusa: il rilancio ne crea uno nuovo, e quello della correzione resta suo", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "done",
      jobStatus: "pr_opened",
    });

    const result = await startRun(db, { ticketId, actor: maintainer });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.jobId).not.toBe(correctionJob.id);
    const fresh = await readJob(result.jobId);
    expect(fresh).toMatchObject({ status: "queued", correctionId: null });
    const old = await readJob(correctionJob.id);
    expect(old).toMatchObject({ status: "pr_opened", correctionId: correction.id });
  });

  it("CORREZIONE conclusa con job failed: il rilancio di un OPERATORE è un fix nuovo, e passa dal gate del piano", async () => {
    const ticketId = await seedTicket("## Piano salvato");
    const { job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "done",
      jobStatus: "failed",
    });

    const result = await startRun(db, { ticketId, actor: operator });

    expect(result).toMatchObject({ ok: true, status: "awaiting_plan_approval" });
    if (!result.ok) return;
    expect(result.jobId).not.toBe(correctionJob.id);
    expect(await readJob(result.jobId)).toMatchObject({
      correctionId: null,
      planApprovalRequired: true,
    });
    expect(await readJob(correctionJob.id)).toMatchObject({ status: "failed" });
  });

  it("CORREZIONE held per budget: run-ai la FORZA — stesso job, correctionId intatto, manualTrigger true", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
    });

    const result = await startRun(db, { ticketId, actor: maintainer });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.jobId).toBe(correctionJob.id);
    expect(await readJob(correctionJob.id)).toMatchObject({
      status: "queued",
      correctionId: correction.id,
      manualTrigger: true,
      planApprovalRequired: false,
    });
    // Nessun job in più sul ticket.
    const all = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
    expect(all).toHaveLength(1);
    // La correzione è sempre la stessa, ancora in coda.
    const [corr] = await db.select().from(prCorrections).where(eq(prCorrections.id, correction.id));
    expect(corr!.status).toBe("queued");
  });

  it("OPERATORE su una correzione held per BUDGET: needs_maintainer, e niente cambia in colonna", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "budget",
    });
    const before = await readJob(correctionJob.id);

    const result = await startRun(db, { ticketId, actor: operator });

    expect(result).toEqual({ ok: false, error: "needs_maintainer" });
    // Il divieto è sul VALORE in colonna, non solo sulla risposta.
    expect(await readJob(correctionJob.id)).toEqual(before);
    expect(before).toMatchObject({ status: "held", heldReason: "budget", manualTrigger: false });
    const [corr] = await db.select().from(prCorrections).where(eq(prCorrections.id, correction.id));
    expect(corr!.status).toBe("queued");
    expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId))).toHaveLength(1);
  });

  it("stessi dati, il MAINTAINER: la correzione held per budget la forza, scavalcando il budget", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "budget",
    });

    const result = await startRun(db, { ticketId, actor: maintainer });

    expect(result).toMatchObject({ ok: true, jobId: correctionJob.id, status: "queued" });
    expect(await readJob(correctionJob.id)).toMatchObject({
      status: "queued",
      correctionId: correction.id,
      manualTrigger: true,
      requestedByUserId: maintainer.id,
      planApprovalRequired: false,
    });
  });

  it.each(["limit", "other"] as const)(
    "stessi dati, due ruoli: held per %s la riprendono entrambi, ma solo il maintainer con manualTrigger",
    async (heldReason) => {
      for (const [actor, expected] of [
        [maintainer, true],
        [operator, false],
      ] as const) {
        const ticketId = await seedTicket();
        const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
          correctionStatus: "queued",
          jobStatus: "held",
          heldReason,
        });

        const result = await startRun(db, { ticketId, actor });

        expect(result).toMatchObject({ ok: true, jobId: correctionJob.id, status: "queued" });
        expect(await readJob(correctionJob.id)).toMatchObject({
          status: "queued",
          correctionId: correction.id,
          manualTrigger: expected,
          requestedByUserId: actor.id,
          planApprovalRequired: false,
        });
      }
    },
  );

  // Voluto: `manualTrigger` lo decide chi agisce ORA. Un member che riprende
  // una correzione ferma per `limit` avviata da un admin la declassa.
  it("OPERATORE riprende una correzione held per limit avviata da un ADMIN: manualTrigger true → false", async () => {
    const ticketId = await seedTicket();
    const { job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "limit",
    });
    await db.update(aiJobs).set({ manualTrigger: true }).where(eq(aiJobs.id, correctionJob.id));

    const result = await startRun(db, { ticketId, actor: operator });

    expect(result).toMatchObject({ ok: true, jobId: correctionJob.id });
    expect(await readJob(correctionJob.id)).toMatchObject({ status: "queued", manualTrigger: false });
  });

  // La forzatura è guardata anche sul MOTIVO: il permesso di un member è
  // stato deciso su `limit`; se intanto il job è ripassato `held` per BUDGET,
  // l'UPDATE non deve toccarlo. La corsa si riproduce davvero: un'altra
  // transazione tiene la riga, startRun legge `limit` e resta fermo
  // sull'UPDATE; la riga passa a `budget` e solo allora startRun prosegue.
  it("held per limit che diventa budget fra la lettura e la forzatura: un OPERATORE non la forza", async () => {
    const ticketId = await seedTicket();
    const { job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "limit",
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select id from ai_jobs where id = ${correctionJob.id} for update`);
      locked();
      await gate;
      await tx.update(aiJobs).set({ heldReason: "budget" }).where(eq(aiJobs.id, correctionJob.id));
    });
    await lockedP;

    const running = startRun(db, { ticketId, actor: operator });
    // startRun ha letto `limit` ed è fermo sull'UPDATE (lock di riga).
    for (let i = 0; i < 200; i++) {
      const rows = await db.execute(sql`select count(*)::int as n from pg_locks where not granted`);
      if ((rows as unknown as Array<{ n: number }>)[0]!.n > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    release();
    await holder;
    const result = await running;

    expect(result.ok).toBe(false);
    expect(await readJob(correctionJob.id)).toMatchObject({
      status: "held",
      heldReason: "budget",
      manualTrigger: false,
    });
  });

  it("CORREZIONE held forzata da un OPERATORE: niente gate del piano (una correzione non è un piano nuovo)", async () => {
    const ticketId = await seedTicket("## Piano salvato");
    const { job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "limit",
    });

    const result = await startRun(db, { ticketId, actor: operator });

    expect(result.ok).toBe(true);
    expect(await readJob(correctionJob.id)).toMatchObject({ status: "queued", planApprovalRequired: false });
  });

  it.each(["queued", "fixing"] as const)(
    "CORREZIONE col job vivo (%s): job_in_flight, nulla cambia",
    async (jobStatus) => {
      const ticketId = await seedTicket();
      const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
        correctionStatus: "queued",
        jobStatus,
      });

      const result = await startRun(db, { ticketId, actor: maintainer });

      expect(result).toEqual({ ok: false, error: "job_in_flight", jobStatus });
      expect(await readJob(correctionJob.id)).toMatchObject({
        status: jobStatus,
        correctionId: correction.id,
        manualTrigger: false,
      });
      const all = await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
      expect(all).toHaveLength(1);
    },
  );

  // --- G5: «Riprendi» dice QUALE correzione (`resumeCorrectionJobId`) -------

  /** Fotografia di job e correzione, per asserire che niente è stato scritto. */
  async function snapshot(ticketId: string, correctionId: string) {
    const jobs = await db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.ticketId, ticketId))
      .orderBy(asc(aiJobs.createdAt), asc(aiJobs.id));
    const [corr] = await db.select().from(prCorrections).where(eq(prCorrections.id, correctionId));
    return { jobs, corr };
  }

  it("G5 corsa: la correzione held viene ANNULLATA (PR mergiata), poi «Riprendi» → correction_not_held, niente scritto", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
    });
    // La schermata ha letto `heldJobId = correctionJob.id`; intanto la PR è
    // stata mergiata e il webhook ha annullato la correzione.
    await cancelOpenCorrections(db, { repositoryId: correction.repositoryId, prNumber: correction.prNumber });
    const before = await snapshot(ticketId, correction.id);
    expect(before.corr!.status).toBe("cancelled");
    expect(before.jobs).toHaveLength(1);
    expect(before.jobs[0]!.status).toBe("skipped");

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      resumeCorrectionJobId: correctionJob.id,
    });

    expect(result).toEqual({ ok: false, error: "correction_not_held" });
    // Nessun fix nuovo (prima: un INSERT con manualTrigger true, oltre il budget).
    expect(await snapshot(ticketId, correction.id)).toEqual(before);
  });

  it("G5: correzione RICONCILIATA (job failed) → correction_not_held, niente scritto", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "done",
      jobStatus: "failed",
    });
    const before = await snapshot(ticketId, correction.id);

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      resumeCorrectionJobId: correctionJob.id,
    });

    expect(result).toEqual({ ok: false, error: "correction_not_held" });
    expect(await snapshot(ticketId, correction.id)).toEqual(before);
  });

  it("G5: l'id di un job che NON è l'ultimo del ticket → correction_not_held, niente scritto", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
    });
    // Un job più recente (un fix concluso) diventa l'ultimo del ticket.
    await db.insert(aiJobs).values({
      ticketId,
      status: "pr_opened",
      createdAt: new Date(Date.now() + 60_000),
    });
    const before = await snapshot(ticketId, correction.id);

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      resumeCorrectionJobId: correctionJob.id,
    });

    expect(result).toEqual({ ok: false, error: "correction_not_held" });
    expect(await snapshot(ticketId, correction.id)).toEqual(before);
  });

  it("G5: l'id del job held ancora in piedi → forzata come sempre (stesso job, correctionId intatto)", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
    });

    const result = await startRun(db, {
      ticketId,
      actor: maintainer,
      resumeCorrectionJobId: correctionJob.id,
    });

    expect(result).toEqual({ ok: true, jobId: correctionJob.id, status: "queued" });
    expect(await readJob(correctionJob.id)).toMatchObject({
      status: "queued",
      correctionId: correction.id,
      manualTrigger: true,
      planApprovalRequired: false,
    });
    expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, ticketId))).toHaveLength(1);
  });

  it("G5: OPERATORE con l'id su una correzione held per BUDGET → needs_maintainer (il permesso resta), niente scritto", async () => {
    const ticketId = await seedTicket();
    const { correction, job: correctionJob } = await seedCorrectionJob(ticketId, {
      correctionStatus: "queued",
      jobStatus: "held",
      heldReason: "budget",
    });
    const before = await snapshot(ticketId, correction.id);

    const result = await startRun(db, {
      ticketId,
      actor: operator,
      resumeCorrectionJobId: correctionJob.id,
    });

    expect(result).toEqual({ ok: false, error: "needs_maintainer" });
    expect(await snapshot(ticketId, correction.id)).toEqual(before);
  });
});

describe("startRun — pre-approvazione del piano (fase 7)", () => {
  /** Approva IN DB il piano corrente del ticket, come farebbe la rotta di pre-approvazione. */
  async function approvePlan(ticketId: string, plan: string, byUserId = maintainer.id): Promise<void> {
    await db
      .update(tickets)
      .set({
        planApprovedAt: new Date(),
        planApprovedByUserId: byUserId,
        planApprovedDigest: planDigest(plan),
      })
      .where(eq(tickets.id, ticketId));
  }

  it("member + piano pre-approvato → job queued in execute diretto (nessun parcheggio)", async () => {
    const piano = "## Piano approvato in anticipo\n1. Passo A";
    const ticketId = await seedTicket(piano);
    await approvePlan(ticketId, piano);

    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });

    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.status).toBe("queued");
    expect(job?.resumeMode).toBe("execute");
    expect(job?.planText).toBe(piano);
    expect(job?.planApprovalRequired).toBe(false);

    // Nessuna richiesta di approvazione: il piano era già stato letto.
    const rows = await db.select().from(notifications).where(eq(notifications.jobId, job!.id));
    expect(rows).toHaveLength(0);
  });

  it("member + piano modificato DOPO l'approvazione → il digest non combacia più, torna sul gate", async () => {
    const pianoApprovato = "## Piano approvato\n1. Passo A";
    const ticketId = await seedTicket(pianoApprovato);
    await approvePlan(ticketId, pianoApprovato);

    // Il piano viene riscritto (MCP set_plan / PUT /plan / worker): il digest
    // approvato resta quello del testo VECCHIO.
    const pianoModificato = "## Piano approvato\n1. Passo A\n2. Passo B in più";
    await db.update(tickets).set({ implementationPlan: pianoModificato }).where(eq(tickets.id, ticketId));

    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });
    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planText).toBe(pianoModificato);
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("requirePlanApproval vince SEMPRE sulla pre-approvazione (anche per un member)", async () => {
    const piano = "## Piano di una proposta del sistema\n1. Passo A";
    const ticketId = await seedTicket(piano);
    await approvePlan(ticketId, piano);

    const result = await startRun(db, { ticketId, actor: operator, requirePlanApproval: true });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });
    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("un maintainer non cambia comportamento: la pre-approvazione riguarda solo il gate del member", async () => {
    const piano = "## Piano\n1. Passo A";
    const ticketId = await seedTicket(piano);
    await approvePlan(ticketId, piano);

    const result = await startRun(db, { ticketId, actor: maintainer });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });
    const job = await readJob(result.ok ? result.jobId : "");
    // Era già "queued" senza gate per un maintainer: la pre-approvazione non
    // introduce differenze osservabili sul suo percorso.
    expect(job?.planApprovalRequired).toBe(false);
  });

  it("member + piano revocato → il gate torna a chiudersi (fase 7, Task 3: seconda strada d'uscita)", async () => {
    // La prima strada (piano riscritto → digest che non torna) è già coperta
    // sopra. Questa è la seconda: la pre-approvazione revocata ESPLICITAMENTE
    // da un maintainer, piano invariato — il digest ci sarebbe ancora, ma
    // `planApprovedAt` è tornato null e basta a riattivare il gate.
    const piano = "## Piano pre-approvato poi revocato\n1. Passo A";
    const ticketId = await seedTicket(piano);
    await approvePlan(ticketId, piano);

    const revoked = await revokePlanApproval(db, { ticketId, actor: maintainer });
    expect(revoked).toEqual({ ok: true });

    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toEqual({
      ok: true,
      jobId: expect.any(String),
      status: "awaiting_plan_approval",
    });
    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planText).toBe(piano);
    expect(job?.planApprovalRequired).toBe(true);
  });

  it("member + piano pre-approvato ma mode:ai_plan → il gate torna attivo (si pianifica da capo)", async () => {
    const piano = "## Piano da NON eseguire (mode:ai_plan chiede una pianificazione nuova)";
    const ticketId = await seedTicket(piano);
    await approvePlan(ticketId, piano);

    const result = await startRun(db, { ticketId, actor: operator, mode: "ai_plan" });
    expect(result).toEqual({ ok: true, jobId: expect.any(String), status: "queued" });
    const job = await readJob(result.ok ? result.jobId : "");
    expect(job?.planApprovalRequired).toBe(true);
    expect(job?.resumeMode).toBeNull();
    expect(job?.planText).toBeNull();
  });
});

describe("resolvePlan", () => {
  /** Inserisce un job fermo sul gate del piano, con residui da azzerare. */
  async function seedAwaitingJob(ticketId: string, planText = "## Piano proposto\n1. Passo A") {
    const [job] = await db
      .insert(aiJobs)
      .values({
        ticketId,
        status: "awaiting_plan_approval",
        planText,
        planSummary: "Il piano corregge la somma.",
        startedAt: new Date(),
        finishedAt: new Date(),
        error: "vecchio errore",
        planApprovalRequired: true,
      })
      .returning();
    return job!;
  }

  beforeAll(async () => {
    // Default esplicito: i test sulla lingua impostano il proprio valore.
    await setContentLanguage("en");
  });

  it.each(["legacy_member", "developer"])(
    "senza plans.approve (%s) → forbidden, sia approvando sia rifiutando, e il job resta fermo sul gate",
    async (presetKey) => {
      const actor = await seedUser(presetKey);
      for (const mode of ["execute", "fix"] as const) {
        const ticketId = await seedTicket();
        const job = await seedAwaitingJob(ticketId);

        const result = await resolvePlan(db, {
          ticketId,
          actor,
          mode,
          ...(mode === "fix" ? { instructions: "rifai" } : {}),
        });
        expect(result).toEqual({ ok: false, error: "forbidden" });

        const unchanged = await readJob(job.id);
        expect(unchanged?.status).toBe("awaiting_plan_approval");
        expect(await readComments(ticketId)).toHaveLength(0);
        const decisions = await db
          .select()
          .from(projectDecisions)
          .where(eq(projectDecisions.ticketId, ticketId));
        expect(decisions).toHaveLength(0);
      }
    },
  );

  it("senza plans.approve → preApprovePlan e revokePlanApproval forbidden, colonne invariate", async () => {
    const developer = await seedUser("developer");
    const piano = "## Piano da pre-approvare\n1. Passo A";

    // Pre-approvazione: niente scritto, né sul ticket né nel registro.
    const fresh = await seedTicket(piano);
    expect(await preApprovePlan(db, { ticketId: fresh, actor: developer })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const [notApproved] = await db.select().from(tickets).where(eq(tickets.id, fresh));
    expect(notApproved).toMatchObject({
      planApprovedAt: null,
      planApprovedByUserId: null,
      planApprovedDigest: null,
    });
    expect(
      await db.select().from(projectDecisions).where(eq(projectDecisions.ticketId, fresh)),
    ).toHaveLength(0);

    // Revoca: la pre-approvazione di chi può resta lì.
    const approved = await seedTicket(piano);
    expect((await preApprovePlan(db, { ticketId: approved, actor: maintainer })).ok).toBe(true);
    expect(await revokePlanApproval(db, { ticketId: approved, actor: developer })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const [stillApproved] = await db.select().from(tickets).where(eq(tickets.id, approved));
    expect(stillApproved?.planApprovedByUserId).toBe(maintainer.id);
    expect(stillApproved?.planApprovedDigest).toBe(planDigest(piano));
  });

  it("ticket inesistente → ticket_not_found", async () => {
    const result = await resolvePlan(db, {
      ticketId: randomUUID(),
      actor: maintainer,
      mode: "execute",
    });
    expect(result).toEqual({ ok: false, error: "ticket_not_found" });
  });

  it("admin senza job in attesa → plan_not_pending", async () => {
    const ticketId = await seedTicket();
    await db.insert(aiJobs).values({ ticketId, status: "queued" });

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(result).toEqual({ ok: false, error: "plan_not_pending" });
    expect(await readComments(ticketId)).toHaveLength(0);
  });

  it("execute: job queued+execute, piano CONSERVATO, residui azzerati, commento di sistema", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(result).toEqual({ ok: true, jobId: job.id, changedNotificationIds: [], stopped: false });

    const updated = await readJob(job.id);
    expect(updated?.status).toBe("queued");
    expect(updated?.resumeMode).toBe("execute");
    expect(updated?.planText).toBe("## Piano proposto\n1. Passo A");
    // Il riassunto è la faccia leggibile DI QUEL piano: vive e muore con lui.
    expect(updated?.planSummary).toBe("Il piano corregge la somma.");
    expect(updated?.startedAt).toBeNull();
    expect(updated?.finishedAt).toBeNull();
    expect(updated?.error).toBeNull();

    const cmts = await readComments(ticketId);
    expect(cmts).toHaveLength(1);
    expect(cmts[0]!.authorType).toBe("system");
    expect(cmts[0]!.body).toBe(t("en", "comment.planApproved"));
  });

  it("fix CON istruzioni: job queued+fix, piano azzerato per la ripianificazione", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "fix", instructions: "Usa la cache." });
    expect(result).toEqual({ ok: true, jobId: job.id, changedNotificationIds: [], stopped: false });

    const updated = await readJob(job.id);
    expect(updated?.status).toBe("queued");
    expect(updated?.resumeMode).toBe("fix");
    expect(updated?.planText).toBeNull();
    // Azzerati INSIEME: un riassunto sopravvissuto al piano che descrive
    // resterebbe nelle card a raccontare un piano che non esiste più.
    expect(updated?.planSummary).toBeNull();

    const cmts = await readComments(ticketId);
    expect(cmts.map((c) => c.body)).toEqual(["Usa la cache.", t("en", "comment.planRejected")]);
  });

  it("fix SENZA istruzioni: il lavoro si ferma (skipped, terminale), niente ripianificazione", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "fix" });
    expect(result).toEqual({ ok: true, jobId: job.id, changedNotificationIds: [], stopped: true });

    const updated = await readJob(job.id);
    expect(updated?.status).toBe("skipped");
    // Non torna in coda: nessuna ripresa da fare.
    expect(updated?.resumeMode).not.toBe("fix");
    expect(updated?.finishedAt).toBeInstanceOf(Date);
    expect(updated?.cancelRequestedByUserId).toBe(maintainer.id);
    expect(updated?.planText).toBeNull();
    expect(updated?.planSummary).toBeNull();

    const cmts = await readComments(ticketId);
    expect(cmts).toHaveLength(1);
    expect(cmts[0]!.authorType).toBe("system");
    expect(cmts[0]!.body).toBe(t("en", "comment.planRejectedStopped"));

    // Il gate è chiuso: un secondo rifiuto non trova più niente.
    expect(await resolvePlan(db, { ticketId, actor: maintainer, mode: "fix" })).toEqual({
      ok: false,
      error: "plan_not_pending",
    });
  });

  it("prende l'ultimo job AWAITING anche con un job più recente in altro stato", async () => {
    const ticketId = await seedTicket();
    const awaiting = await seedAwaitingJob(ticketId);
    const [newer] = await db
      .insert(aiJobs)
      .values({
        ticketId,
        status: "failed",
        createdAt: new Date(awaiting.createdAt.getTime() + 60_000),
      })
      .returning();

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(result).toEqual({ ok: true, jobId: awaiting.id, changedNotificationIds: [], stopped: false });

    // Il job più recente resta intatto.
    const untouched = await readJob(newer!.id);
    expect(untouched?.status).toBe("failed");
  });

  it("con instructions: inserisce il commento del team (autore = admin) prima di quello di sistema", async () => {
    const ticketId = await seedTicket();
    await seedAwaitingJob(ticketId);

    const result = await resolvePlan(db, {
      ticketId,
      actor: maintainer,
      mode: "fix",
      instructions: "Ripianifica senza toccare lo schema del DB.",
    });
    expect(result.ok).toBe(true);

    // Il commento del team è authorType 'user': è esattamente ciò che il
    // re-plan del worker rilegge come "indicazioni del team".
    const cmts = await readComments(ticketId);
    expect(cmts).toHaveLength(2);
    // L'ORDINE conta: la timeline ordina per createdAt, e le istruzioni devono
    // precedere la nota di sistema che le segue.
    expect(cmts.map((c) => c.authorType)).toEqual(["user", "system"]);
    const [team, system] = cmts;
    expect(team!.body).toBe("Ripianifica senza toccare lo schema del DB.");
    expect(team!.authorId).toBe(maintainer.id);
    expect(system!.createdAt.getTime()).toBeGreaterThan(team!.createdAt.getTime());
  });

  it("fix SENZA istruzioni su un job di correzione: la correzione si chiude insieme al job", async () => {
    const ticketId = await seedTicket();
    const [repo] = await db.select({ id: repositories.id }).from(repositories).where(eq(repositories.projectId, projectId));
    const [correction] = await db
      .insert(prCorrections)
      .values({ ticketId, repositoryId: repo!.id, prNumber: 9000 + Math.floor(Math.random() * 1000), trigger: "review", status: "queued" })
      .returning();
    const job = await seedAwaitingJob(ticketId);
    await db.update(aiJobs).set({ correctionId: correction!.id }).where(eq(aiJobs.id, job.id));

    expect((await resolvePlan(db, { ticketId, actor: maintainer, mode: "fix" })).ok).toBe(true);
    expect((await readJob(job.id))?.status).toBe("skipped");
    const [after] = await db.select().from(prCorrections).where(eq(prCorrections.id, correction!.id));
    expect(after?.status).toBe("done");
  });

  it("instructions vuote o solo spazi: nessun commento del team, e valgono come nessuna (il lavoro si ferma)", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    const result = await resolvePlan(db, {
      ticketId,
      actor: maintainer,
      mode: "fix",
      instructions: "   ",
    });
    expect(result.ok).toBe(true);

    const cmts = await readComments(ticketId);
    expect(cmts).toHaveLength(1);
    expect(cmts[0]!.authorType).toBe("system");
    expect((await readJob(job.id))?.status).toBe("skipped");
  });

  it("idempotenza: la seconda chiamata → plan_not_pending, un solo commento di sistema", async () => {
    const ticketId = await seedTicket();
    await seedAwaitingJob(ticketId);

    const first = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(first.ok).toBe(true);
    const second = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(second).toEqual({ ok: false, error: "plan_not_pending" });

    expect(await readComments(ticketId)).toHaveLength(1);
  });

  /** Riga d'inbox `job.plan_review` per il destinatario dato, agganciata al job. */
  async function seedPlanReview(userId: string, ticketId: string, jobId: string) {
    const [row] = await db
      .insert(notifications)
      .values({
        userId,
        projectId,
        ticketId,
        jobId,
        kind: "job.plan_review",
        event: {
          kind: "job.plan_review",
          ticketNumber: 1,
          ticketTitle: "Ticket di servizio",
          projectName: "Progetto di test",
          ticketUrl: "https://stubwise.test/tickets/1",
        },
      })
      .returning({ id: notifications.id });
    return row!.id;
  }

  // La decisione sul piano chiude l'inbox di TUTTI, non solo di chi decide e non
  // solo sulla superficie da cui ha deciso. Questi test guardano la via DIRETTA
  // — `resolvePlan` senza passare da `executeAction` — che è quella della pagina
  // ticket: prima della propagazione nel servizio lasciava le copie aperte e i
  // DM Slack coi bottoni di una scelta già fatta.
  for (const mode of ["execute", "fix"] as const) {
    it(`${mode}: chiude le copie job.plan_review di tutti e ne accoda l'aggiornamento Slack`, async () => {
      const ticketId = await seedTicket();
      const job = await seedAwaitingJob(ticketId);
      const other = await seedUser("project_lead");
      const mine = await seedPlanReview(maintainer.id, ticketId, job.id);
      const theirs = await seedPlanReview(other.id, ticketId, job.id);

      const result = await resolvePlan(db, { ticketId, actor: maintainer, mode });
      expect(result.ok).toBe(true);
      expect(result.ok ? [...result.changedNotificationIds].sort() : []).toEqual(
        [mine, theirs].sort(),
      );

      for (const id of [mine, theirs]) {
        const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
        expect(row?.status).toBe("handled");
        // Attribuita a chi ha deciso, anche sulla copia altrui.
        expect(row?.handledByUserId).toBe(maintainer.id);
        expect(row?.handledAt).toBeInstanceOf(Date);
      }

      // Ogni copia ha il suo aggiornamento in coda: il poller riscriverà quel DM
      // togliendo i bottoni e aggiungendo la nota.
    });
  }

  it("non tocca le notifiche di ALTRO kind sullo stesso job", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);
    const planReview = await seedPlanReview(maintainer.id, ticketId, job.id);
    const [failed] = await db
      .insert(notifications)
      .values({
        userId: maintainer.id,
        projectId,
        ticketId,
        jobId: job.id,
        kind: "job.failed",
        event: { kind: "job.failed" },
      })
      .returning({ id: notifications.id });

    const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(result.ok && result.changedNotificationIds).toEqual([planReview]);

    // Il fallimento di ieri non si archivia approvando il piano di oggi.
    const [row] = await db.select().from(notifications).where(eq(notifications.id, failed!.id));
    expect(row?.status).toBe("open");
  });

  it("il commento di sistema segue la lingua dei contenuti dell'istanza", async () => {
    await setContentLanguage("it");
    try {
      const ticketId = await seedTicket();
      await seedAwaitingJob(ticketId);

      const result = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
      expect(result.ok).toBe(true);

      const cmts = await readComments(ticketId);
      expect(cmts[0]!.body).toBe(t("it", "comment.planApproved"));
      expect(cmts[0]!.body).toMatch(/approvat/i);
    } finally {
      await setContentLanguage("en");
    }
  });
});

describe("resolvePlan — registro decisioni", () => {
  /** Job fermo sul gate, come in `describe("resolvePlan")`. */
  async function seedAwaitingJob(ticketId: string) {
    const [job] = await db
      .insert(aiJobs)
      .values({
        ticketId,
        status: "awaiting_plan_approval",
        planText: "## Piano proposto\n1. Passo A",
        planSummary: "Il piano corregge la somma.",
        planApprovalRequired: true,
      })
      .returning();
    return job!;
  }

  /** Decisioni del ticket dato, dalla più vecchia. */
  async function readDecisions(ticketId: string) {
    return db
      .select()
      .from(projectDecisions)
      .where(eq(projectDecisions.ticketId, ticketId))
      .orderBy(asc(projectDecisions.createdAt), asc(projectDecisions.sourceKey));
  }

  beforeAll(async () => {
    await setContentLanguage("en");
  });

  it("l'approvazione lascia una decisione col titolo del ticket e l'attore", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    expect((await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" })).ok).toBe(true);

    const rows = await readDecisions(ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: "plan_review",
      sourceKey: `plan_review:${job.id}:1`,
      title: "Ticket di servizio",
      decision: t("en", "decision.plan.approved"),
      decidedByUserId: maintainer.id,
    });
    expect(rows[0]?.sourceRef).toMatchObject({ jobId: job.id, mode: "execute" });
  });

  it("il rifiuto CON istruzioni registra le istruzioni come decisione", async () => {
    const ticketId = await seedTicket();
    await seedAwaitingJob(ticketId);

    expect(
      (
        await resolvePlan(db, {
          ticketId,
          actor: maintainer,
          mode: "fix",
          instructions: "Non toccare le API pubbliche.",
        })
      ).ok,
    ).toBe(true);

    const rows = await readDecisions(ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe(
      t("en", "decision.plan.rejected", { instructions: "Non toccare le API pubbliche." }),
    );
  });

  it("il rifiuto SENZA istruzioni registra che il lavoro si è fermato (template, nessun testo libero)", async () => {
    const ticketId = await seedTicket();
    await seedAwaitingJob(ticketId);

    expect((await resolvePlan(db, { ticketId, actor: maintainer, mode: "fix" })).ok).toBe(true);

    const rows = await readDecisions(ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe(t("en", "decision.plan.rejectedStopped"));
  });

  it("due cicli sullo stesso job sono due decisioni distinte", async () => {
    const ticketId = await seedTicket();
    const job = await seedAwaitingJob(ticketId);

    expect(
      (
        await resolvePlan(db, {
          ticketId,
          actor: maintainer,
          mode: "fix",
          instructions: "Prima passata: aggiungi i test.",
        })
      ).ok,
    ).toBe(true);
    // Il worker ripianifica e riparcheggia il MEDESIMO job sul gate.
    await db
      .update(aiJobs)
      .set({ status: "awaiting_plan_approval", planText: "## Piano 2" })
      .where(eq(aiJobs.id, job.id));
    expect((await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" })).ok).toBe(true);

    const rows = await readDecisions(ticketId);
    expect(rows.map((row) => row.sourceKey)).toEqual([
      `plan_review:${job.id}:1`,
      `plan_review:${job.id}:2`,
    ]);
  });

  it("una risoluzione persa (gate già chiuso) non lascia decisioni", async () => {
    const ticketId = await seedTicket();
    await seedAwaitingJob(ticketId);
    expect((await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" })).ok).toBe(true);

    const second = await resolvePlan(db, { ticketId, actor: maintainer, mode: "execute" });
    expect(second).toEqual({ ok: false, error: "plan_not_pending" });
    expect(await readDecisions(ticketId)).toHaveLength(1);
  });
});
