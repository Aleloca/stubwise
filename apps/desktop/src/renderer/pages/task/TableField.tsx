import type { useCompanies } from "./companyField";
import { parseDecimalInput } from "@stubwise/shared";
import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { isHiddenId } from "../../data/access/hiddenId";
import type { CustomField, CustomFieldTableRow, CustomFieldValue } from "../../data/model";
import type { Person } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { ghostButton, smallPrimary, smallSecondary } from "./parts";

// I campi «tabella» (Sviluppo prodotti, fetta 1e, 15 dic 2026; piano
// `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`, D4 e D10): le
// colonne VIVE del campo, le righe nell'ordine. Si legge come una tabella; dal
// telefono (`compact`) ogni riga è una scheda, con l'etichetta della colonna
// accanto a ogni cella. Si scrive tutta insieme (D7: vince l'ultima scrittura);
// una tabella con una persona che chi guarda non conosce resta in sola lettura
// (D3: un segnaposto non torna mai al server).

export type Column = NonNullable<CustomField["config"]["columns"]>[number];
type T = (key: string, opts?: Record<string, unknown>) => string;
/** Il testo di un valore di una colonna (lo stesso `display` dei campi). */
export type ShowValue = (field: Pick<CustomField, "type" | "config">, value: CustomFieldValue | null) => string;

export const liveColumns = (field: CustomField): Column[] => (field.config.columns ?? []).filter((c) => !c.archived);

/** Una cella persona col segnaposto: la tabella non si riscrive (D3). */
export function hasHiddenPerson(field: CustomField, rows: readonly CustomFieldTableRow[] | null): boolean {
  const people = new Set(liveColumns(field).filter((c) => c.type === "person").map((c) => c.key));
  return (rows ?? []).some((r) => Object.entries(r.cells).some(([k, v]) => people.has(k) && typeof v === "string" && isHiddenId(v)));
}

