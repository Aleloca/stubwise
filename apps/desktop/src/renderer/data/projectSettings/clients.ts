import { canonicalCompanyRoles, COMPANY_ROLE_FOLDER_NAMES, normalizeClientContact, type ProjectCompanyRole } from "@stubwise/shared";
import { recordChange } from "../changelog/index";
import type { DriveFolder, ProjectClient, ProjectClientContact, ProjectClientRecord } from "../model";
import { copy, gate, newId, now, state, visibleProjectIds } from "../store";
import { writer } from "../writer";
import { PEOPLE } from "../seed/people";
import { canI, MANAGE_SETTINGS, managedProject, refuse } from "./common";
import { openProject } from "./reads";
import type { ProjectRefusal, ProjectResult } from "./types";

// I clienti di progetto nel finto (fetta 2 di clienti e cartelle del Drive,
// 4 dic 2026; piano `docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-2-clienti.md`).
// Le regole del server (`apps/server/src/services/project-clients.ts`):
// - leggere l'elenco: ogni membro; i CONTATTI solo con `project.settings.manage`
//   (dati di persone esterne al team): per gli altri `contacts: null`;
// - scrivere: `project.settings.manage`;
// - nome 1–120 caratteri, unico fra i clienti VIVI senza maiuscole (`name_taken`);
// - responsabile: chi vede il progetto (membro o full admin), o null;
// - contatti normalizzati da `normalizeClientContact` (`@stubwise/shared`):
//   `invalid_contact`, `public_domain`, un doppione `contact_exists`;
// - la cartella del cliente nasce col cliente sotto «Clienti» (creata se
//   manca), col nome del cliente («(2)» se occupato) e il segno `clientId`;
// - archiviare: sparisce dalle scelte, cartella e contatti restano; due
//   volte è `client_archived`. Niente «riattiva» (rimandi).
// - sviluppo prodotti, fetta 3: le AZIENDE con i ruoli (cliente, fornitore, partner; almeno
//   uno, in ordine canonico; `invalid_roles` altrimenti). La cartella nasce
//   sotto la radice del PRIMO ruolo; cambiare i ruoli non la sposta.
// Il registro dice il cliente e, per un contatto, il TIPO, mai il valore.

const NAME_MAX = 120;
const CONTACTS_MAX = 50;

type ContactInput = { kind: "email" | "domain"; value: string };

const clientObject = (c: { id: string; name: string }) => ({ type: "project_client", id: c.id, label: c.name });

/** La vista per chi guarda: i contatti solo a chi gestisce le impostazioni del progetto. */
function viewOf(me: string, c: ProjectClientRecord): ProjectClient {
  const { createdById: _by, contacts, ...rest } = copy(c);
  void _by;
  return { ...rest, contacts: canI(me, MANAGE_SETTINGS, c.projectId) ? contacts : null };
}

function cleanName(raw: string): string | null {
  const name = raw.trim();
  return name.length === 0 || name.length > NAME_MAX ? null : name;
}

const nameInUse = (projectId: string, name: string, except?: string) =>
  state.projectClients.some(
    (c) =>
      c.projectId === projectId &&
      c.archivedAt === null &&
      c.id !== except &&
      c.name.toLowerCase() === name.toLowerCase(),
  );

/** Il contatto normalizzato, o il rifiuto del server. */
function contactOf(input: ContactInput): Omit<ProjectClientContact, "id"> | ProjectRefusal {
  const out = normalizeClientContact(input.kind, input.value);
  if (!out.ok) return refuse.invalid(out.error === "public_domain" ? "public_domain" : "invalid_contact");
  return { kind: input.kind, value: out.value };
}

const isRefusal = (x: object): x is ProjectRefusal => "ok" in x && x.ok === false;

/** Il cliente del progetto (vivo o archiviato), o `not_found` — anche se è di un altro progetto. */
function clientOf(projectId: string, clientId: string): ProjectClientRecord | undefined {
  return state.projectClients.find((c) => c.id === clientId && c.projectId === projectId);
}

/** I ruoli in ordine canonico, o null (vuoti, ignoti o ripetuti: `invalid_roles` sul server). */
function rolesOf(input: readonly string[]): ProjectCompanyRole[] | null {
  const roles = canonicalCompanyRoles(input);
  return roles && roles.length === input.length ? roles : null;
}

/** La cartella radice del ruolo alla radice: quella viva con quel nome, o una nuova. */
function roleRoot(projectId: string, role: ProjectCompanyRole, me: string): string {
  const rootName = COMPANY_ROLE_FOLDER_NAMES[role];
  const found = state.driveFolders.find(
    (f) => f.projectId === projectId && f.parentId === null && f.name.toLowerCase() === rootName.toLowerCase(),
  );
  if (found) return found.id;
  const folder: DriveFolder = {
    id: newId("dfo"),
    projectId,
    parentId: null,
    name: rootName,
    clientId: null,
    createdById: me,
    createdAt: now(),
  };
  state.driveFolders.push(folder);
  return folder.id;
}

