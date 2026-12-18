import { decimalsOf, isHttpUrl, parseDecimalInput } from "@stubwise/shared";
import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { isHiddenId } from "../../data/access/hiddenId";
import type {
  CustomField,
  CustomFieldDraftView,
  CustomFieldGroup,
  CustomFieldValue,
  CustomFieldValueEntry,
  CustomFieldValueView,
} from "../../data/model";
import { usePeople } from "../../data/queries";
import {
  useCustomFields,
  useMilestoneFieldDrafts,
  useMilestoneFieldValues,
  useMilestoneFieldWrites,
  useTaskFieldDrafts,
  useTaskFieldValues,
  useTaskFieldWrites,
} from "../../data/queries/projectSettings";
import type { Milestone, Task } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { personName } from "../../tasks-ui/PersonChip";
import { useProjectMembers } from "../tasks/pickers";
import { Section, ghostButton, smallPrimary, smallSecondary } from "./parts";
import { TableEditor, TableView, hasHiddenPerson, rowsText } from "./TableField";
import { useCompanies } from "./companyField";

/** Di chi sono i campi (Sviluppo prodotti, fetta 1d): una task o un traguardo, nel suo progetto (1e: le persone da scegliere). */
type FieldTarget = { kind: "task" | "milestone"; id: string; projectId: string };

type Result = { ok: false; error: string; reason?: string } | { ok: true };
type Write<A> = { isPending: boolean; run: (arg: A) => Promise<Result> };
type Writes = {
  set: Write<CustomFieldValueEntry[]>;
  confirm: Write<string[]>;
  discard: Write<string[]>;
};

/** Le scritture del bersaglio, con la stessa forma per task e traguardi (gli hook si chiamano sempre tutti e due). */
function useTargetWrites(target: FieldTarget): Writes {
  const task = useTaskFieldWrites();
  const milestone = useMilestoneFieldWrites();
  if (target.kind === "task") {
    return {
      set: { isPending: task.set.isPending, run: (values) => task.set.mutateAsync({ taskId: target.id, values }) },
      confirm: { isPending: task.confirm.isPending, run: (keys) => task.confirm.mutateAsync({ taskId: target.id, keys }) },
      discard: { isPending: task.discard.isPending, run: (keys) => task.discard.mutateAsync({ taskId: target.id, keys }) },
    };
  }
  return {
    set: { isPending: milestone.set.isPending, run: (values) => milestone.set.mutateAsync({ milestoneId: target.id, values }) },
    confirm: { isPending: milestone.confirm.isPending, run: (keys) => milestone.confirm.mutateAsync({ milestoneId: target.id, keys }) },
    discard: { isPending: milestone.discard.isPending, run: (keys) => milestone.discard.mutateAsync({ milestoneId: target.id, keys }) },
  };
}

type ValuesQuery = ReturnType<typeof useTaskFieldValues>;
type DraftsQuery = ReturnType<typeof useTaskFieldDrafts>;

/**
 * I campi personalizzati della task (Sviluppo prodotti, fetta 1c, 14 dic 2026): un blocco per
 * gruppo del suo tipo di progetto, coi valori CONFERMATI. Chi ha
 * `tickets.edit` li modifica uno per volta; una bozza di Claude sta accanto al
 * valore, con le fonti, finché qualcuno non la conferma o la scarta. Le regole
 * le tiene il livello dati (la stessa `checkCustomFieldValue` di server e finto).
 */
