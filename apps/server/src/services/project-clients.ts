import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { driveFolders, projectClientContacts, projectClients, type Db } from "@stubwise/db";
import { projectPermissionsOfUser } from "@stubwise/notifications";
import {
  canonicalCompanyRoles,
  COMPANY_ROLE_FOLDER_NAMES,
  normalizeClientContact,
  type ProjectCompanyRole,
  type AddProjectClientContactInput,
  type ClientContactKind,
  type CreateProjectClientInput,
  type ProjectClient,
  type UpdateProjectClientInput,
} from "@stubwise/shared";
import { folderName as driveFolderName, insertDriveFolderTx } from "../drive/folders.js";
import { lockDrive } from "../drive/service.js";
import { isUniqueViolation } from "../routes/shared.js";
import { recordChange, type ChangeInput } from "./change-log.js";

/**
 * I clienti di un progetto (fetta 2 di clienti e cartelle del Drive, 4 dic
 * 2026; invariante `docs/invariants/project-clients.md`).
 * - NON sono il committente del progetto (`projects.client_name`).
 * - Chi può: leggere l'elenco ogni membro; i CONTATTI (dati di persone esterne
 *   al team) solo chi ha `project.settings.manage`, per gli altri `contacts`
 *   è null. Scrivere: `project.settings.manage` (lo controlla la rotta; qui
 *   arrivano i permessi di chi chiama). Un cliente di un altro progetto è 404.
 * - Contatti normalizzati da `normalizeClientContact` (un dominio pubblico è
 *   `public_domain`); nel registro delle modifiche entra il TIPO di un
 *   contatto, mai il valore.
 * - Creare un cliente crea la sua cartella sotto «Clienti» nella STESSA
 *   transazione, sotto il lock del Drive del progetto: due clienti creati
 *   insieme non fanno due «Clienti».
 * - sviluppo prodotti, fetta 3 (15 dic 2026): sono le AZIENDE del progetto, con i RUOLI
 *   (cliente, fornitore, partner; almeno uno, in ordine canonico). La
 *   cartella nasce sotto la radice del PRIMO ruolo («Clienti», «Fornitori»,
 *   «Partner»); cambiare i ruoli dopo non la sposta (D3).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = { id: string; email: string; isAgent?: boolean };
type ClientRow = typeof projectClients.$inferSelect;

export class ProjectClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const notFound = () => new ProjectClientError(404, "not_found", "Not found");
const nameTaken = () => new ProjectClientError(409, "name_taken", "A company with this name already exists in this project");

/** I ruoli in ordine canonico, o 400 `invalid_roles` (vuoti, ignoti o ripetuti). */
function rolesOf(input: readonly string[]): ProjectCompanyRole[] {
  const roles = canonicalCompanyRoles(input);
  if (!roles || roles.length !== input.length) throw new ProjectClientError(400, "invalid_roles", "Pick at least one role, each once: client, supplier or partner");
  return roles;
}

const clientObject = (c: Pick<ClientRow, "id" | "name">) => ({ type: "project_client", id: c.id, label: c.name });

/** Il valore normalizzato di un contatto, o l'errore leggibile (400). */
function contactValue(input: AddProjectClientContactInput): { kind: ClientContactKind; value: string } {
  const normalized = normalizeClientContact(input.kind, input.value);
  if (!normalized.ok) {
    if (normalized.error === "public_domain") {
      throw new ProjectClientError(400, "public_domain", "A public email domain doesn't identify a company: it would give this client everyone's mail");
    }
    throw new ProjectClientError(400, "invalid_contact", input.kind === "email" ? "Not a valid email address" : "Not a valid domain (like acme.com)");
  }
  return { kind: input.kind, value: normalized.value };
}

async function assertResponsible(db: Db | Tx, projectId: string, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  if ((await projectPermissionsOfUser(db, userId, projectId)) === null) {
    throw new ProjectClientError(400, "responsible_not_member", "The person responsible must be a member of the project");
  }
}

/** Il cliente del progetto (vivo o archiviato), o 404 — anche quando è di un altro progetto. */
async function clientOfProject(db: Db | Tx, projectId: string, clientId: string): Promise<ClientRow> {
  const [c] = await db.select().from(projectClients).where(and(eq(projectClients.id, clientId), eq(projectClients.projectId, projectId)));
  if (!c) throw notFound();
  return c;
}

