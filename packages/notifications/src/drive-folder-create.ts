import { changeLog, driveFolderCreations, driveFolderLinks, milestones, projects, users, type Db } from "@stubwise/db";
import { createDriveFolder, findFoldersByAppProperty, GoogleApiError, getFolderForCreation, listSubfolders, type FetchImpl } from "@stubwise/google";
import { CHANGE_DATA_SCHEMAS, driveFolderUrl, scrubChangeLogData } from "@stubwise/shared";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { serviceAccountAccessToken } from "./google-service-account.js";

/**
 * Sviluppo prodotti, fetta 5: la cartella Google di un traguardo, creata dal
 * service account dell'istanza dentro la madre del progetto. Un posto solo per
 * server (bottone, API) e worker (il passo d'automazione).
 */
export interface DriveCreateDeps {
  db: Db;
  encryptionKey: Buffer;
  /** Il `fetch` verso Google (i test lo sostituiscono). */
  fetchImpl?: FetchImpl;
}

/**
 * Perché una creazione o una madre non vanno (D9), in un codice che i client
 * traducono; mai la risposta grezza di Google.
 */
export type DriveParentError =
  | "service_account_missing"
  | "token_failed"
  | "parent_missing"
  | "parent_not_folder"
  | "parent_not_shared_drive"
  | "parent_unreachable"
  | "parent_not_set";

export const googleOptions = (deps: Pick<DriveCreateDeps, "fetchImpl">) => (deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});

/**
 * La madre vista dal service account (D2/D9): esiste, non è nel cestino, è una
 * cartella, sta in un Drive condiviso e il service account ci può aggiungere
 * figli. Un 404 o un 403 di Google sono «non raggiungibile» per il service
 * account (non è membro, o la cartella non c'è più).
 */
export async function checkParentFolder(
  accessToken: string,
  folderId: string,
  deps: Pick<DriveCreateDeps, "fetchImpl">,
): Promise<{ ok: true; name: string } | { ok: false; error: DriveParentError }> {
  try {
    const f = await getFolderForCreation({ accessToken, folderId }, googleOptions(deps));
    if (f.trashed) return { ok: false, error: "parent_missing" };
    if (!f.isFolder) return { ok: false, error: "parent_not_folder" };
    if (!f.driveId) return { ok: false, error: "parent_not_shared_drive" };
    if (!f.canAddChildren) return { ok: false, error: "parent_unreachable" };
    return { ok: true, name: f.name };
  } catch (error) {
    if (error instanceof GoogleApiError && (error.status === 404 || error.code === "file_not_found")) return { ok: false, error: "parent_missing" };
    if (error instanceof GoogleApiError && error.status >= 400 && error.status < 500) return { ok: false, error: "parent_unreachable" };
    throw error;
  }
}

/** Il token del service account, o l'errore di D9. */
export async function serviceAccountTokenFor(deps: DriveCreateDeps): Promise<{ ok: true; accessToken: string } | { ok: false; error: DriveParentError }> {
  const t = await serviceAccountAccessToken(deps.db, deps.encryptionKey, googleOptions(deps));
  return t.ok ? { ok: true, accessToken: t.accessToken } : { ok: false, error: t.error };
}

// --- La creazione (task 6) ---------------------------------------------------

/** Da dove viene la richiesta (D12). */
export type DriveCreationVia = "button" | "automation" | "api";

export type DriveCreateError =
  | DriveParentError
  | "milestone_not_found"
  | "milestone_has_folder"
  | "creation_in_progress"
  | "google_failed";

/** La cartella del traguardo, creata o già lì. */
export interface MilestoneFolder {
  linkId: string;
  googleFolderId: string;
  name: string;
  url: string;
  /** Creata dal service account (S6), o collegata a mano da una persona. */
  viaServiceAccount: boolean;
}

/**
 * Chi scrive la voce del registro (D12): il server con `recordChange`, il
 * worker col suo scrittore. Gira DENTRO la transazione che collega la cartella.
 */
export type RecordFolderCreated = (
  tx: Db,
  entry: { projectId: string; folder: MilestoneFolder; milestone: { id: string; name: string }; via: DriveCreationVia },
) => Promise<void>;

