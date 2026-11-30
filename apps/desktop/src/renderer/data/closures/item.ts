import { state, visibleProjectIds } from "../store";
import type { ItemClosure } from "../types";
import { can, viewerFor } from "../viewer";

// «Riapri» sulla voce stessa nel prototipo (revisione del 30 nov 2026, punto
// 2): come la vista del server, una task o una richiesta ANCORA chiusa porta
// l'ultima chiusura `applied` che l'ha chiusa, con `canReopen` dal permesso
// della voce (`tickets.edit`, `backlog.edit`). Chi la legge non lo deduce.
// Fuori dal modulo `closures/index.ts` apposta: quello è l'API `closures` che
// la build app reimplementa, e questa è una derivazione delle viste.

const PERMISSION = { task: "tickets.edit", request: "backlog.edit" } as const;

/** L'ultima chiusura applicata della voce, per chi guarda; `undefined` se non c'è. Chi chiama sa se la voce è ancora chiusa. */
export function itemClosureFor(me: string, kind: "task" | "request", id: string): ItemClosure | undefined {
  const latest = state.closures
    .filter((c) => c.target.kind === kind && c.target.id === id && c.state === "applied")
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""))[0];
  if (!latest) return undefined;
  const canReopen = visibleProjectIds(me).has(latest.projectId) && can(viewerFor(me), PERMISSION[kind], latest.projectId);
  return { id: latest.id, canReopen, source: latest.reason.source, auto: latest.auto, closedAt: latest.decidedAt };
}
