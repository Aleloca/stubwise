import type { AutomationCustomFields, CustomFieldGroup } from "@stubwise/shared";

/**
 * I campi personalizzati di un progetto come li vedono le automazioni (sviluppo prodotti,
 * fetta 4.1, D3), dai gruppi del filo (`listCustomFields`): i campi vivi dei gruppi
 * vivi, per bersaglio, con le colonne vive di una tabella. La stessa regola di
 * `automationCustomFieldsOf` del server; la usano il costruttore (i dati
 * dell'inizio) e la validazione del prototipo.
 */
export function automationCustomFieldsFrom(groups: readonly CustomFieldGroup[]): AutomationCustomFields {
  const out: AutomationCustomFields = { task: [], milestone: [] };
  for (const g of [...groups].filter((x) => x.archivedAt === null).sort((a, b) => a.position - b.position)) {
    for (const f of [...g.fields].filter((x) => x.archivedAt === null).sort((a, b) => a.position - b.position)) {
      const columns = (f.config.columns ?? []).filter((c) => !c.archived).map((c) => ({ key: c.key, label: c.label, type: c.type }));
      (g.appliesTo === "milestone" ? out.milestone : out.task).push({ key: f.key, label: f.label, type: f.type, ...(f.type === "table" ? { columns } : {}) });
    }
  }
  return out;
}