export function CustomFieldsSection({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const typed = task.type === "activity" && Boolean(task.taskTypeId);
  const defs = useCustomFields(task.projectId);
  const values = useTaskFieldValues(task.id, typed);
  const list = values.data?.ok ? values.data.values : [];
  const drafts = useTaskFieldDrafts(
    task.id,
    list.some((v) => v.draft !== null),
  );
  if (!typed) return null;
  return (
    <FieldsBody
      target={{ kind: "task", id: task.id, projectId: task.projectId }}
      defs={defs}
      appliesTo={(g) => g.appliesTo === "task_type" && g.taskTypeId === task.taskTypeId}
      values={values}
      drafts={drafts}
      canEdit={canEdit}
    />
  );
}

/**
 * I campi personalizzati del traguardo (Sviluppo prodotti, fetta 1d, 15 dic 2026): i gruppi dei
 * traguardi del progetto, con le stesse regole della task. Senza gruppi non
 * compare.
 */
export function MilestoneFieldsSection({ milestone, canEdit }: { milestone: Pick<Milestone, "id" | "projectId">; canEdit: boolean }) {
  // Sotto l'h1 della pagina del traguardo i titoli dei gruppi sono h2 (review della #218, K8).
  const defs = useCustomFields(milestone.projectId);
  const values = useMilestoneFieldValues(milestone.id);
  const list = values.data?.ok ? values.data.values : [];
  const drafts = useMilestoneFieldDrafts(
    milestone.id,
    list.some((v) => v.draft !== null),
  );
  return (
    <FieldsBody
      target={{ kind: "milestone", id: milestone.id, projectId: milestone.projectId }}
      defs={defs}
      appliesTo={(g) => g.appliesTo === "milestone"}
      values={values}
      drafts={drafts}
      canEdit={canEdit}
      level={2}
    />
  );
}

function FieldsBody({
  target,
  defs,
  appliesTo,
  values,
  drafts,
  canEdit,
  level = 3,
}: {
  target: FieldTarget;
  level?: 2 | 3;
  defs: ReturnType<typeof useCustomFields>;
  appliesTo: (g: CustomFieldGroup) => boolean;
  values: ValuesQuery;
  drafts: DraftsQuery;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const list = values.data?.ok ? values.data.values : [];
  // Caricamento ed errore si dicono (review della #217, K3): mai campi vuoti modificabili.
  if (defs.isPending) return null;
  const groups = defs.data?.ok ? defs.data.groups.filter((g) => appliesTo(g) && g.fields.length > 0) : null;
  if (groups !== null && groups.length === 0) return null;
  const failed = groups === null || values.isError || (values.data !== undefined && !values.data.ok);
  if (failed || values.isPending) {
    return (
      <Section title={t("taskDetail.customFields.title")} level={level}>
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-critical">
            {t("taskDetail.customFields.loadError")}
            <button
              type="button"
              className={ghostButton}
              onClick={() => void Promise.all([defs.refetch(), values.refetch()])}
            >
              {t("taskDetail.customFields.retry")}
            </button>
          </div>
        ) : (
          <p className="text-sm text-ink-faint">{t("taskDetail.customFields.loading")}</p>
        )}
      </Section>
    );
  }
  const valueOf = new Map(list.map((v) => [v.fieldId, v]));
  // Solo le bozze che la vista dice vive (review della #217, K11): una lettura delle bozze più vecchia non le rimette.
  const withDraft = new Set(list.filter((v) => v.draft !== null).map((v) => v.fieldId));
  const draftOf = new Map(
    (drafts.data?.ok ? drafts.data.drafts : []).filter((d) => withDraft.has(d.fieldId)).map((d) => [d.fieldId, d]),
  );
  return (
    <>
      {groups.map((g) => (
        <GroupBlock
          key={g.id}
          target={target}
          group={g}
          valueOf={valueOf}
          draftOf={draftOf}
          canEdit={canEdit}
          draftsFailed={drafts.isError || (drafts.data !== undefined && !drafts.data.ok)}
          retryDrafts={() => void drafts.refetch()}
          level={level}
        />
      ))}
    </>
  );
}

