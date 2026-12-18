import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import type { BacklogItemStatus, GitProviderKind } from "@stubwise/shared";
import type postgres from "postgres";
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { roleLiteral, type TicketRole } from "./ticket-status.js";
import { createDb, runMigrations, type Db } from "./client.js";
import {
  backlogItems,
  commitSummaries,
  decisionRequests,
  departmentMembers,
  departments,
  emailMessages,
  gitAccounts,
  googleAccounts,
  googleWorkspaces,
  graphJobs,
  projectEnvironments,
  projectStatuses,
  projects,
  repositories,
  ticketRepositories,
  tickets,
  users,
  apiKeyWebhooks,
  apiKeys,
  roles,
} from "./schema.js";

export interface TestDb {
  db: Db;
  /** Da chiudere in afterAll (`await client.end()`), altrimenti vitest resta appeso. */
  client: postgres.Sql;
  /** Container Postgres effimero, da fermare in afterAll (`await container.stop()`). */
  container: StartedPostgreSqlContainer;
  /** Teardown unificato per afterAll: chiude il client e poi ferma il container. */
  stop(): Promise<void>;
}

/**
 * Avvia un Postgres effimero via testcontainers, ci applica le migrazioni
 * e restituisce il client Drizzle pronto all'uso. Pensato per essere
 * chiamato una volta per file di test (in `beforeAll`): l'avvio del
 * container costa secondi, condividerlo tra i test del file lo ammortizza.
 */
export async function startTestDb(): Promise<TestDb> {
  // `--locale=C` forza una collation deterministica byte-per-byte all'initdb:
  // l'immagine pgvector (Debian) di default userebbe una collation locale-aware
  // che ordina le stringhe diversamente dalla precedente immagine alpine (musl/C),
  // rompendo i test che fanno ORDER BY su colonne testo (es. env-files per `path`).
  // Fissare C mantiene l'ordinamento storico e stabile tra ambienti.
  const container = await new PostgreSqlContainer("pgvector/pgvector:pg17")
    .withEnvironment({ POSTGRES_INITDB_ARGS: "--locale=C" })
    .start();
  const { db, client } = createDb(container.getConnectionUri());
  await runMigrations(db);
  return {
    db,
    client,
    container,
    async stop() {
      await client.end();
      await container.stop();
    },
  };
}

let accountSeq = 0;

/**
 * Crea un account git e ne restituisce l'id, comodo nei test che inseriscono
 * progetti direttamente (i progetti richiedono un git_account_id non nullo).
 * Le credenziali sono già cifrate dal chiamante (o un blob placeholder se non
 * rilevanti al test); il nome è univoco per chiamata.
 */
export async function seedGitAccount(
  db: Db,
  opts: { provider?: GitProviderKind; encryptedCredentials?: string } = {},
): Promise<string> {
  accountSeq++;
  const [row] = await db
    .insert(gitAccounts)
    .values({
      name: `Account di test ${accountSeq}`,
      provider: opts.provider ?? "github",
      encryptedCredentials: opts.encryptedCredentials ?? "blob-cifrato-placeholder",
    })
    .returning();
  if (!row) throw new Error("insert dell'account di test non ha restituito la riga");
  return row.id;
}

/**
 * Crea un progetto (gruppo) + un repository che vi appartiene, e restituisce i
 * due id. Comodo nei test che inseriscono direttamente entità repository-level
 * (docs, env files) o product-level (ticket/milestone/error groups): le prime
 * vogliono un `repositoryId`, le seconde un `projectId`. Lo slug è univoco per
 * chiamata. Il git account è seedato internamente (il repository lo richiede).
 * Dalla Fase 3 `ingestionKey` e la numerazione ticket vivono sul PROGETTO.
 */