/**
 * Le chiavi nelle `appProperties` della cartella (D11): il TRAGUARDO (con cui
 * la si ritrova, qualunque richiesta l'abbia creata: un'automazione fallita
 * dopo Google e poi il bottone non ne fanno due) e la riga di creazione.
 */
export const MILESTONE_PROPERTY = "stubwiseMilestone";
export const CREATION_PROPERTY = "stubwiseCreation";

/**
 * Il LEASE di una creazione (review della #228): il battito (`heartbeat_at`)
 * si aggiorna dopo ogni chiamata a Google; una `pending` col battito più
 * vecchio di così è abbandonata (un processo morto) e si riprende. Una viva,
 * anche lenta, batte e non si riprende.
 */
export const DRIVE_CREATION_STALE_MS = 2 * 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Crea la cartella di un traguardo dentro la madre del progetto, con le
 * sottocartelle del modello, e la collega al traguardo (D3, D10, D11).
 *
 * IDEMPOTENTE:
 * - la riga `pending` si scrive PRIMA di Google, una sola per traguardo; ogni
 *   uscita non riuscita la porta a `failed` (anche un errore inatteso), e una
 *   `pending` col battito più vecchio di {@link DRIVE_CREATION_STALE_MS} (un
 *   processo morto) si considera abbandonata e si riprende (review della
 *   #228); la chiusura a `done` è guardata sulla STESSA riga ancora
 *   `pending`: una creazione ripresa da un'altra non scrive, e ridà l'esito
 *   della vincente;
 * - la cartella porta nelle `appProperties` il TRAGUARDO: un tentativo rifatto,
 *   da qualunque porta e con qualunque chiave, la ritrova e completa le
 *   sottocartelle che mancano;
 * - una chiave già `done` restituisce il suo esito senza chiamare Google (7).
 *
 * Una cartella ritrovata per `appProperties` che è collegata al progetto ma
 * slegata si RI-LEGA al traguardo; una legata a un ALTRO traguardo non gli si
 * toglie: se ne crea una nuova (decisione dell'orchestratrice, review 2).
 * Un traguardo eliminato a metà dà `milestone_not_found`, e la cartella già
 * creata resta su Google: Stubwise non cancella mai su Google.
 *
 * Un traguardo che ha già una cartella non ne crea un'altra: `existing` la
 * restituisce (S5).
 */
export async function createMilestoneFolder(
  deps: DriveCreateDeps,
  input: {
    projectId: string;
    milestoneId: string;
    requestedBy: string | null;
    via: DriveCreationVia;
    idempotencyKey: string;
    record: RecordFolderCreated;
  },
): Promise<{ ok: true; folder: MilestoneFolder; existing: boolean } | { ok: false; error: DriveCreateError }> {
  const { db } = deps;
  // Un id che non è un uuid (vuoto, o un testo di Claude) non è un traguardo (review 3).
  if (!UUID_RE.test(input.milestoneId)) return { ok: false, error: "milestone_not_found" };
  const [m] = await db
    .select({ id: milestones.id, name: milestones.name })
    .from(milestones)
    .where(and(eq(milestones.id, input.milestoneId), eq(milestones.projectId, input.projectId)));
  if (!m) return { ok: false, error: "milestone_not_found" };
  const linked = await folderOfMilestone(db, m.id);
  if (linked) return { ok: true, folder: linked, existing: true };

  // La stessa chiave già fatta: il suo esito, senza Google (review 7). Ma solo se
  // il suo link c'è ancora ed è di QUESTO traguardo; se no la chiave non vale
  // più e si rifà il percorso normale (review della #228, 4).
  const [same] = await db.select().from(driveFolderCreations).where(eq(driveFolderCreations.idempotencyKey, input.idempotencyKey));
  if (same?.status === "done") {
    const [link] = same.folderLinkId ? await db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, same.folderLinkId)) : [];
    if (link && link.milestoneId === m.id) return { ok: true, folder: viewOf(link), existing: false };
    await db
      .update(driveFolderCreations)
      .set({ status: "failed", error: "link_gone", finishedAt: new Date() })
      .where(and(eq(driveFolderCreations.id, same.id), eq(driveFolderCreations.status, "done")));
  }

  const [p] = await db
    .select({ parent: projects.driveParentFolderId, subfolders: projects.driveSubfolderTemplate })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!p?.parent) return { ok: false, error: "parent_not_set" };

  // Una `pending` abbandonata (il battito fermo da più della soglia) non blocca più il traguardo.
  await db
    .update(driveFolderCreations)
    .set({ status: "failed", error: "stale", finishedAt: new Date() })
    .where(
      and(
        eq(driveFolderCreations.milestoneId, m.id),
        eq(driveFolderCreations.status, "pending"),
        lt(driveFolderCreations.heartbeatAt, new Date(Date.now() - DRIVE_CREATION_STALE_MS)),
      ),
    );
  let creationId: string;
  try {
    const [row] = await db
      .insert(driveFolderCreations)
      .values({ projectId: input.projectId, milestoneId: m.id, requestedBy: input.requestedBy, via: input.via, idempotencyKey: input.idempotencyKey })
      .onConflictDoUpdate({
        target: driveFolderCreations.idempotencyKey,
        set: { status: "pending", error: null, finishedAt: null, createdAt: new Date(), heartbeatAt: new Date() },
        // La stessa chiave riprende solo una creazione FALLITA (una pending viva non si tocca:
        // quella stantia è già stata chiusa `failed` qui sopra; review della #228, 3).
        setWhere: sql`${driveFolderCreations.status} = 'failed'`,
      })
      .returning({ id: driveFolderCreations.id });
    if (!row) return { ok: false, error: "creation_in_progress" };
    creationId = row.id;
  } catch (error) {
    const e = pgError(error);
    if (e?.code === "23505") return { ok: false, error: "creation_in_progress" };
    if (e?.code === "23503") return { ok: false, error: "milestone_not_found" };
    throw error;
  }

  let outcome: DriveCreateError | "done" = "google_failed";
  try {
    const result = await createAndLink(deps, input, m, { parent: p.parent, subfolders: p.subfolders }, creationId);
    outcome = result.ok ? "done" : result.error;
    return result;
  } catch (error) {
    if (error instanceof GoogleApiError) {
      outcome = "google_failed";
      return { ok: false, error: "google_failed" };
    }
    throw error;
  } finally {
    // Ogni uscita non riuscita, anche un errore inatteso, chiude la riga (review 1).
    if (outcome !== "done") {
      await db
        .update(driveFolderCreations)
        .set({ status: "failed", error: outcome, finishedAt: new Date() })
        .where(and(eq(driveFolderCreations.id, creationId), eq(driveFolderCreations.status, "pending")));
    }
  }
}

