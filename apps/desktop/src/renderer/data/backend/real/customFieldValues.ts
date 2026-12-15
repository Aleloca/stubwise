import { ApiError } from "@stubwise/api-client";
import type { Reader, TaskViewData } from "@stubwise/shared";
import type * as Fake from "../../api";
import type { CustomFieldValueView } from "../../model";
import type { ProjectRefusal } from "../../projectSettings/types";
import { appClient } from "./client";
import { knownTaskCode, toTask } from "./tasks";

// I valori dei campi sulle task contro il server (Wilco 1c, 14 dic 2026):
// `customFields` della vista della task, e le rotte `/api/tasks/:id/fields`
// dell'api-client. I rifiuti del server diventano `invalid` col codice come
// motivo (`unknown_field`, `field_archived`, `invalid_value`,
// `unknown_option`, `no_draft`), come li dice il prototipo.

type Settings = typeof Fake.projectSettings;

function refusalOf(error: unknown): ProjectRefusal {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 404) return { ok: false, error: "not_found" };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 400) return { ok: false, error: "invalid", reason: error.code || "invalid" } as ProjectRefusal;
  throw error;
}

async function result<T extends object>(run: () => Promise<T>) {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

/** I valori di una vista; la vista passa anche da `toTask`, così la task resta nota per codice. */
function valuesOf(view: Reader<TaskViewData>): { values: CustomFieldValueView[] } {
  toTask(view as TaskViewData);
  return { values: (view.customFields ?? []) as CustomFieldValueView[] };
}

export const liveCustomFieldValues = {
  listTaskFieldValues: ((taskId) => {
    const code = knownTaskCode(taskId);
    if (!code) return Promise.resolve({ ok: false, error: "not_found" } as ProjectRefusal);
    return result(async () => valuesOf(await appClient().tasks.byCode(code)));
  }) as Settings["listTaskFieldValues"],
  listTaskFieldDrafts: ((taskId) => result(async () => ({ drafts: (await appClient().tasks.fieldDrafts(taskId)).drafts ?? [] }))) as Settings["listTaskFieldDrafts"],
  setTaskFieldValues: ((taskId, values) => result(async () => valuesOf(await appClient().tasks.setFields(taskId, values)))) as Settings["setTaskFieldValues"],
  confirmTaskFieldDrafts: ((taskId, keys) => result(async () => valuesOf(await appClient().tasks.confirmFieldDrafts(taskId, keys)))) as Settings["confirmTaskFieldDrafts"],
  discardTaskFieldDrafts: ((taskId, keys) => result(async () => valuesOf(await appClient().tasks.discardFieldDrafts(taskId, keys)))) as Settings["discardTaskFieldDrafts"],
};