async function nameInUse(db: Db | Tx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
  const [hit] = await db
    .select({ id: projectClients.id })
    .from(projectClients)
    .where(
      and(
        eq(projectClients.projectId, projectId),
        isNull(projectClients.archivedAt),
        sql`lower(${projectClients.name}) = lower(${name})`,
        exceptId ? sql`${projectClients.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(hit);
}

/** Le viste, coi contatti solo per chi gestisce (UNA query per i contatti). */
async function views(db: Db | Tx, rows: ClientRow[], withContacts: boolean): Promise<ProjectClient[]> {
  const contacts = withContacts && rows.length > 0
    ? await db
        .select()
        .from(projectClientContacts)
        .where(inArray(projectClientContacts.clientId, rows.map((r) => r.id)))
        .orderBy(asc(projectClientContacts.kind), asc(projectClientContacts.value))
    : [];
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    responsibleUserId: r.responsibleUserId,
    rootFolderId: r.rootFolderId,
    roles: r.roles,
    archivedAt: r.archivedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    contacts: withContacts ? contacts.filter((c) => c.clientId === r.id).map((c) => ({ id: c.id, kind: c.kind, value: c.value })) : null,
  }));
}

const canManage = (permissions: ReadonlySet<string>) => permissions.has("project.settings.manage");

export async function listProjectClients(
  db: Db,
  permissions: ReadonlySet<string>,
  projectId: string,
  opts: { includeArchived: boolean },
): Promise<{ items: ProjectClient[] }> {
  const rows = await db
    .select()
    .from(projectClients)
    .where(and(eq(projectClients.projectId, projectId), opts.includeArchived ? undefined : isNull(projectClients.archivedAt)))
    .orderBy(asc(sql`lower(${projectClients.name})`), asc(projectClients.id));
  return { items: await views(db, rows, canManage(permissions)) };
}

/**
 * Un'azienda del progetto, archiviata compresa (Sviluppo prodotti, fetta 7: la
 * resa dei webhook `company.*`); i contatti solo a chi gestisce, come l'elenco.
 */
export async function getProjectClient(db: Db, permissions: ReadonlySet<string>, projectId: string, clientId: string): Promise<ProjectClient | null> {
  const rows = await db.select().from(projectClients).where(and(eq(projectClients.projectId, projectId), eq(projectClients.id, clientId)));
  if (rows.length === 0) return null;
  return (await views(db, rows, canManage(permissions)))[0] ?? null;
}

/**
 * La cartella radice del ruolo («Clienti», «Fornitori», «Partner») viva alla
 * radice del Drive (senza maiuscole), creata se non c'è. Sotto il lock del Drive.
 */
async function roleRootFolder(tx: Tx, projectId: string, role: ProjectCompanyRole, actorId: string): Promise<string> {
  const rootName = COMPANY_ROLE_FOLDER_NAMES[role];
  const [found] = await tx
    .select({ id: driveFolders.id })
    .from(driveFolders)
    .where(
      and(
        eq(driveFolders.projectId, projectId),
        isNull(driveFolders.parentId),
        isNull(driveFolders.deletedAt),
        sql`lower(${driveFolders.name}) = lower(${rootName})`,
      ),
    )
    .limit(1);
  if (found) return found.id;
  return insertDriveFolderTx(tx, projectId, { parentId: null, name: rootName, createdBy: actorId });
}

/** Il primo nome libero fra le sorelle vive: «Acme», «Acme (2)»… (l'unico caso in cui una cartella sceglie il nome da sola). */
async function freeFolderName(tx: Tx, projectId: string, parentId: string | null, name: string, exceptId?: string): Promise<string> {
  const taken = new Set(
    (
      await tx
        .select({ name: driveFolders.name })
        .from(driveFolders)
        .where(
          and(
            eq(driveFolders.projectId, projectId),
            parentId ? eq(driveFolders.parentId, parentId) : isNull(driveFolders.parentId),
            isNull(driveFolders.deletedAt),
            exceptId ? sql`${driveFolders.id} <> ${exceptId}` : undefined,
          ),
        )
    ).map((r) => r.name.toLowerCase()),
  );
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name} (${i})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Rinomina la cartella radice di un cliente col nome nuovo, libero fra le sue sorelle vive (sotto il lock del Drive). */
async function renameClientFolder(tx: Tx, projectId: string, folderId: string, name: string): Promise<void> {
  const [folder] = await tx
    .select({ parentId: driveFolders.parentId, name: driveFolders.name })
    .from(driveFolders)
    .where(and(eq(driveFolders.id, folderId), isNull(driveFolders.deletedAt)));
  if (!folder) return;
  const next = await freeFolderName(tx, projectId, folder.parentId, driveFolderName(name), folderId);
  if (next !== folder.name) await tx.update(driveFolders).set({ name: next, updatedAt: new Date() }).where(eq(driveFolders.id, folderId));
}

export async function createProjectClient(db: Db, actor: Actor, projectId: string, body: CreateProjectClientInput): Promise<ProjectClient> {
  const name = body.name.trim();
  const roles = rolesOf(body.roles ?? ["client"]);
  const contacts = (body.contacts ?? []).map(contactValue);
  await assertResponsible(db, projectId, body.responsibleUserId);
  const row = await db.transaction(async (tx) => {
    // Il lock del Drive PRIMA di cercare la radice: due creazioni insieme ne fanno una sola.
    await lockDrive(tx, projectId);
    if (await nameInUse(tx, projectId, name)) throw nameTaken();
    // Sotto la radice del PRIMO ruolo, in ordine canonico (D3).
    const parentId = await roleRootFolder(tx, projectId, roles[0]!, actor.id);
    // Il nome della cartella passa dalla regola di una cartella fatta a mano (niente «/»): review della #193.
    const folderName = await freeFolderName(tx, projectId, parentId, driveFolderName(name));
    // La cartella prima (il cliente la vuole NOT NULL), poi il cliente, poi il segno «cliente» sulla cartella.
    const folderId = await insertDriveFolderTx(tx, projectId, { parentId, name: folderName, createdBy: actor.id });
    let created: ClientRow;
    try {
      [created] = (await tx
        .insert(projectClients)
        .values({ projectId, name, roles, responsibleUserId: body.responsibleUserId ?? null, rootFolderId: folderId, createdByUserId: actor.id })
        .returning()) as [ClientRow];
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
    await tx.update(driveFolders).set({ clientId: created.id }).where(eq(driveFolders.id, folderId));
    if (contacts.length > 0) {
      try {
        await tx.insert(projectClientContacts).values(contacts.map((c) => ({ clientId: created.id, ...c })));
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProjectClientError(409, "contact_exists", "The same contact is listed twice");
        throw error;
      }
    }
    await recordChange(tx, { type: "project.client_created", actor: actorOf(actor), projectId, data: { object: clientObject(created), params: { roles: roles.join(",") } } });
    return created;
  });
  return (await views(db, [row], true))[0]!;
}

const actorOf = (actor: Actor): ChangeInput["actor"] => ({ id: actor.id, email: actor.email, ...(actor.isAgent ? { isAgent: true } : {}) });

export async function updateProjectClient(
  db: Db,
  actor: Actor,
  projectId: string,
  clientId: string,
  body: UpdateProjectClientInput,
): Promise<ProjectClient> {
  const name = body.name?.trim();
  const roles = body.roles !== undefined ? rolesOf(body.roles) : undefined;
  const row = await db.transaction(async (tx) => {
    // Prima il lock del Drive (la cartella può cambiare nome, sotto), poi la riga: lo stesso
    // ordine della creazione. La riga si rilegge QUI, `FOR NO KEY UPDATE` (review della #221, B1):
    // due PATCH concorrenti non calcolano il cambio (ruoli, nome) su una fotografia vecchia.
    if (name !== undefined) await lockDrive(tx, projectId);
    const [current] = await tx
      .select()
      .from(projectClients)
      .where(and(eq(projectClients.id, clientId), eq(projectClients.projectId, projectId)))
      .for("no key update");
    if (!current) throw notFound();
    // Solo se CAMBIA (review della #193): un responsabile che ha lasciato il progetto, rimandato uguale, non blocca la rinomina.
    if (body.responsibleUserId !== undefined && body.responsibleUserId !== current.responsibleUserId) {
      await assertResponsible(tx, projectId, body.responsibleUserId);
    }
    const rolesChange = roles !== undefined && roles.join(",") !== current.roles.join(",");
    if (name !== undefined && current.archivedAt === null && (await nameInUse(tx, projectId, name, clientId))) throw nameTaken();
    const updates: Partial<ClientRow> = {};
    if (name !== undefined && name !== current.name) updates.name = name;
    if (body.responsibleUserId !== undefined && body.responsibleUserId !== current.responsibleUserId) updates.responsibleUserId = body.responsibleUserId;
    // I ruoli (D4): l'insieme intero; la cartella NON si sposta (D3), e i valori che li usano restano.
    if (rolesChange) updates.roles = roles;
    if (Object.keys(updates).length === 0) return current;
    let updated: ClientRow;
    try {
      [updated] = (await tx
        .update(projectClients)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(projectClients.id, clientId))
        .returning()) as [ClientRow];
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
    // La cartella segue il nome del cliente (decisione del maintainer del 4 dic
    // 2026): anche se le era stato dato un nome a mano, con «(2)» se fra le
    // sorelle è già preso. Una cartella con la lapide resta com'è.
    if (updates.name !== undefined) await renameClientFolder(tx, projectId, updated.rootFolderId, updated.name);
    await recordChange(tx, {
      type: "project.client_updated",
      actor: actorOf(actor),
      projectId,
      data: {
        object: clientObject(updated),
        before: updates.name !== undefined ? current.name : null,
        after: updates.name !== undefined ? updated.name : null,
        params: {
          ...(updates.responsibleUserId !== undefined ? { field: "responsible" } : {}),
          // I ruoli come elenco separato da virgole, come nel finto (`params` di testo).
          ...(updates.roles !== undefined ? { rolesBefore: current.roles.join(","), rolesAfter: updates.roles.join(",") } : {}),
        },
      },
    });
    return updated;
  });
  return (await views(db, [row], true))[0]!;
}

/** Archivia: sparisce dalle scelte; cartella, contatti e voci che lo avevano restano. Niente «riattiva» in v1. */
export async function archiveProjectClient(db: Db, actor: Actor, projectId: string, clientId: string): Promise<ProjectClient> {
  const current = await clientOfProject(db, projectId, clientId);
  if (current.archivedAt) throw new ProjectClientError(400, "client_archived", "This client is already archived");
  const row = await db.transaction(async (tx) => {
    const [updated] = (await tx
      .update(projectClients)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectClients.id, clientId), isNull(projectClients.archivedAt)))
      .returning()) as [ClientRow | undefined];
    if (!updated) throw new ProjectClientError(400, "client_archived", "This client is already archived");
    await recordChange(tx, { type: "project.client_archived", actor: actorOf(actor), projectId, data: { object: clientObject(updated) } });
    return updated;
  });
  return (await views(db, [row], true))[0]!;
}

export async function addProjectClientContact(
  db: Db,
  actor: Actor,
  projectId: string,
  clientId: string,
  body: AddProjectClientContactInput,
): Promise<ProjectClient> {
  const current = await clientOfProject(db, projectId, clientId);
  const contact = contactValue(body);
  await db.transaction(async (tx) => {
    try {
      await tx.insert(projectClientContacts).values({ clientId, ...contact });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ProjectClientError(409, "contact_exists", "This client already has this contact");
      throw error;
    }
    // Il TIPO del contatto, mai il valore: il registro lo legge chi non vede i contatti.
    await recordChange(tx, { type: "project.client_contact_added", actor: actorOf(actor), projectId, data: { object: clientObject(current), params: { contactKind: contact.kind } } });
  });
  return (await views(db, [current], true))[0]!;
}

export async function removeProjectClientContact(db: Db, actor: Actor, projectId: string, clientId: string, contactId: string): Promise<void> {
  const current = await clientOfProject(db, projectId, clientId);
  await db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(projectClientContacts)
      .where(and(eq(projectClientContacts.id, contactId), eq(projectClientContacts.clientId, clientId)))
      .returning({ kind: projectClientContacts.kind });
    if (!removed) throw notFound();
    await recordChange(tx, { type: "project.client_contact_removed", actor: actorOf(actor), projectId, data: { object: clientObject(current), params: { contactKind: removed.kind } } });
  });
}

/**
 * Il cliente da mettere su una task o una richiesta (Task 4): VIVO e dello
 * STESSO progetto, altrimenti 400 `invalid_client`. La FK composta fa da
 * rete, ma senza il controllo un cliente di un altro progetto sarebbe un 500.
 */
export async function assertLiveClientOfProject(db: Db | Tx, projectId: string, clientId: string): Promise<void> {
  const [c] = await db
    .select({ id: projectClients.id })
    .from(projectClients)
    .where(and(eq(projectClients.id, clientId), eq(projectClients.projectId, projectId), isNull(projectClients.archivedAt)));
  if (!c) throw new ProjectClientError(400, "invalid_client", "Choose an active client of this project");
}