function GroupBlock({
  target,
  group,
  valueOf,
  draftOf,
  canEdit,
  draftsFailed,
  retryDrafts,
  level,
}: {
  target: FieldTarget;
  level: 2 | 3;
  group: CustomFieldGroup;
  valueOf: Map<string, CustomFieldValueView>;
  draftOf: Map<string, CustomFieldDraftView>;
  canEdit: boolean;
  draftsFailed: boolean;
  retryDrafts: () => void;
}) {
  const { t } = useTranslation();
  // UNA istanza delle scritture per il gruppo, passata alle bozze (review della #217, N2): Conferma,
  // Scarta e «Conferma tutte» si fermano insieme mentre una delle tre è in corso.
  const writes = useTargetWrites(target);
  const deciding = writes.confirm.isPending || writes.discard.isPending;
  const [error, setError] = useState<string | null>(null);
  const keysWithDraft = group.fields.filter((f) => draftOf.has(f.id)).map((f) => f.key);
  const confirmAll = async () => {
    setError(null);
    const r = await writes.confirm.run(keysWithDraft).catch(() => null);
    if (!r?.ok) setError(errorText(t, r));
  };
  return (
    <Section
      title={group.name}
      level={level}
      action={
        canEdit && keysWithDraft.length > 1 ? (
          <button
            type="button"
            className={ghostButton}
            disabled={deciding}
            onClick={() => void confirmAll()}
          >
            {t("taskDetail.customFields.confirmAll")}
          </button>
        ) : undefined
      }
    >
      <ul aria-label={group.name} className="flex flex-col gap-2">
        {group.fields.map((f) => (
          <FieldRow
            key={f.id}
            target={target}
            field={f}
            value={valueOf.get(f.id)}
            draft={draftOf.get(f.id)}
            canEdit={canEdit}
            writes={writes}
            draftsFailed={draftsFailed}
            retryDrafts={retryDrafts}
          />
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
    </Section>
  );
}

type T = (key: string, opts?: Record<string, unknown>) => string;

/**
 * Il nome di una persona di un campo (Sviluppo prodotti, fetta 1e): «Someone» per un segnaposto
 * (chi guarda non la conosce, D2), «(deactivated)» accanto a una disattivata.
 */
export function usePersonLabel(): (personId: string) => string {
  const { t } = useTranslation();
  const query = usePeople();
  const people = query.data;
  return (personId) => {
    if (isHiddenId(personId)) return t("taskDetail.customFields.someone");
    // Mentre le persone caricano, niente nome (review della #219, F8); se la lettura è
    // fallita, «Someone» (R3): mai un vuoto per sempre.
    if (!people) return query.isPending ? "" : t("taskDetail.customFields.someone");
    const p = people?.find((x) => x.id === personId);
    return p ? personName(t, p) : t("taskDetail.customFields.someone");
  };
}

/**
 * Un valore di un campo personalizzato nella storia (task e traguardo): sì/no
 * tradotti, una persona col suo nome, una tabella col numero delle righe (1e, D6).
 */
export function customChangeText(t: T, fieldType: string | undefined, v: string, nameOf: (personId: string) => string): string {
  if (fieldType === "boolean" && (v === "true" || v === "false")) return t(v === "true" ? "taskDetail.customFields.yes" : "taskDetail.customFields.no");
  if (fieldType === "person") return nameOf(v);
  // Un'azienda (Sviluppo prodotti, fetta 3) arriva già col suo nome: la risolve chi scrive la storia (server e finto, B3).
  if (fieldType === "table") return rowsText(t, v);
  return v;
}

function errorText(t: T, r: Result | null): string {
  if (!r) return t("taskDetail.customFields.errors.network");
  if (r.ok) return "";
  if (r.error === "forbidden") return t("taskDetail.customFields.errors.forbidden");
  return t(`taskDetail.customFields.errors.${r.reason ?? "invalid"}`, {
    defaultValue: t("taskDetail.customFields.errors.invalid"),
  });
}

/** Il valore come si legge: valuta e date nella lingua di chi guarda, le opzioni per etichetta, una persona per nome. */
function display(
  t: T,
  lang: string,
  field: Pick<CustomField, "type" | "config">,
  value: CustomFieldValue | null,
  nameOf: (personId: string) => string,
  companyName: (companyId: string) => string,
): string {
  if (value === null) return "—";
  const option = (id: string) => {
    const o = field.config.options?.find((x) => x.id === id);
    if (!o) return id;
    return o.archived ? t("taskDetail.customFields.archivedOption", { label: o.label }) : o.label;
  };
  switch (field.type) {
    case "currency":
      return new Intl.NumberFormat(lang, {
        style: "currency",
        currency: field.config.currency ?? "EUR",
      }).format(value as number);
    case "number":
      // Mai meno decimali del valore (review della #217, K5): la vista non arrotonda.
      return new Intl.NumberFormat(lang, {
        maximumFractionDigits: Math.max(field.config.decimals ?? 0, decimalsOf(value as number)),
      }).format(value as number);
    case "date":
      return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeZone: "UTC" }).format(
        new Date(`${value as string}T00:00:00Z`),
      );
    case "boolean":
      return t(value ? "taskDetail.customFields.yes" : "taskDetail.customFields.no");
    case "choice":
      return option(value as string);
    case "multi_choice":
      return (value as string[]).map(option).join(", ");
    case "person":
      return nameOf(value as string);
    case "company":
      return companyName(value as string);
    default:
      return String(value);
  }
}

function FieldRow({
  target,
  field,
  value,
  draft,
  canEdit,
  writes,
  draftsFailed,
  retryDrafts,
}: {
  target: FieldTarget;
  field: CustomField;
  value?: CustomFieldValueView;
  draft?: CustomFieldDraftView;
  canEdit: boolean;
  writes: Writes;
  draftsFailed: boolean;
  retryDrafts: () => void;
}) {
  const { t, i18n } = useTranslation();
  const nameOf = usePersonLabel();
  const companies = useCompanies(target.projectId);
  const [editing, setEditing] = useState(false);
  const current = value?.value ?? null;
  const show = (f: Pick<CustomField, "type" | "config">, v: CustomFieldValue | null) => display(t, i18n.language, f, v, nameOf, companies.label);
  const shown = show(field, current);
  const table = field.type === "table";
  const rows = value?.rows ?? null;
  // Una cella con una persona che chi guarda non conosce: la tabella non si riscrive (D3).
  const locked = table && hasHiddenPerson(field, rows);
  return (
    <li aria-label={field.label} data-field={field.key} className="flex flex-col gap-1">
      {/* Dal telefono un campo tabella va in colonna: l'etichetta sopra, la tabella a tutta larghezza (F3). */}
      <div data-field-head className={`flex min-h-7 items-baseline gap-2 ${table ? "compact:flex-col compact:items-stretch" : ""}`}>
        <span className={`w-32 shrink-0 truncate text-sm text-ink-muted ${table ? "compact:w-auto" : ""}`} title={field.label}>
          {field.label}
          {field.required && (
            <>
              <span aria-hidden="true"> *</span>
              <span className="sr-only"> ({t("taskDetail.customFields.required")})</span>
            </>
          )}
        </span>
        {!editing &&
          (table ? (
            <TableView field={field} rows={rows} show={show} caption={field.label} />
          ) : field.type === "link" && typeof current === "string" && isHttpUrl(current) ? (
            <a
              href={current}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 flex-1 truncate text-sm text-ink underline"
            >
              {current}
            </a>
          ) : (
            <span
              className={`min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere] ${field.type === "long_text" ? "whitespace-pre-wrap" : ""}`}
            >
              {shown}
            </span>
          ))}
        {canEdit && !editing && !locked && (
          <button
            type="button"
            className={ghostButton}
            aria-label={t("taskDetail.customFields.editLabel", { field: field.label })}
            onClick={() => setEditing(true)}
          >
            {t("taskDetail.customFields.edit")}
          </button>
        )}
      </div>
      {canEdit && locked && <p className="text-xs text-ink-muted">{t("taskDetail.customFields.table.hiddenPerson")}</p>}
      {editing && table && <TableFieldEditor target={target} field={field} rows={rows} onDone={() => setEditing(false)} />}
      {editing && !table && (
        <FieldEditor target={target} field={field} current={current} onDone={() => setEditing(false)} />
      )}
      {draft && <DraftNote field={field} draft={draft} canEdit={canEdit} writes={writes} companyName={companies.label} />}
      {/* La vista dice che c'è una bozza ma la sua lettura è fallita (review della #217, K3). */}
      {!draft && value?.draft && draftsFailed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-critical">
          {t("taskDetail.customFields.draftLoadError")}
          <button type="button" className={ghostButton} onClick={retryDrafts}>
            {t("taskDetail.customFields.retry")}
          </button>
        </p>
      )}
    </li>
  );
}