async function createAndLink(
  deps: DriveCreateDeps,
  input: { projectId: string; requestedBy: string | null; via: DriveCreationVia; record: RecordFolderCreated },
  m: { id: string; name: string },
  p: { parent: string; subfolders: string[] },
  creationId: string,
): Promise<{ ok: true; folder: MilestoneFolder; existing: boolean } | { ok: false; error: DriveCreateError }> {
  const { db } = deps;
  // Il battito del lease, dopo ogni chiamata a Google (review della #228, 2).
  const beat = () => db.update(driveFolderCreations).set({ heartbeatAt: new Date() }).where(and(eq(driveFolderCreations.id, creationId), eq(driveFolderCreations.status, "pending")));
  const token = await serviceAccountTokenFor(deps);
  if (!token.ok) return { ok: false, error: token.error };
  const parent = await checkParentFolder(token.accessToken, p.parent, deps);
  if (!parent.ok) return { ok: false, error: parent.error };
  await beat();

  const at = token.accessToken;
  const opts = googleOptions(deps);
  // Le cartelle già fatte per questo traguardo: una legata a un ALTRO traguardo non si prende (review 2).
  const found = await findFoldersByAppProperty({ accessToken: at, parentId: p.parent, key: MILESTONE_PROPERTY, value: m.id }, opts);
  const links = found.length
    ? await db
        .select({ googleFolderId: driveFolderLinks.googleFolderId, milestoneId: driveFolderLinks.milestoneId })
        .from(driveFolderLinks)
        .where(and(eq(driveFolderLinks.projectId, input.projectId), inArray(driveFolderLinks.googleFolderId, found.map((f) => f.id))))
    : [];
  const takenElsewhere = new Set(links.filter((l) => l.milestoneId !== null && l.milestoneId !== m.id).map((l) => l.googleFolderId));
  const usable = found.find((f) => !takenElsewhere.has(f.id));
  const googleFolderId =
    usable?.id ??
    (await createDriveFolder({ accessToken: at, name: m.name, parentId: p.parent, appProperties: { [MILESTONE_PROPERTY]: m.id, [CREATION_PROPERTY]: creationId } }, opts)).id;
  await db.update(driveFolderCreations).set({ googleFolderId, heartbeatAt: new Date() }).where(eq(driveFolderCreations.id, creationId));
  // Le sottocartelle che mancano: rilette PRIMA di ognuna (un'altra creazione può averne fatte nel frattempo).
  // Si registrano tutte, create o ritrovate: un altro progetto non le collega a mano (review della #228).
  const subfolderIds: string[] = [];
  for (const name of p.subfolders) {
    const found = (await listSubfolders({ accessToken: at, parentId: googleFolderId, max: SUBFOLDERS_LIST_MAX }, opts)).find((x) => x.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    subfolderIds.push(found?.id ?? (await createDriveFolder({ accessToken: at, name, parentId: googleFolderId }, opts)).id);
    await beat();
  }

  try {
    const { folder, existing } = await db.transaction(async (tx) => {
      const [existingLink] = await tx
        .select()
        .from(driveFolderLinks)
        .where(and(eq(driveFolderLinks.projectId, input.projectId), eq(driveFolderLinks.googleFolderId, googleFolderId)))
        .for("update");
      let linkId: string;
      let name = m.name;
      let viaServiceAccount = true;
      if (existingLink?.milestoneId === m.id) {
        // Un'altra richiesta l'ha appena legata a questo traguardo: c'era già.
        await closeDone(tx, creationId, existingLink.id, subfolderIds);
        return {
          folder: { linkId: existingLink.id, googleFolderId, name: existingLink.name, url: driveFolderUrl(googleFolderId), viaServiceAccount: existingLink.viaServiceAccount },
          existing: true,
        };
      }
      if (existingLink) {
        // Già collegata al progetto (creata e poi slegata): si ri-lega al traguardo.
        if (existingLink.milestoneId !== null) throw new FolderTakenRace();
        await tx.update(driveFolderLinks).set({ milestoneId: m.id, syncRequestedAt: new Date() }).where(eq(driveFolderLinks.id, existingLink.id));
        linkId = existingLink.id;
        name = existingLink.name;
        viaServiceAccount = existingLink.viaServiceAccount;
      } else {
        const [link] = await tx
          .insert(driveFolderLinks)
          .values({ projectId: input.projectId, googleFolderId, name: m.name, milestoneId: m.id, viaServiceAccount: true, linkedBy: input.requestedBy, syncRequestedAt: new Date() })
          .returning({ id: driveFolderLinks.id });
        linkId = link!.id;
      }
      await closeDone(tx, creationId, linkId, subfolderIds);
      const out: MilestoneFolder = { linkId, googleFolderId, name, url: driveFolderUrl(googleFolderId), viaServiceAccount };
      await input.record(tx as unknown as Db, { projectId: input.projectId, folder: out, milestone: m, via: input.via });
      return { folder: out, existing: false };
    });
    return { ok: true, folder, existing };
  } catch (error) {
    const e = pgError(error);
    // Nel frattempo qualcuno ha legato un'altra cartella al traguardo (il vincolo per NOME):
    // quella su Google resta (Stubwise non cancella mai su Google).
    if (error instanceof FolderTakenRace) return { ok: false, error: "milestone_has_folder" };
    // Nel frattempo un'altra creazione (la vincente) ha legato la SUA cartella al traguardo: l'esito
    // è quello, `existing` (review della #228). La cartella di questa resta orfana su Google.
    if (e?.code === "23505" && e.constraint === "drive_folder_links_milestone_idx") {
      const winner = await folderOfMilestone(db, m.id);
      return winner ? { ok: true, folder: winner, existing: true } : { ok: false, error: "milestone_has_folder" };
    }
    // La riga è stata chiusa come abbandonata mentre lavoravamo: l'esito è quello della vincente.
    if (error instanceof CreationLost) {
      const winner = await folderOfMilestone(db, m.id);
      return winner ? { ok: true, folder: winner, existing: true } : { ok: false, error: "creation_in_progress" };
    }
    // Il traguardo eliminato a metà: la cartella resta su Google.
    if (e?.code === "23503") return { ok: false, error: "milestone_not_found" };
    throw error;
  }
}

/** Quante sottocartelle si leggono per completare il modello (che ne ha al più 20). */
const SUBFOLDERS_LIST_MAX = 100;

class FolderTakenRace extends Error {}
class CreationLost extends Error {}

/** La chiusura a `done`, guardata sulla STESSA riga ancora `pending` (review della #228, 2). */
async function closeDone(tx: Db, creationId: string, linkId: string, subfolderIds: string[]): Promise<void> {
  const [row] = await tx
    .update(driveFolderCreations)
    .set({ status: "done", folderLinkId: linkId, finishedAt: new Date(), googleSubfolderIds: subfolderIds })
    .where(and(eq(driveFolderCreations.id, creationId), eq(driveFolderCreations.status, "pending")))
    .returning({ id: driveFolderCreations.id });
  if (!row) throw new CreationLost();
}

const viewOf = (l: typeof driveFolderLinks.$inferSelect): MilestoneFolder => ({
  linkId: l.id,
  googleFolderId: l.googleFolderId,
  name: l.name,
  url: driveFolderUrl(l.googleFolderId),
  viaServiceAccount: l.viaServiceAccount,
});

/** La cartella legata al traguardo, se c'è. */
export async function folderOfMilestone(db: Db, milestoneId: string): Promise<MilestoneFolder | null> {
  const [l] = await db.select().from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, milestoneId));
  return l ? { linkId: l.id, googleFolderId: l.googleFolderId, name: l.name, url: driveFolderUrl(l.googleFolderId), viaServiceAccount: l.viaServiceAccount } : null;
}