export async function seedRepository(
  db: Db,
  opts: { provider?: GitProviderKind } = {},
): Promise<{ projectId: string; repositoryId: string }> {
  const gitAccountId = await seedGitAccount(db, { provider: opts.provider });
  const slug = `repo-${randomUUID()}`;
  // SQL a mano con le sole colonne di base (sviluppo prodotti, fetta 5): Drizzle mette nell'INSERT
  // TUTTE le colonne dello schema di oggi (`default` per quelle senza valore), e i test che applicano
  // solo le migrazioni fino a un punto (migration-0108, -0251…) non le hanno ancora.
  const [project] = await db.execute<{ id: string }>(
    sql`insert into "projects" ("name", "slug", "ingestion_key") values (${"Progetto di test"}, ${`progetto-${randomUUID()}`}, ${randomUUID()}) returning "id"`,
  );
  if (!project) throw new Error("insert del progetto di test non ha restituito la riga");
  const [repository] = await db
    .insert(repositories)
    .values({
      projectId: project.id,
      name: "Repository di test",
      slug,
      provider: opts.provider ?? "github",
      gitAccountId,
      repoUrl: "https://example.com/repo.git",
      defaultBranch: "main",
    })
    .returning();
  if (!repository) throw new Error("insert del repository di test non ha restituito la riga");
  return { projectId: project.id, repositoryId: repository.id };
}

/**
 * Crea un repository aggiuntivo dentro un progetto esistente e ne restituisce
 * l'id. Comodo per i test multi-repo (Fase 3): un ticket di progetto può toccare
 * più repo. Il git account è seedato internamente; lo slug è univoco per chiamata.
 */
export async function seedRepositoryInProject(
  db: Db,
  projectId: string,
  opts: { provider?: GitProviderKind } = {},
): Promise<string> {
  const gitAccountId = await seedGitAccount(db, { provider: opts.provider });
  const [repository] = await db
    .insert(repositories)
    .values({
      projectId,
      name: "Repository di test",
      slug: `repo-${randomUUID()}`,
      provider: opts.provider ?? "github",
      gitAccountId,
      repoUrl: "https://example.com/repo.git",
      defaultBranch: "main",
    })
    .returning();
  if (!repository) throw new Error("insert del repository di test non ha restituito la riga");
  return repository.id;
}

let environmentSeq = 0;

/**
 * Crea un ambiente per un progetto esistente e ne restituisce l'id (fase 8):
 * comodo nei test di `project_env_files`, che dalla migrazione 0074 richiedono
 * un `environmentId`. Nome univoco per chiamata (l'unique è per progetto), e
 * `kind: "test"` di default — è l'unico tipo che la pipeline di fix può mai
 * materializzare in un worktree (`loadProjectEnvFiles`).
 */
export async function seedEnvironment(
  db: Db,
  projectId: string,
  opts: { name?: string; kind?: "test" | "staging" | "production" } = {},
): Promise<string> {
  environmentSeq++;
  const [row] = await db
    .insert(projectEnvironments)
    .values({
      projectId,
      name: opts.name ?? `ambiente-di-test-${environmentSeq}`,
      kind: opts.kind ?? "test",
    })
    .returning();
  if (!row) throw new Error("insert dell'ambiente di test non ha restituito la riga");
  return row.id;
}

/**
 * Crea un progetto + repository + un ticket che vi appartiene, e restituisce gli
 * id. Il ticket è product-level (`projectId` = gruppo): dalla Fase 3 NON ha più
 * un `repositoryId` bersaglio (il legame ticket↔repo vive in
 * `ticket_repositories`, popolato dopo l'esecuzione). `number` default 1. Il
 * `repositoryId` restituito è quello del repo seedato col progetto, comodo per
 * i test che vogliono agganciare una riga `ticket_repositories`.
 */
