import type { BuilderState } from "./context";

// Review D6: i valori di un confronto che sono id si scelgono per nome — il
// tipo di task, l'azienda, l'opzione di un campo a scelta — e il dato tiene
// l'id (un nome cambiato non rompe il filtro). `null`: si scrive a mano.

export type Choice = { id: string; label: string };

export function valueChoices(b: Pick<BuilderState, "projectRefs">, key: string): Choice[] | null {
  if (key === "task.tipo.id") return b.projectRefs.taskTypes.map((x) => ({ id: x.id, label: x.name }));
  if (key === "task.azienda.id") return b.projectRefs.companies.map((c) => ({ id: c.id, label: c.name }));
  const f = b.projectRefs.dataFields[key];
  if (!f) return null;
  if (f.type === "choice" || f.type === "multi_choice") return f.options;
  if (f.type === "company") return b.projectRefs.companies.filter((c) => f.role === null || c.roles.includes(f.role)).map((c) => ({ id: c.id, label: c.name }));
  return null;
}