/** L'editor di una tabella: si salva tutta, con `rows` (D4, scelta B; D7). */
function TableFieldEditor({ target, field, rows, onDone }: { target: FieldTarget; field: CustomField; rows: CustomFieldValueView["rows"]; onDone: () => void }) {
  const { t } = useTranslation();
  const writes = useTargetWrites(target);
  const members = (useProjectMembers(target.projectId) ?? []).filter((p) => !p.isClaude);
  const nameOf = usePersonLabel();
  const companies = useCompanies(target.projectId);
  return (
    <TableEditor
      field={field}
      rows={rows}
      members={members}
      nameOf={nameOf}
      companies={companies}
      saving={writes.set.isPending}
      onCancel={onDone}
      onSave={async (next) => {
        const r = await writes.set.run([{ key: field.key, rows: next }]).catch(() => null);
        if (r?.ok) {
          onDone();
          return null;
        }
        return errorText(t, r);
      }}
    />
  );
}

/** Il testo dell'editor per un valore. */
const toText = (v: CustomFieldValue | null): string =>
  v === null ? "" : Array.isArray(v) ? "" : String(v);

/**
 * Il valore dal testo dell'editor (review della #217, K2): `null` toglie il
 * valore SOLO se il campo è davvero vuoto; un numero si legge col punto o la
 * virgola (`parseDecimalInput`); un numero o una data che non si leggono sono
 * `invalid`, e non si manda niente.
 */
