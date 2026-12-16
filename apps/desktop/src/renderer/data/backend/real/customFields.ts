import { ApiError } from "@stubwise/api-client";
import type * as Fake from "../../api";
import type { Reader } from "@stubwise/shared";
import type { CustomField, CustomFieldGroup } from "../../model";
import type { ProjectRefusal } from "../../projectSettings/types";
import { appClient } from "./client";

// I campi personalizzati contro il server (Sviluppo prodotti, fetta 1b, 14 dic 2026): il gruppo
// `customFields` dell'api-client, nella forma delle impostazioni di progetto
// (`ProjectResult`). I rifiuti del server diventano `invalid` col codice come
// motivo (`name_taken`, `key_taken`, `invalid_config`, `unknown_option`…),
// come li dice il prototipo. Le forme sono già quelle di `@stubwise/shared`.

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

async function result<T extends object>(run: () => Promise<T>) {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

type ServerGroup = Reader<CustomFieldGroup>;
type ServerField = ServerGroup["fields"][number];

/**
 * Un campo di un tipo che questa versione non conosce (un server più nuovo:
 * `table`, `person`…) si salta: la pagina non saprebbe né mostrarlo né
 * modificarlo. Lo stesso per un gruppo di un bersaglio sconosciuto.
 */
function fieldOf(f: ServerField): CustomField | null {
  const config = f.config ?? {};
  if (f.type === "__unknown__" || config.currency === "__unknown__") return null;
  // Una tabella con una colonna di un tipo che non conosce (Sviluppo prodotti, fetta 1e): non saprebbe né mostrarla né riscriverla.
  const columns = config.columns;
  if (columns?.some((c) => c.type === "__unknown__" || c.config?.currency === "__unknown__")) return null;
  const { currency, ...rest } = config;
  return { ...f, type: f.type, config: { ...rest, ...(currency ? { currency } : {}) } } as CustomField;
}
function groupOf(g: ServerGroup): CustomFieldGroup | null {
  if (g.appliesTo === "__unknown__") return null;
  const fields = (g.fields ?? []).map(fieldOf).filter((f): f is CustomField => f !== null);
  return { ...g, appliesTo: g.appliesTo, taskTypeId: g.taskTypeId ?? null, fields };
}
const known = <T>(x: T | null): x is T => x !== null;
/** Una risposta a una scrittura riguarda ciò che si è appena scritto: un tipo noto per costruzione. */
const sure = <T>(x: T | null): T => x as T;

export const liveCustomFields = {
  listCustomFields: ((projectId, opts = {}) =>
    result(async () => ({
      groups: ((await appClient().customFields.list(projectId, opts.includeArchived ? { archived: "include" } : {})).groups ?? []).map(groupOf).filter(known),
    }))) as Settings["listCustomFields"],
  createCustomFieldGroup: ((projectId, input) =>
    result(async () => ({ group: sure(groupOf(await appClient().customFields.createGroup(projectId, input))) }))) as Settings["createCustomFieldGroup"],
  updateCustomFieldGroup: ((projectId, groupId, patch) =>
    result(async () => ({ group: sure(groupOf(await appClient().customFields.updateGroup(projectId, groupId, patch))) }))) as Settings["updateCustomFieldGroup"],
  archiveCustomFieldGroup: ((projectId, groupId) =>
    result(async () => ({ group: sure(groupOf(await appClient().customFields.archiveGroup(projectId, groupId))) }))) as Settings["archiveCustomFieldGroup"],
  reorderCustomFieldGroups: ((projectId, input) =>
    result(async () => ({ groups: ((await appClient().customFields.reorderGroups(projectId, input)).groups ?? []).map(groupOf).filter(known) }))) as Settings["reorderCustomFieldGroups"],
  createCustomField: ((projectId, input) =>
    result(async () => ({ field: sure(fieldOf(await appClient().customFields.createField(projectId, input))) }))) as Settings["createCustomField"],
  updateCustomField: ((projectId, fieldId, patch) =>
    result(async () => ({ field: sure(fieldOf(await appClient().customFields.updateField(projectId, fieldId, patch))) }))) as Settings["updateCustomField"],
  archiveCustomField: ((projectId, fieldId) =>
    result(async () => ({ field: sure(fieldOf(await appClient().customFields.archiveField(projectId, fieldId))) }))) as Settings["archiveCustomField"],
  reorderCustomFields: ((projectId, input) =>
    result(async () => ({ group: sure(groupOf(await appClient().customFields.reorderFields(projectId, input))) }))) as Settings["reorderCustomFields"],
};