/** La tabella in lettura: una `<table>` vera, che dal telefono diventa una pila di schede. */
export function TableView({ field, rows, show, caption }: { field: CustomField; rows: readonly CustomFieldTableRow[] | null; show: ShowValue; caption: string }) {
  const { t } = useTranslation();
  const columns = liveColumns(field);
  if (!rows || rows.length === 0) return <span className="min-w-0 flex-1 text-sm text-ink">—</span>;
  return (
    <div className="min-w-0 flex-1 overflow-x-auto compact:overflow-visible">
      {/* Ruoli espliciti (review della #219, F5): dal telefono le righe diventano schede (`display: block`). */}
      <table role="table" data-table={field.key} className="w-full border-collapse text-sm compact:block">
        <caption className="sr-only">{caption}</caption>
        <thead role="rowgroup" className="compact:hidden">
          <tr role="row">
            {columns.map((c) => (
              <th key={c.id} role="columnheader" scope="col" className="border-b border-rule px-2 py-1 text-left font-medium text-ink-muted">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="compact:flex compact:flex-col compact:gap-2">
          {rows.map((r, i) => (
            <tr
              key={r.id}
              role="row"
              data-row={r.id}
              aria-label={t("taskDetail.customFields.table.row", { n: i + 1 })}
              className="compact:flex compact:flex-col compact:rounded-md compact:border compact:border-rule compact:p-2"
            >
              {columns.map((c) => (
                <td
                  key={c.id}
                  role="cell"
                  className="border-b border-rule px-2 py-1 align-top text-ink [overflow-wrap:anywhere] compact:flex compact:flex-col compact:gap-0.5 compact:border-0 compact:px-0 compact:py-1"
                >
                  {/* L'etichetta della colonna come testo vero, sopra il valore, solo dal telefono (F3, F5). */}
                  <span data-cell-label className="hidden text-xs text-ink-muted compact:block">
                    {c.label}
                  </span>
                  <span>{show({ type: c.type, config: c.config }, (r.cells[c.key] ?? null) as CustomFieldValue | null)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Draft = { local: string; id?: string; cells: Record<string, string | string[]> };

const toCell = (v: unknown): string | string[] => (Array.isArray(v) ? (v as string[]) : v === null || v === undefined ? "" : String(v));

/** Una cella dal testo dell'editor: vuota = nessuna cella, un numero che non si legge = `invalid`. */
function cellValue(column: Column, text: string | string[]): CustomFieldValue | null | "invalid" {
  if (Array.isArray(text)) return text.length ? text : null;
  if (text.trim() === "") return null;
  if (column.type === "number" || column.type === "currency") return parseDecimalInput(text) ?? "invalid";
  if (column.type === "boolean") return text === "true";
  return text;
}

/** L'editor della tabella: righe da aggiungere, togliere e spostare, le celle coi controlli del loro tipo. */
export function TableEditor({
  field,
  rows,
  members,
  nameOf,
  companies,
  saving,
  onSave,
  onCancel,
}: {
  field: CustomField;
  rows: readonly CustomFieldTableRow[] | null;
  members: Person[];
  nameOf: (personId: string) => string;
  /** Le aziende di una colonna «azienda» (Sviluppo prodotti, fetta 3): il nome e le scelte, col ruolo della colonna. */
  companies: Pick<ReturnType<typeof useCompanies>, "label" | "choices">;
  saving: boolean;
  onSave: (rows: { id?: string; cells: Record<string, CustomFieldValue> }[]) => Promise<string | null>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const columns = liveColumns(field);
  const next = useRef(0);
  const [draft, setDraft] = useState<Draft[]>(() =>
    (rows ?? []).map((r) => ({ local: r.id, id: r.id, cells: Object.fromEntries(columns.map((c) => [c.key, toCell(r.cells[c.key])])) })),
  );
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Le righe di partenza nella forma di quelle da mandare: salvare senza modifiche non scrive (F1).
  const initial = JSON.stringify(
    (rows ?? []).map((r) => ({
      id: r.id,
      cells: Object.fromEntries(columns.filter((c) => r.cells[c.key] !== null && r.cells[c.key] !== undefined).map((c) => [c.key, r.cells[c.key]])),
    })),
  );
  const setCell = (i: number, key: string, v: string | string[]) => setDraft((all) => all.map((r, j) => (j === i ? { ...r, cells: { ...r.cells, [key]: v } } : r)));
  const move = (i: number, delta: -1 | 1) =>
    setDraft((all) => {
      const j = i + delta;
      if (j < 0 || j >= all.length) return all;
      const out = [...all];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    // Una data scritta a metà (il browser non la legge): non diventa una cella vuota (F2, come K2 della #217).
    const dates = [...(formRef.current?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? [])];
    if (dates.some((d) => d.validity.badInput)) return setError(t("taskDetail.customFields.errors.invalid_value"));
    const out: { id?: string; cells: Record<string, CustomFieldValue> }[] = [];
    for (const r of draft) {
      const cells: Record<string, CustomFieldValue> = {};
      for (const c of columns) {
        const v = cellValue(c, r.cells[c.key] ?? "");
        if (v === "invalid") return setError(t("taskDetail.customFields.errors.invalid_value"));
        if (v !== null) cells[c.key] = v;
      }
      out.push({ ...(r.id ? { id: r.id } : {}), cells });
    }
    // Niente di cambiato (id, ordine, celle): niente da scrivere, e la bozza di Claude resta (F1).
    if (JSON.stringify(out) === initial) return onCancel();
    const failed = await onSave(out);
    if (failed) setError(failed);
  };
  /** La cella SALVATA della riga (review della #221, D4): le scelte di un'azienda tengono quella, non il testo. */
  const savedCell = (i: number, key: string): string | null => {
    const id = draft[i]?.id;
    const v = id ? rows?.find((r) => r.id === id)?.cells[key] : null;
    return typeof v === "string" ? v : null;
  };
  const control = (c: Column, i: number, value: string | string[]) => {
    const label = t("taskDetail.customFields.table.cell", { column: c.label, n: i + 1 });
    const text = Array.isArray(value) ? "" : value;
    const set = (v: string | string[]) => setCell(i, c.key, v);
    switch (c.type) {
      case "long_text":
        return <textarea aria-label={label} rows={2} value={text} onChange={(e) => set(e.target.value)} className={inputClass} />;
      case "number":
      case "currency":
        return <input aria-label={label} type="text" inputMode="decimal" value={text} onChange={(e) => set(e.target.value)} className={inputClass} />;
      case "date":
        return <input aria-label={label} type="date" value={text} onChange={(e) => set(e.target.value)} className={inputClass} />;
      case "link":
        return <input aria-label={label} type="url" value={text} onChange={(e) => set(e.target.value)} className={inputClass} />;
      case "boolean":
        return (
          <select aria-label={label} value={text} onChange={(e) => set(e.target.value)} className={inputClass}>
            <option value="">—</option>
            <option value="true">{t("taskDetail.customFields.yes")}</option>
            <option value="false">{t("taskDetail.customFields.no")}</option>
          </select>
        );
      case "choice":
        return (
          <select aria-label={label} value={text} onChange={(e) => set(e.target.value)} className={inputClass}>
            <option value="">—</option>
            {(c.config.options ?? [])
              .filter((o) => !o.archived || o.id === text)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
          </select>
        );
      case "multi_choice": {
        const picked = Array.isArray(value) ? value : [];
        // Un fieldset con la sua legenda, mai dentro un'etichetta (F4).
        return (
          <fieldset aria-label={label} className="flex min-w-0 flex-col gap-1">
            <legend className="text-xs text-ink-muted">{c.label}</legend>
            {(c.config.options ?? [])
              .filter((o) => !o.archived || picked.includes(o.id))
              .map((o) => (
                <label key={o.id} className="flex items-center gap-2 text-sm text-ink compact:min-h-11">
                  <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => set(e.target.checked ? [...picked, o.id] : picked.filter((x) => x !== o.id))} />
                  {o.label}
                </label>
              ))}
          </fieldset>
        );
      }
      case "company":
        // Sviluppo prodotti, fetta 3 (D7, D8): le aziende vive col ruolo della SUA colonna, più quella che la cella ha già.
        return (
          <select aria-label={label} value={text} onChange={(e) => set(e.target.value)} className={inputClass}>
            <option value="">—</option>
            {companies.choices(c.config.role, savedCell(i, c.key)).map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        );
      case "person":
        return (
          <select aria-label={label} value={text} onChange={(e) => set(e.target.value)} className={inputClass}>
            <option value="">—</option>
            {/* Chi la cella ha già resta fra le scelte anche se non è più nel progetto (D1). */}
            {text && !members.some((m) => m.id === text) && <option value={text}>{nameOf(text)}</option>}
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        );
      default:
        return <input aria-label={label} value={text} maxLength={500} onChange={(e) => set(e.target.value)} className={inputClass} />;
    }
  };
  return (
    <form ref={formRef} onSubmit={(e) => void save(e)} className="flex flex-col gap-2 rounded-md bg-ink/4 p-2">
      <ol aria-label={t("taskDetail.customFields.table.rows", { field: field.label })} className="flex flex-col gap-2">
        {draft.map((r, i) => (
          <li key={r.local} aria-label={t("taskDetail.customFields.table.row", { n: i + 1 })} className="flex flex-col gap-2 rounded-md border border-rule p-2">
            <div className="grid grid-cols-2 gap-2 compact:grid-cols-1">
              {columns.map((c) =>
                c.type === "multi_choice" ? (
                  <div key={c.id} className="min-w-0">
                    {control(c, i, r.cells[c.key] ?? "")}
                  </div>
                ) : (
                  <label key={c.id} className="flex min-w-0 flex-col gap-1 text-xs text-ink-muted">
                    <span aria-hidden="true">{c.label}</span>
                    {control(c, i, r.cells[c.key] ?? "")}
                  </label>
                ),
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              <button type="button" className={`${ghostButton} compact:min-h-11`} aria-label={t("taskDetail.customFields.table.moveUp", { n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}>
                {t("taskDetail.customFields.table.up")}
              </button>
              <button type="button" className={`${ghostButton} compact:min-h-11`} aria-label={t("taskDetail.customFields.table.moveDown", { n: i + 1 })} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>
                {t("taskDetail.customFields.table.down")}
              </button>
              <button type="button" className={`${ghostButton} compact:min-h-11`} aria-label={t("taskDetail.customFields.table.remove", { n: i + 1 })} onClick={() => setDraft((all) => all.filter((_, j) => j !== i))}>
                {t("taskDetail.customFields.table.removeShort")}
              </button>
            </div>
          </li>
        ))}
      </ol>
      <button type="button" className={`${smallSecondary} self-start compact:min-h-11`} onClick={() => setDraft((all) => [...all, { local: `new-${next.current++}`, cells: {} }])}>
        {t("taskDetail.customFields.table.add")}
      </button>
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={smallSecondary} onClick={onCancel}>
          {t("taskDetail.customFields.cancel")}
        </button>
        <button type="submit" className={smallPrimary} disabled={saving}>
          {t("taskDetail.customFields.save")}
        </button>
      </div>
    </form>
  );
}

/** «3 rows» per la storia di una tabella (D6). */
export const rowsText = (t: T, v: string) => t("taskDetail.customFields.table.count", { count: Number(v) });