/** Il primo nome libero fra le sorelle (esclusa `exceptId`): «Acme», «Acme (2)»… */
function freeFolderName(projectId: string, parentId: string | null, name: string, exceptId?: string): string {
  const taken = new Set(
    state.driveFolders
      .filter((f) => f.projectId === projectId && f.parentId === parentId && f.id !== exceptId)
      .map((f) => f.name.toLowerCase()),
  );
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

// --- leggere -------------------------------------------------------------------

/** I clienti del progetto (i vivi; gli archiviati con `includeArchived`), per nome. */
export async function listProjectClients(
  projectId: string,
  { includeArchived = false }: { includeArchived?: boolean } = {},
): Promise<ProjectResult<{ items: ProjectClient[] }>> {
  const me = await gate("projectSettings.listProjectClients");
  if (!openProject(me, projectId)) return refuse.notFound();
  const items = state.projectClients
    .filter((c) => c.projectId === projectId && (includeArchived || c.archivedAt === null))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => viewOf(me, c));
  return { ok: true, items };
}

// --- scrivere ------------------------------------------------------------------

/**
 * Chi può essere responsabile di un cliente: chi vede il progetto, cioè i
 * membri e i full admin (membri impliciti), come accetta il server. Claude no.
 */
export async function listClientResponsibles(projectId: string): Promise<string[]> {
  const me = await gate("projectSettings.listClientResponsibles");
  if (!openProject(me, projectId)) return [];
  return PEOPLE.filter((p) => !p.isClaude && visibleProjectIds(p.id).has(projectId)).map((p) => p.id);
}

/** Crea un cliente, coi contatti e la sua cartella sotto «Clienti». */
export async function createProjectClient(
  projectId: string,
  input: { name: string; roles?: ProjectCompanyRole[]; responsibleUserId?: string | null; contacts?: ContactInput[] },
): Promise<ProjectResult<{ client: ProjectClient }>> {
  const me = await writer("projectSettings.createProjectClient");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const name = cleanName(input.name);
  if (!name) return refuse.invalid("name");
  const roles = rolesOf(input.roles ?? ["client"]);
  if (!roles) return refuse.invalid("invalid_roles");
  const responsible = input.responsibleUserId ?? null;
  if (responsible !== null && !visibleProjectIds(responsible).has(projectId))
    return refuse.invalid("responsible_not_member");
  if ((input.contacts?.length ?? 0) > CONTACTS_MAX) return refuse.invalid("invalid_contact");
  const contacts: ProjectClientContact[] = [];
  for (const raw of input.contacts ?? []) {
    const c = contactOf(raw);
    if (isRefusal(c)) return c;
    if (contacts.some((x) => x.kind === c.kind && x.value === c.value)) return refuse.invalid("contact_exists");
    contacts.push({ id: newId("pcc"), ...c });
  }
  if (nameInUse(projectId, name)) return refuse.invalid("name_taken");
  const id = newId("pcl");
  const parentId = roleRoot(projectId, roles[0]!, me);
  const folder: DriveFolder = {
    id: newId("dfo"),
    projectId,
    parentId,
    name: freeFolderName(projectId, parentId, name),
    clientId: id,
    createdById: me,
    createdAt: now(),
  };
  state.driveFolders.push(folder);
  const client: ProjectClientRecord = {
    id,
    projectId,
    name,
    responsibleUserId: responsible,
    rootFolderId: folder.id,
    roles,
    archivedAt: null,
    createdAt: now(),
    createdById: me,
    contacts,
  };
  state.projectClients.push(client);
  recordChange({ kind: "project.client_created", actorId: me, projectId, object: clientObject(client), params: { roles: roles.join(",") } });
  return { ok: true, client: viewOf(me, client) };
}

/** Il cliente su cui scrivere: il progetto gestito e il cliente suo, o il rifiuto. */
function managedClient(
  me: string,
  projectId: string,
  clientId: string,
): { client: ProjectClientRecord } | { refusal: ProjectRefusal } {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed;
  const client = clientOf(projectId, clientId);
  return client ? { client } : { refusal: refuse.notFound() };
}

