import { ApiError } from "@stubwise/api-client";
import { PROJECT_COMPANY_ROLES, type ProjectCompanyRole } from "@stubwise/shared";
import type * as Fake from "../../api";
import type { ProjectClient } from "../../model";
import type { ProjectRefusal } from "../../projectSettings/types";
import { appClient } from "./client";
import { listProjects } from "./projects";

// I clienti di progetto contro il server (fetta 2 di clienti e cartelle del
// Drive, 4 dic 2026): il gruppo `projectClients` dell'api-client, nella forma
// delle impostazioni di progetto (`ProjectResult`). I rifiuti del server
// diventano `invalid` col codice come motivo (`name_taken`, `public_domain`,
// `invalid_contact`, `responsible_not_member`, `contact_exists`,
// `client_archived`), come li dice il prototipo.

type Settings = typeof Fake.projectSettings;

function refusalOf(error: unknown): ProjectRefusal {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === "reauth_required") return { ok: false, error: "reauth_required" };
  if (error.status === 404) return { ok: false, error: "not_found" };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 400 || error.status === 409)
    return { ok: false, error: "invalid", reason: error.code || "invalid" } as ProjectRefusal;
  throw error;
}

/**
 * I ruoli che l'app conosce, in ordine canonico. Senza `roles` (un server di
 * prima della fetta 3 dello sviluppo prodotti) è un cliente; un ruolo ignoto NON diventa cliente
 * (review della #221, D12): resta in `unknownRoles`.
 */
export function knownRoles(roles: readonly string[] | undefined): ProjectCompanyRole[] {
  if (roles === undefined) return ["client"];
  return PROJECT_COMPANY_ROLES.filter((r) => roles.includes(r));
}

/** I ruoli che l'app non conosce (di un server più giovane), così come arrivano. */
export function unknownRoles(roles: readonly string[] | undefined): string[] {
  return (roles ?? []).filter((r) => !(PROJECT_COMPANY_ROLES as readonly string[]).includes(r));
}

type ServerClient = Awaited<ReturnType<ReturnType<typeof appClient>["projectClients"]["create"]>>;

/** Il cliente del server nella forma del prototipo; i contatti assenti (un server di prima, chi non gestisce) sono null. */
function clientOf(c: ServerClient): ProjectClient {
  return {
    id: c.id,
    projectId: c.projectId,
    name: c.name,
    responsibleUserId: c.responsibleUserId ?? null,
    rootFolderId: c.rootFolderId,
    // Sviluppo prodotti, fetta 3: i ruoli noti; quelli di un server più giovane si tengono a parte e tornano intatti (D12).
    roles: knownRoles(c.roles),
    ...(unknownRoles(c.roles).length ? { otherRoles: unknownRoles(c.roles) } : {}),
    archivedAt: c.archivedAt ?? null,
    createdAt: c.createdAt,
    contacts: c.contacts ? c.contacts.map((x) => ({ id: x.id, kind: x.kind === "domain" ? "domain" : "email", value: x.value })) : null,
  };
}

async function result<T extends object>(run: () => Promise<T>) {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

export const liveProjectClients = {
  /** Chi può essere responsabile: i membri effettivi del progetto, full admin compresi (`memberIds` del server). */
  listClientResponsibles: (async (projectId) =>
    ((await listProjects()).find((p) => p.id === projectId)?.memberIds ?? []).filter(Boolean)) as Settings["listClientResponsibles"],
  listProjectClients: ((projectId, opts = {}) =>
    result(async () => ({
      items: ((
        await appClient().projectClients.list(projectId, opts.includeArchived ? { archived: "include" } : {})
      ).items ?? []).map(clientOf),
    }))) as Settings["listProjectClients"],
  createProjectClient: ((projectId, input) =>
    result(async () => ({ client: clientOf(await appClient().projectClients.create(projectId, input)) }))) as Settings["createProjectClient"],
  updateProjectClient: ((projectId, clientId, patch) =>
    result(async () => ({
      client: clientOf(await appClient().projectClients.update(projectId, clientId, patch)),
    }))) as Settings["updateProjectClient"],
  archiveProjectClient: ((projectId, clientId) =>
    result(async () => ({ client: clientOf(await appClient().projectClients.archive(projectId, clientId)) }))) as Settings["archiveProjectClient"],
  addProjectClientContact: ((projectId, clientId, input) =>
    result(async () => ({
      client: clientOf(await appClient().projectClients.addContact(projectId, clientId, input)),
    }))) as Settings["addProjectClientContact"],
  /** Togliere non ha risposta: il cliente si rilegge dall'elenco (anche archiviato). */
  removeProjectClientContact: ((projectId, clientId, contactId) =>
    result(async () => {
      await appClient().projectClients.removeContact(projectId, clientId, contactId);
      const { items } = await appClient().projectClients.list(projectId, { archived: "include" });
      const found = (items ?? []).find((c) => c.id === clientId);
      if (!found) throw new ApiError(404, "not_found", "not_found");
      return { client: clientOf(found) };
    })) as Settings["removeProjectClientContact"],
};
