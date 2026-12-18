import { plainUntrusted } from "@stubwise/shared";
import { canI } from "../admin/common";
import { holdersOfRole, isDeactivated } from "../automations/visibility";
import type { CustomFieldRecord, CustomFieldValueRecord } from "../model";
import { CLAUDE_ID, PEOPLE } from "../seed/people";
import { newId, now, state } from "../store";

/**
 * Il lavoro di analisi di Claude nel PROTOTIPO (sviluppo prodotti, fetta 4b,
 * review C4): niente web, ma la stessa forma dell'esito del worker
 * (`apps/worker/src/analysis/`). Assegnare Claude a una task di un tipo
 * «analisi» scrive le bozze dei campi del gruppo del tipo, ognuna con una
 * fonte o marcata «stima» con la nota (mai persone né aziende), un commento di
 * Claude, e porta la task in revisione assegnandola a chi rivede (la regola di
 * `reviewerFor`: una persona o un ruolo che può confermare, altrimenti chi ha
 * assegnato Claude).
 *
 * `writeAsClaude` è la scrittura della task COME CLAUDE (stato e assegnatario,
 * con la loro cronologia), passata da chi chiama per non importare
 * `api-mutations` (che importa questo modulo). Come la fine del worker
 * (`finishAnalysis`), l'attore del cambio di stato è Claude, non chi l'ha
 * assegnato (verifica della review, C4).
 */
export function simulateAnalysis(
  taskId: string,
  assignerId: string,
  writeAsClaude: (id: string, patch: { statusId?: string; assigneeId?: string | null }) => void,
): boolean {
  const task = state.tasksById.get(taskId);
  if (!task || task.assigneeId !== CLAUDE_ID || !task.taskTypeId) return false;
  const type = state.projectTaskTypes.find((t) => t.id === task.taskTypeId && t.projectId === task.projectId && !t.archivedAt);
  if (!type || type.claudeWork !== "analysis") return false;

  const groups = new Set(state.customFieldGroups.filter((g) => g.appliesTo === "task_type" && g.taskTypeId === type.id && !g.archivedAt).map((g) => g.id));
  const fields = state.customFields.filter((f) => groups.has(f.groupId) && !f.archivedAt).sort((a, b) => a.position - b.position);
  const at = now();
  const written: { label: string; estimate: boolean }[] = [];
  for (const field of fields) {
    const draft = sampleDraft(field);
    if (!draft) continue;
    const row = state.customFieldValues.find((v) => v.taskId === taskId && v.fieldId === field.id);
    const next = { value: draft.value, meta: { ...draft.meta, provider: "web" }, byId: CLAUDE_ID, at } as NonNullable<CustomFieldValueRecord["draft"]>;
    if (row) row.draft = next;
    else state.customFieldValues.push({ taskId, fieldId: field.id, value: null, updatedAt: null, updatedById: null, draft: next });
    written.push({ label: field.label, estimate: draft.meta.estimate });
  }

  const estimates = written.filter((w) => w.estimate).map((w) => w.label);
  const body = [
    `Claude filled ${written.length} fields as drafts. To confirm: the task's «Fields».`,
    ...(estimates.length > 0 ? [`Estimates: ${estimates.length} (${estimates.join(", ")}).`] : []),
    "Sources: shop․example, prices․example.",
    "",
    "Claude's summary (not verified):",
    plainUntrusted("A crowded market: **three** brands share most of the sales."),
  ].join("\n");
  state.activity.push({ id: newId("act"), taskId, kind: "comment", authorId: CLAUDE_ID, at, body });

  const actives = state.statuses.filter((s) => s.projectId === task.projectId && s.family === "active").sort((a, b) => a.order - b.order);
  const review = actives.find((s) => /review/i.test(s.name)) ?? actives.at(-1);
  writeAsClaude(taskId, { ...(review ? { statusId: review.id } : {}), assigneeId: reviewerFor(task.projectId, type.reviewer ?? null, assignerId) });
  return true;
}

/** Chi rivede (la regola di `reviewerFor` del server): deve poter confermare (`tickets.edit`). */
function reviewerFor(projectId: string, reviewer: { personId: string } | { role: string } | null, assignerId: string): string | null {
  const ok = (id: string) => !PEOPLE.find((p) => p.id === id)?.isClaude && !isDeactivated(id) && canI(id, "tickets.edit", projectId);
  if (reviewer && "personId" in reviewer && ok(reviewer.personId)) return reviewer.personId;
  if (reviewer && "role" in reviewer) {
    const holder = holdersOfRole(projectId, reviewer.role).find(ok);
    if (holder) return holder;
  }
  return ok(assignerId) ? assignerId : null;
}

/** Un dato d'esempio per un campo, con la sua fonte o come stima; persone e aziende mai. */
function sampleDraft(field: CustomFieldRecord): { value: unknown; meta: { sources: { url: string; title?: string }[]; estimate: boolean; note: string | null } } | null {
  const source = (url: string, title: string) => ({ sources: [{ url, title }], estimate: false, note: null });
  switch (field.type) {
    case "currency":
      return { value: 24.9, meta: source("https://shop.example/thermos", "Online shop") };
    case "number":
      return { value: 1200, meta: { sources: [], estimate: true, note: "Estimated from the number of reviews of the top products." } };
    case "text":
    case "long_text":
      return { value: "Mostly bought for sport and the office.", meta: source("https://prices.example/survey", "Buyers survey") };
    case "link":
      return { value: "https://shop.example/thermos", meta: source("https://shop.example/thermos", "Online shop") };
    case "date":
      return { value: "2027-03-01", meta: { sources: [], estimate: true, note: "Two weeks before the spring fair." } };
    case "boolean":
      return { value: true, meta: source("https://prices.example/survey", "Buyers survey") };
    case "choice": {
      const option = (field.config.options ?? []).find((o) => !o.archived);
      return option ? { value: option.id, meta: source("https://prices.example/survey", "Buyers survey") } : null;
    }
    case "table": {
      const columns = (field.config.columns ?? []).filter((c) => !c.archived && c.type !== "person" && c.type !== "company");
      const rows = ["Brand A", "Brand B", "Brand C"].map((name, i) => ({
        id: newId("row"),
        cells: Object.fromEntries(
          columns.flatMap((c): [string, string | number][] => (c.type === "text" ? [[c.key, name]] : c.type === "currency" || c.type === "number" ? [[c.key, 19.9 + i * 5]] : [])),
        ),
      }));
      return { value: rows, meta: source("https://prices.example/thermos", "Price comparison") };
    }
    default:
      return null;
  }
}
