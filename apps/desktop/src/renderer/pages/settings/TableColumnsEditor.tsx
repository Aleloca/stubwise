import { CUSTOM_COLUMN_TYPES, PROJECT_COMPANY_ROLES, type CustomColumnType, type CustomFieldColumnInput, type ProjectCompanyRole } from "@stubwise/shared";
import { useId, useRef, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { CustomField } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { quietButton, secondaryButton } from "../tasks/controls";

// Le colonne di un campo «tabella» nelle impostazioni (Sviluppo prodotti, fetta 1e, 15 dic 2026;
// piano `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`, D4 e D10).
// Le regole sono quelle delle opzioni: le esistenti si mandano col loro id (e
// non cambiano tipo né chiave), le nuove senza; una esistente tolta si
// ARCHIVIA, e le sue celle restano salvate. Le opzioni di una colonna di
// scelta si scrivono una per riga: un'etichetta che c'era tiene il suo id.

const ACTION = `${quietButton} compact:min-h-11`;

export type ColumnDraft = {
  local: string;
  id?: string;
  label: string;
  type: CustomColumnType;
  decimals: number;
  /** Una colonna «azienda» (Sviluppo prodotti, fetta 3): il ruolo delle aziende ammesse, o "" per tutte. */
  role: ProjectCompanyRole | "";
  /** Le opzioni di una scelta, una per riga. */
  options: string;
  /** Le opzioni di prima (per tenere gli id per etichetta). */
  known: { id: string; label: string; archived: boolean }[];
};

/** Le colonne vive di un campo, da modificare. */
export function columnDraftsOf(field: CustomField | undefined): ColumnDraft[] {
  return (field?.config.columns ?? [])
    .filter((c) => !c.archived)
    .map((c) => ({
      local: c.id,
      id: c.id,
      label: c.label,
      type: c.type,
      decimals: c.config.decimals ?? 0,
      role: c.config.role ?? "",
      options: (c.config.options ?? []).filter((o) => !o.archived).map((o) => o.label).join("\n"),
      known: c.config.options ?? [],
    }));
}

/** Le colonne da mandare al server (o al finto): la config del loro tipo. */
export function columnInputsOf(columns: ColumnDraft[]): CustomFieldColumnInput[] {
  return columns.map((c) => {
    const choice = c.type === "choice" || c.type === "multi_choice";
    const labels = [...new Set(c.options.split("\n").map((l) => l.trim()).filter(Boolean))];
    const options = labels.map((label) => {
      const was = c.known.find((o) => !o.archived && o.label === label);
      return was ? { id: was.id, label } : { label };
    });
    const config = choice
      ? { options }
      : c.type === "number"
        ? { decimals: c.decimals }
        : c.type === "company"
          ? { role: c.role || null }
          : undefined;
    return { ...(c.id ? { id: c.id } : {}), label: c.label.trim(), type: c.type, ...(config ? { config } : {}) };
  });
}

/**
 * I problemi delle colonne che si vedono prima di salvare (review della #219,
 * F6 e R2), per colonna: un'etichetta già usata da un'altra (senza maiuscole
 * né spazi in fondo); una colonna a scelta NUOVA senza opzioni. Il secondo è
 * più severo del server, che la accetta: qui serve a non creare una scelta
 * che non si può scegliere. Una colonna esistente senza opzioni vive (tutte
 * archiviate) si salva.
 */
export type ColumnProblem = "duplicate" | "noOptions";
export function columnProblems(columns: ColumnDraft[]): Map<string, ColumnProblem> {
  const out = new Map<string, ColumnProblem>();
  const seen = new Set<string>();
  for (const c of columns) {
    const label = c.label.trim().toLowerCase();
    if (label && seen.has(label)) out.set(c.local, "duplicate");
    else if (!c.id && (c.type === "choice" || c.type === "multi_choice") && !c.options.split("\n").some((l) => l.trim())) out.set(c.local, "noOptions");
    if (label) seen.add(label);
  }
  return out;
}

export function TableColumnsEditor({
  columns,
  setColumns,
  problems = new Map(),
}: {
  columns: ColumnDraft[];
  setColumns: Dispatch<SetStateAction<ColumnDraft[]>>;
  problems?: Map<string, ColumnProblem>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const next = useRef(0);
  const update = (i: number, patch: Partial<ColumnDraft>) => setColumns((all) => all.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const move = (i: number, delta: -1 | 1) =>
    setColumns((all) => {
      const j = i + delta;
      if (j < 0 || j >= all.length) return all;
      const out = [...all];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium text-ink">{t("customFields.fieldDialog.columns")}</legend>
      {columns.map((c, i) => {
        const name = c.label || String(i + 1);
        return (
          <div key={c.local} data-column={c.id ?? c.local} className="flex flex-col gap-2 rounded-md border border-rule p-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={t("customFields.fieldDialog.column", { n: i + 1 })}
                value={c.label}
                maxLength={80}
                onChange={(e) => update(i, { label: e.target.value })}
                className={`${inputClass} min-w-0 flex-1`}
              />
              <select
                aria-label={t("customFields.fieldDialog.columnType", { n: i + 1 })}
                value={c.type}
                // Il tipo di una colonna che esiste non cambia.
                disabled={Boolean(c.id)}
                onChange={(e) => update(i, { type: e.target.value as CustomColumnType })}
                className={inputClass}
              >
                {CUSTOM_COLUMN_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {t(`customFields.types.${x}`)}
                  </option>
                ))}
              </select>
            </div>
            {c.type === "number" && (
              <select
                aria-label={t("customFields.fieldDialog.columnDecimals", { n: i + 1 })}
                value={c.decimals}
                onChange={(e) => update(i, { decimals: Number(e.target.value) })}
                className={`${inputClass} self-start`}
              >
                {[0, 1, 2, 3, 4].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            {c.type === "company" && (
              // Un'etichetta visibile (review della #221, D13); il nome accessibile dice anche la colonna.
              <label className="flex flex-col gap-1 self-start text-xs text-ink-muted">
                <span aria-hidden="true">{t("customFields.fieldDialog.role")}</span>
                <select
                  aria-label={t("customFields.fieldDialog.columnRole", { label: name })}
                  value={c.role}
                  onChange={(e) => update(i, { role: e.target.value as ProjectCompanyRole | "" })}
                  className={inputClass}
                >
                  <option value="">{t("customFields.fieldDialog.anyCompany")}</option>
                  {PROJECT_COMPANY_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {t(`clients.roles.${r}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(c.type === "choice" || c.type === "multi_choice") && (
              <textarea
                id={`${id}-options-${i}`}
                aria-label={t("customFields.fieldDialog.columnOptions", { label: name })}
                rows={3}
                value={c.options}
                onChange={(e) => update(i, { options: e.target.value })}
                className={inputClass}
              />
            )}
            {problems.has(c.local) && (
              <p role="alert" className="text-sm text-critical">
                {t(`customFields.fieldDialog.columnProblem.${problems.get(c.local)}`)}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-1">
              <button type="button" className={ACTION} aria-label={t("customFields.fieldDialog.moveColumnUp", { label: name })} disabled={i === 0} onClick={() => move(i, -1)}>
                {t("customFields.moveUp")}
              </button>
              <button type="button" className={ACTION} aria-label={t("customFields.fieldDialog.moveColumnDown", { label: name })} disabled={i === columns.length - 1} onClick={() => move(i, 1)}>
                {t("customFields.moveDown")}
              </button>
              <button
                type="button"
                className={ACTION}
                aria-label={t(c.id ? "customFields.fieldDialog.archiveColumn" : "customFields.fieldDialog.removeColumn", { label: name })}
                onClick={() => setColumns((all) => all.filter((_, j) => j !== i))}
              >
                {t(c.id ? "customFields.archive" : "customFields.fieldDialog.remove")}
              </button>
            </div>
          </div>
        );
      })}
      {columns.some((c) => c.id) && <p className="text-xs text-ink-muted">{t("customFields.fieldDialog.archiveColumnHint")}</p>}
      <button
        type="button"
        className={`${secondaryButton} self-start compact:min-h-11`}
        onClick={() => setColumns((all) => [...all, { local: `new-${next.current++}`, label: "", type: "text", decimals: 0, role: "", options: "", known: [] }])}
      >
        {t("customFields.fieldDialog.addColumn")}
      </button>
    </fieldset>
  );
}