export async function seedTicket(
  db: Db,
  opts: { number?: number; projectId?: string; repositoryId?: string } = {},
): Promise<{ projectId: string; repositoryId: string; ticketId: string }> {
  let { projectId, repositoryId } = opts;
  if (!projectId || !repositoryId) {
    const seeded = await seedRepository(db);
    projectId = projectId ?? seeded.projectId;
    repositoryId = repositoryId ?? seeded.repositoryId;
  }
  const [ticket] = await db
    .insert(tickets)
    .values({
      projectId,
      number: opts.number ?? 1,
      title: "Ticket di test",
      type: "bug",
      priority: "medium",
      source: "manual",
    })
    .returning();
  if (!ticket) throw new Error("insert del ticket di test non ha restituito la riga");
  return { projectId, repositoryId, ticketId: ticket.id };
}

/**
 * SOLO TEST: i valori di un INSERT di ticket con un ruolo (blocco T, R0), al
 * posto del vecchio `status: ruolo`. Stessa regola di 0108 che il trigger
 * applicava all'enum scritto: `stubwise_status_for_legacy(progetto, ruolo, NULL)`.
 * `.values({ projectId, ...roleInsert(projectId, "done"), ... })`.
 */
export function roleInsert(projectId: string | SQL, role: TicketRole): { statusId: SQL<string>; triagedAt?: SQL<Date> } {
  const statusId = sql<string>`stubwise_status_for_legacy(${projectId}::uuid, ${roleLiteral(role)}, NULL)`;
  return role === "triaged" ? { statusId, triagedAt: sql<Date>`now()` } : { statusId };
}

/**
 * Un messaggio di posta nella casella di `userId` (Workspace + casella + riga
 * `email_messages`), per i test che hanno bisogno di una riga vera — una
 * sessione di posta ha una FK verso il messaggio (0086). Senza `userId` crea
 * anche l'utente (member). `subject` default null.
 */