function fromText(field: CustomField, text: string, badInput: boolean): CustomFieldValue | null | "invalid" {
  if (badInput) return "invalid";
  if (text.trim() === "") return null;
  if (field.type === "number" || field.type === "currency") return parseDecimalInput(text) ?? "invalid";
  if (field.type === "boolean") return text === "true";
  return text;
}

function FieldEditor({
  target,
  field,
  current,
  onDone,
}: {
  target: FieldTarget;
  field: CustomField;
  current: CustomFieldValue | null;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const writes = useTargetWrites(target);
  const nameOf = usePersonLabel();
  const companies = useCompanies(target.projectId);
  // Le persone del progetto (D1): niente Claude, niente disattivati.
  const members = (useProjectMembers(target.projectId) ?? []).filter((p) => !p.isClaude);
  const [text, setText] = useState(toText(current));
  const [picked, setPicked] = useState<string[]>(Array.isArray(current) ? current : []);
  const [error, setError] = useState<string | null>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const options = (field.config.options ?? []).filter(
    (o) => !o.archived || (Array.isArray(current) ? current.includes(o.id) : current === o.id),
  );
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const value =
      field.type === "multi_choice"
        ? picked.length
          ? picked
          : null
        : fromText(field, text, dateRef.current?.validity.badInput ?? false);
    if (value === "invalid") {
      setError(t("taskDetail.customFields.errors.invalid_value"));
      return;
    }
    // Niente di cambiato: niente da scrivere (e un segnaposto non torna al server, D3).
    if (JSON.stringify(value) === JSON.stringify(current)) return onDone();
    const r = await writes.set.run([{ key: field.key, value }]).catch(() => null);
    if (r?.ok) onDone();
    else setError(errorText(t, r));
  };
  const label = t("taskDetail.customFields.valueOf", { field: field.label });
  const control = (() => {
    switch (field.type) {
      case "long_text":
        return (
          <textarea
            id={id}
            data-autofocus
            aria-label={label}
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        );
      case "number":
      case "currency":
        return (
          <input
            id={id}
            aria-label={label}
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        );
      case "date":
        return (
          <input
            ref={dateRef}
            id={id}
            aria-label={label}
            type="date"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        );
      case "link":
        return (
          <input
            id={id}
            aria-label={label}
            type="url"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        );
      case "boolean":
        return (
          <select
            id={id}
            aria-label={label}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          >
            <option value="">—</option>
            <option value="true">{t("taskDetail.customFields.yes")}</option>
            <option value="false">{t("taskDetail.customFields.no")}</option>
          </select>
        );
      case "choice":
        return (
          <select
            id={id}
            aria-label={label}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          >
            <option value="">—</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.archived
                  ? t("taskDetail.customFields.archivedOption", { label: o.label })
                  : o.label}
              </option>
            ))}
          </select>
        );
      case "person":
        return (
          <select id={id} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} className={inputClass}>
            <option value="">—</option>
            {/* Chi il campo ha già resta fra le scelte (D1); un segnaposto si sceglie solo per tenerlo, e si cambia. */}
            {text && !members.some((m) => m.id === text) && <option value={text}>{nameOf(text)}</option>}
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        );
      case "company":
        // Sviluppo prodotti, fetta 3 (D7): le aziende vive col ruolo del campo, più quella che il valore ha già.
        return (
          <select id={id} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} className={inputClass}>
            <option value="">—</option>
            {companies.choices(field.config.role, typeof current === "string" ? current : null).map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        );
      case "multi_choice":
        return (
          <fieldset aria-label={label} className="flex flex-col gap-1">
            {options.map((o) => (
              <label key={o.id} className="flex items-center gap-2 text-sm text-ink compact:min-h-11">
                <input
                  type="checkbox"
                  checked={picked.includes(o.id)}
                  onChange={(e) =>
                    setPicked((p) =>
                      e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id),
                    )
                  }
                />
                {o.archived
                  ? t("taskDetail.customFields.archivedOption", { label: o.label })
                  : o.label}
              </label>
            ))}
          </fieldset>
        );
      default:
        return (
          <input
            id={id}
            aria-label={label}
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        );
    }
  })();
  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-2 rounded-md bg-ink/4 p-2">
      {control}
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={smallSecondary} onClick={onDone}>
          {t("taskDetail.customFields.cancel")}
        </button>
        <button type="submit" className={smallPrimary} disabled={writes.set.isPending}>
          {t("taskDetail.customFields.save")}
        </button>
      </div>
    </form>
  );
}

