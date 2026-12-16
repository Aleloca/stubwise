import { ApiError } from "@stubwise/api-client";
import type { MilestoneWithCounts, Reader, TaskViewData } from "@stubwise/shared";
import type * as Fake from "../../api";
import type { CustomFieldValueView } from "../../model";
import type { ProjectRefusal } from "../../projectSettings/types";
import { appClient } from "./client";
import { knownTaskCode, toTask } from "./tasks";

// I valori dei campi sulle task contro il server (Sviluppo prodotti, fetta 1c, 14 dic 2026):
// `customFields` della vista della task, e le rotte `/api/tasks/:id/fields`
// dell'api-client. I rifiuti del server diventano `invalid` col codice come
// motivo (`unknown_field`, `field_archived`, `invalid_value`,
// `unknown_option`, `no_draft`), come li dice il prototipo.
//
// Sviluppo prodotti, fetta 1d (15 dic 2026): gli stessi sui traguardi, da `customFields` del
// traguardo e dalle rotte `/api/milestones/:id/fields`; la storia da
// `/api/milestones/:id/activity`.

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

/** I valori di un traguardo (un server di prima della 1d non li manda: vuoti). */
const milestoneValues = (m: Reader<MilestoneWithCounts>): { values: CustomFieldValueView[] } => ({ values: (m.customFields ?? []) as CustomFieldValueView[] });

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
  listMilestoneFieldValues: ((id) => result(async () => milestoneValues(await appClient().milestones.get(id)))) as Settings["listMilestoneFieldValues"],
  listMilestoneFieldDrafts: ((id) => result(async () => ({ drafts: (await appClient().milestones.fieldDrafts(id)).drafts ?? [] }))) as Settings["listMilestoneFieldDrafts"],
  setMilestoneFieldValues: ((id, values) => result(async () => milestoneValues(await appClient().milestones.setFields(id, values)))) as Settings["setMilestoneFieldValues"],
  confirmMilestoneFieldDrafts: ((id, keys) => result(async () => milestoneValues(await appClient().milestones.confirmFieldDrafts(id, keys)))) as Settings["confirmMilestoneFieldDrafts"],
  discardMilestoneFieldDrafts: ((id, keys) => result(async () => milestoneValues(await appClient().milestones.discardFieldDrafts(id, keys)))) as Settings["discardMilestoneFieldDrafts"],
  listMilestoneActivity: ((id) => result(async () => ({ entries: (await appClient().milestones.activity(id)).entries ?? [] }))) as Settings["listMilestoneActivity"],
};