export async function seedEmailMessage(
  db: Db,
  opts: { userId?: string; subject?: string | null } = {},
): Promise<{ userId: string; accountId: string; messageId: string }> {
  let userId = opts.userId;
  if (!userId) {
    const [user] = await db
      .insert(users)
      .values({ email: `u-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" })
      .returning();
    userId = user!.id;
  }
  const [workspace] = await db
    .insert(googleWorkspaces)
    .values({ name: "Acme", domains: ["acme.test"], clientId: "c", clientSecretEncrypted: "x" })
    .returning();
  const [account] = await db
    .insert(googleAccounts)
    .values({
      userId,
      workspaceId: workspace!.id,
      email: `casella-${randomUUID()}@acme.test`,
      googleSub: randomUUID(),
      refreshTokenEncrypted: "x",
    })
    .returning();
  const [message] = await db
    .insert(emailMessages)
    .values({
      accountId: account!.id,
      gmailMessageId: randomUUID(),
      threadId: randomUUID(),
      fromAddress: "cliente@acme.test",
      subject: opts.subject ?? null,
      receivedAt: new Date(),
    })
    .returning();
  return { userId, accountId: account!.id, messageId: message!.id };
}

/**
 * Aggancia un repository a un ticket via `ticket_repositories` (Fase 3, fix
 * multi-repo) e ne restituisce l'id. Rappresenta la PR aperta dal fix su quel
 * repo: `branch` default `stubwise/ticket-N`, `prState` default "open",
 * `prUrl` default null (nessuna PR ancora aperta).
 */
export async function seedTicketRepository(
  db: Db,
  opts: {
    ticketId: string;
    repositoryId: string;
    branch?: string;
    prUrl?: string | null;
    prState?: "open" | "merged" | "closed_unmerged";
    /** Numero della PR (migrazione 0081). Default null, come `prUrl`. */
    prNumber?: number | null;
    /** Adozione (0085): default null, la riga di un fix. */
    adoptedAt?: Date | null;
    adoptedByUserId?: string | null;
    adoptionReleasedAt?: Date | null;
  },
): Promise<string> {
  const [row] = await db
    .insert(ticketRepositories)
    .values({
      ticketId: opts.ticketId,
      repositoryId: opts.repositoryId,
      branch: opts.branch ?? "stubwise/ticket-1",
      prUrl: opts.prUrl ?? null,
      prNumber: opts.prNumber ?? null,
      prState: opts.prState ?? "open",
      adoptedAt: opts.adoptedAt ?? null,
      adoptedByUserId: opts.adoptedByUserId ?? null,
      adoptionReleasedAt: opts.adoptionReleasedAt ?? null,
    })
    .returning();
  if (!row) throw new Error("insert di ticket_repositories di test non ha restituito la riga");
  return row.id;
}

/**
 * Esegue una query che DEVE fallire e ne verifica il codice SQLSTATE, così il
 * test non passa per un errore diverso da quello atteso.
 *
 * Codici ricorrenti: `23514` violazione di CHECK, `23505` violazione di
 * unique/PK, `23503` violazione di foreign key, `22P02` valore fuori enum.
 *
 * drizzle incarta l'errore del driver in un `DrizzleQueryError`: il
 * `PostgresError` col codice arriva come `cause`, e leggerlo dal solo `err`
 * darebbe `undefined` — motivo per cui questa funzione esiste invece di un
 * `expect().rejects`.
 */
export async function expectSqlState(query: PromiseLike<unknown>, sqlState: string): Promise<void> {
  try {
    await query;
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause ?? err;
    if ((cause as { code?: string }).code !== sqlState) {
      throw new Error(
        `attesa una query fallita con SQLSTATE ${sqlState}, ricevuto ${String(
          (cause as { code?: string }).code,
        )}: ${String(err)}`,
      );
    }
    return;
  }
  throw new Error(`la query doveva fallire con SQLSTATE ${sqlState}, invece è riuscita`);
}

/**
 * Una voce di backlog. Senza `projectId` crea progetto e repository
 * (`seedRepository`). `status` default `new`.
 */
export async function seedBacklogItem(
  db: Db,
  opts: { projectId?: string; title?: string; status?: BacklogItemStatus } = {},
): Promise<{ projectId: string; repositoryId: string | null; itemId: string }> {
  let projectId = opts.projectId;
  let repositoryId: string | null = null;
  if (!projectId) ({ projectId, repositoryId } = await seedRepository(db));
  const [item] = await db
    .insert(backlogItems)
    .values({ projectId, title: opts.title ?? "Voce di test", source: "manual", status: opts.status ?? "new" })
    .returning({ id: backlogItems.id });
  return { projectId, repositoryId, itemId: item!.id };
}

/** Un riassunto di commit; restituisce lo sha (casuale se non dato). */
export async function seedCommitSummary(
  db: Db,
  opts: {
    repositoryId: string;
    sha?: string;
    committedAt?: Date;
    files?: string[];
    areas?: string[];
    noise?: boolean;
    onDefaultBranch?: boolean;
    documentedAt?: Date | null;
    subject?: string;
    summary?: string;
  },
): Promise<string> {
  const sha = opts.sha ?? randomUUID().replace(/-/g, "") + "00000000";
  await db.insert(commitSummaries).values({
    repositoryId: opts.repositoryId,
    sha,
    committedAt: opts.committedAt ?? new Date(),
    authorName: "Autore di test",
    authorEmail: "autore@example.com",
    subject: opts.subject ?? "commit di test",
    summary: opts.summary ?? "riassunto di test",
    files: opts.files ?? [],
    areas: opts.areas ?? [],
    noise: opts.noise ?? false,
    onDefaultBranch: opts.onDefaultBranch ?? false,
    documentedAt: opts.documentedAt ?? null,
  });
  return sha;
}

let departmentSeq = 0;

/**
 * Un reparto (0107). Nome univoco per chiamata se non dato; colore `--dept-2`.
 * `isDefault: true` fallisce se il ripiego esiste già (la migrazione lo crea):
 * per il ripiego si legge quello esistente.
 */
export async function seedDepartment(
  db: Db,
  opts: { name?: string; isDefault?: boolean; colorToken?: string } = {},
): Promise<{ id: string }> {
  departmentSeq += 1;
  const [row] = await db
    .insert(departments)
    .values({
      name: opts.name ?? `Reparto ${departmentSeq}`,
      colorToken: opts.colorToken ?? "--dept-2",
      isDefault: opts.isDefault ?? false,
    })
    .returning({ id: departments.id });
  return { id: row!.id };
}

/** Mette una persona in un reparto; `position` default 0 (il suo primo reparto). */
export async function addDepartmentMember(
  db: Db,
  departmentId: string,
  userId: string,
  position = 0,
): Promise<void> {
  await db.insert(departmentMembers).values({ departmentId, userId, position });
}

/** Il primo stato (per posizione) di una famiglia in un progetto (0108). */
export async function firstStatusOf(
  db: Db,
  projectId: string,
  family: "todo" | "active" | "closed",
): Promise<string> {
  const [row] = await db
    .select({ id: projectStatuses.id })
    .from(projectStatuses)
    .where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, family)))
    .orderBy(asc(projectStatuses.position))
    .limit(1);
  if (!row) throw new Error(`nessuno stato ${family} nel progetto ${projectId}`);
  return row.id;
}

/** Una richiesta di decisione aperta su una task (0109). */
export async function seedDecisionRequest(
  db: Db,
  opts: { ticketId: string; askedOfUserId: string; askedByUserId?: string | null; options?: string[]; question?: string },
): Promise<{ id: string }> {
  const [row] = await db
    .insert(decisionRequests)
    .values({
      ticketId: opts.ticketId,
      askedOfUserId: opts.askedOfUserId,
      askedByUserId: opts.askedByUserId ?? null,
      question: opts.question ?? "Quale delle due?",
      options: opts.options ?? [],
    })
    .returning({ id: decisionRequests.id });
  return { id: row!.id };
}

/**
 * Area 9, F6: la pulizia di TUTTI i progetti nei test. Eliminare un progetto
 * STACCA i suoi repository (0193, `ON DELETE SET NULL`) e i job del grafo non
 * hanno più la FK sul repository (0194): una `delete(projects)` da sola li
 * lascia lì, e si accumulano fra un test e l'altro (doc_generations,
 * commit, job…). Gli account git restano: chi li vuole via li toglie dopo.
 */
export async function deleteAllProjects(db: Db): Promise<void> {
  await db.delete(graphJobs);
  await db.delete(repositories);
  await db.delete(projects);
}

/**
 * SOLO TEST (0260): una chiave API con un webhook acceso sugli `events` dati,
 * scritta direttamente (utente di servizio, riga della chiave, webhook). Il
 * segreto è un segnaposto: questi test guardano i trigger, non la firma.
 */
export async function seedKeyWebhook(
  db: Db,
  opts: { events: string[]; enabled?: boolean; allProjects?: boolean; /** Il ruolo di progetto della chiave; il Viewer se assente. */ projectRolePreset?: string },
): Promise<{ keyId: string; webhookId: string; serviceUserId: string }> {
  const roleId = async (presetKey: string) => (await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, presetKey)))[0]!.id;
  const [u] = await db
    .insert(users)
    .values({ email: `api-key-${randomUUID()}@api-key.stubwise.invalid`, passwordHash: "!api-key-no-login", role: "member", isApiKey: true, instanceRoleId: await roleId("api_key_base") })
    .returning();
  const [k] = await db
    .insert(apiKeys)
    .values({ name: "Chiave", serviceUserId: u!.id, tokenHash: randomUUID(), allProjects: opts.allProjects ?? true, projectRoleId: await roleId(opts.projectRolePreset ?? "viewer") })
    .returning();
  const [w] = await db
    .insert(apiKeyWebhooks)
    .values({ apiKeyId: k!.id, name: "Hook", url: "https://example.com/hook", events: opts.events, secretEncrypted: "x", enabled: opts.enabled ?? true })
    .returning();
  return { keyId: k!.id, webhookId: w!.id, serviceUserId: u!.id };
}