/** La bozza di Claude accanto al valore: il valore proposto, le fonti, la stima; Conferma / Scarta. */
function DraftNote({
  field,
  draft,
  canEdit,
  writes,
  companyName,
}: {
  field: CustomField;
  draft: CustomFieldDraftView;
  canEdit: boolean;
  writes: Writes;
  companyName: (companyId: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const nameOf = usePersonLabel();
  const show = (f: Pick<CustomField, "type" | "config">, v: CustomFieldValue | null) => display(t, i18n.language, f, v, nameOf, companyName);
  const [error, setError] = useState<string | null>(null);
  const run = async (which: "confirm" | "discard") => {
    setError(null);
    const r = await writes[which].run([field.key]).catch(() => null);
    if (!r?.ok) setError(errorText(t, r));
  };
  return (
    <div
      data-draft={field.key}
      className="ml-[8.5rem] flex flex-col gap-1 rounded-md border border-dashed border-rule-strong px-2.5 py-2 compact:ml-0"
    >
      <p className="text-sm text-ink">
        <span className="font-medium">{t("taskDetail.customFields.draft")}</span>{" "}
        {field.type === "table" ? t("taskDetail.customFields.table.count", { count: draft.rows?.length ?? 0 }) : show(field, draft.value)}
        {draft.meta.estimate && (
          <span className="ml-2 rounded bg-ink/6 px-1.5 text-xs text-ink-muted">
            {t("taskDetail.customFields.estimate")}
          </span>
        )}
      </p>
      {field.type === "table" && <TableView field={field} rows={draft.rows} show={show} caption={t("taskDetail.customFields.table.draftCaption", { field: field.label })} />}
      {draft.meta.note && (
        <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{draft.meta.note}</p>
      )}
      {draft.meta.sources.length > 0 && (
        <ul aria-label={t("taskDetail.customFields.sources")} className="flex flex-col gap-0.5">
          {draft.meta.sources.map((s) => (
            <li key={s.url} className="min-w-0 truncate text-sm">
              {/* Una fonte viene dal web (contenuto non fidato): un link solo se è http(s), e il
                  testo del link è il DOMINIO vero dell'URL (fetta 4b): il titolo, che viene da
                  fuori, non può far credere a un altro sito; resta accanto, come testo. */}
              {isHttpUrl(s.url) ? (
                <>
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-ink-muted underline">
                    {domainOf(s.url)}
                  </a>
                  {s.title && <span className="ml-1.5 text-ink-faint">{s.title}</span>}
                </>
              ) : (
                <span className="text-ink-muted">{s.title || s.url}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={smallPrimary}
            disabled={writes.confirm.isPending || writes.discard.isPending}
            aria-label={t("taskDetail.customFields.confirmLabel", { field: field.label })}
            onClick={() => void run("confirm")}
          >
            {t("taskDetail.customFields.confirm")}
          </button>
          <button
            type="button"
            className={smallSecondary}
            disabled={writes.confirm.isPending || writes.discard.isPending}
            aria-label={t("taskDetail.customFields.discardLabel", { field: field.label })}
            onClick={() => void run("discard")}
          >
            {t("taskDetail.customFields.discard")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Il dominio di una fonte (senza «www.»), o l'URL se non si legge. */
function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