/** Cambia nome e/o responsabile. */
export async function updateProjectClient(
  projectId: string,
  clientId: string,
  patch: { name?: string; roles?: ProjectCompanyRole[]; responsibleUserId?: string | null },
): Promise<ProjectResult<{ client: ProjectClient }>> {
  const me = await writer("projectSettings.updateProjectClient");
  const got = managedClient(me, projectId, clientId);
  if ("refusal" in got) return got.refusal;
  const { client } = got;
  const name = patch.name === undefined ? undefined : cleanName(patch.name);
  if (name === null) return refuse.invalid("name");
  const roles = patch.roles === undefined ? undefined : rolesOf(patch.roles);
  if (roles === null) return refuse.invalid("invalid_roles");
  // Come il server (review della #193): il responsabile si controlla solo se cambia.
  if (
    patch.responsibleUserId &&
    patch.responsibleUserId !== client.responsibleUserId &&
    !visibleProjectIds(patch.responsibleUserId).has(projectId)
  )
    return refuse.invalid("responsible_not_member");
  if (name !== undefined && client.archivedAt === null && nameInUse(projectId, name, client.id))
    return refuse.invalid("name_taken");
  const before = client.name;
  const renamed = name !== undefined && name !== client.name;
  const responsibleChanged =
    patch.responsibleUserId !== undefined && patch.responsibleUserId !== client.responsibleUserId;
  const rolesBefore = client.roles;
  const rolesChanged = roles !== undefined && roles.join(",") !== client.roles.join(",");
  if (!renamed && !responsibleChanged && !rolesChanged) return { ok: true, client: viewOf(me, client) };
  // I ruoli (Sviluppo prodotti, fetta 3, D4): la cartella NON si sposta, i valori che li usano restano.
  if (rolesChanged) client.roles = roles!;
  if (renamed) {
    client.name = name!;
    // Decisione del maintainer (5 dic 2026): la cartella radice del cliente
    // prende il nome nuovo nella stessa scrittura, anche se era stata
    // rinominata a mano; «(2)» se fra le sorelle c'è già.
    const folder = state.driveFolders.find((f) => f.id === client.rootFolderId);
    if (folder) folder.name = freeFolderName(folder.projectId, folder.parentId, client.name, folder.id);
  }
  if (responsibleChanged) client.responsibleUserId = patch.responsibleUserId!;
  recordChange({
    kind: "project.client_updated",
    actorId: me,
    projectId,
    object: clientObject(client),
    before: renamed ? before : null,
    after: renamed ? client.name : null,
    params: {
      ...(responsibleChanged ? { field: "responsible" } : {}),
      ...(rolesChanged ? { rolesBefore: rolesBefore.join(","), rolesAfter: client.roles.join(",") } : {}),
    },
  });
  return { ok: true, client: viewOf(me, client) };
}

/** Archivia: sparisce dalle scelte; cartella, contatti e voci che lo avevano restano. */
export async function archiveProjectClient(
  projectId: string,
  clientId: string,
): Promise<ProjectResult<{ client: ProjectClient }>> {
  const me = await writer("projectSettings.archiveProjectClient");
  const got = managedClient(me, projectId, clientId);
  if ("refusal" in got) return got.refusal;
  const { client } = got;
  if (client.archivedAt !== null) return refuse.invalid("client_archived");
  client.archivedAt = now();
  recordChange({ kind: "project.client_archived", actorId: me, projectId, object: clientObject(client) });
  return { ok: true, client: viewOf(me, client) };
}

/** Aggiunge un contatto (email o dominio). */
export async function addProjectClientContact(
  projectId: string,
  clientId: string,
  input: ContactInput,
): Promise<ProjectResult<{ client: ProjectClient }>> {
  const me = await writer("projectSettings.addProjectClientContact");
  const got = managedClient(me, projectId, clientId);
  if ("refusal" in got) return got.refusal;
  const { client } = got;
  const c = contactOf(input);
  if (isRefusal(c)) return c;
  if (client.contacts.some((x) => x.kind === c.kind && x.value === c.value)) return refuse.invalid("contact_exists");
  client.contacts.push({ id: newId("pcc"), ...c });
  recordChange({
    kind: "project.client_contact_added",
    actorId: me,
    projectId,
    object: clientObject(client),
    params: { contactKind: c.kind },
  });
  return { ok: true, client: viewOf(me, client) };
}

/** Toglie un contatto. */
export async function removeProjectClientContact(
  projectId: string,
  clientId: string,
  contactId: string,
): Promise<ProjectResult<{ client: ProjectClient }>> {
  const me = await writer("projectSettings.removeProjectClientContact");
  const got = managedClient(me, projectId, clientId);
  if ("refusal" in got) return got.refusal;
  const { client } = got;
  const removed = client.contacts.find((c) => c.id === contactId);
  if (!removed) return refuse.notFound();
  client.contacts = client.contacts.filter((c) => c.id !== contactId);
  recordChange({
    kind: "project.client_contact_removed",
    actorId: me,
    projectId,
    object: clientObject(client),
    params: { contactKind: removed.kind },
  });
  return { ok: true, client: viewOf(me, client) };
}