/** Il codice e il vincolo di un errore di Postgres (anche dentro la `cause` di Drizzle). */
function pgError(error: unknown): { code?: string; constraint?: string } | null {
  const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } } | null;
  if (!e) return null;
  if (e.code) return { code: e.code, ...(e.constraint_name ? { constraint: e.constraint_name } : {}) };
  if (e.cause?.code) return { code: e.cause.code, ...(e.cause.constraint_name ? { constraint: e.cause.constraint_name } : {}) };
  return null;
}

/**
 * Il registro della creazione fatta da un'AUTOMAZIONE (D12), scritto dal
 * worker. Il registro ha uno scrittore solo, `recordChange` del server; questa
 * è l'unica eccezione, ristretta a `drive.folder_created` col suo schema e con
 * chi possiede l'automazione come autore (`via: automation`). Gira dentro la
 * transazione che collega la cartella.
 */
export const recordFolderCreatedByAutomation =
  (ownerId: string): RecordFolderCreated =>
  async (tx, e) => {
    const [owner] = await tx.select({ email: users.email, isApiKey: users.isApiKey, isAgent: users.isAgent }).from(users).where(eq(users.id, ownerId));
    // La stessa maschera e lo stesso schema di `recordChange` (review della #228, 8).
    const data = CHANGE_DATA_SCHEMAS["drive.folder_created"]!.parse(
      scrubChangeLogData({ object: { type: "drive_folder", id: e.folder.linkId, label: e.folder.name }, params: { via: e.via, milestone: e.milestone.name } }),
    );
    await tx.insert(changeLog).values({
      at: sql`clock_timestamp()`,
      actorUserId: owner ? ownerId : null,
      actorEmail: owner?.email ?? "system",
      // Come `recordChange`: una chiave API (un utente di servizio) è `api_key`, si ricava dall'utente.
      actorKind: !owner ? "system" : owner.isAgent ? "agent" : owner.isApiKey ? "api_key" : "user",
      type: "drive.folder_created",
      projectId: e.projectId,
      subjectKind: data.object.type,
      subjectId: data.object.id,
      data,
    });
  };
