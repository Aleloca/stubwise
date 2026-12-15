import { decimalsOf, isHttpUrl, parseDecimalInput } from "@stubwise/shared";
import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type {
  CustomField,
  CustomFieldDraftView,
  CustomFieldGroup,
  CustomFieldValue,
  CustomFieldValueView,
} from "../../data/model";
import {
  useCustomFields,
  useTaskFieldDrafts,
  useTaskFieldValues,
  useTaskFieldWrites,
} from "../../data/queries/projectSettings";
import type { Task } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { Section, ghostButton, smallPrimary, smallSecondary } from "./parts";

/**
 * I campi personalizzati della task (Wilco 1c, 14 dic 2026): un blocco per
 * gruppo del suo tipo di progetto, coi valori CONFERMATI. Chi ha
 * `tickets.edit` li modifica uno per volta; una bozza di Claude sta accanto al
 * valore, con le fonti, finché qualcuno non la conferma o la scarta. Le regole
 * le tiene il livello dati (la stessa `checkCustomFieldValue` di server e finto).
 */
export function CustomFieldsSection({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const { t } = useTranslation();
  const typed = task.type === "activity" && Boolean(task.taskTypeId);
  const defs = useCustomFields(task.projectId);
  const values = useTaskFieldValues(task.id, typed);
  const list = values.data?.ok ? values.data.values : [];
  const drafts = useTaskFieldDrafts(
    task.id,
    list.some((v) => v.draft !== null),
  );
  if (!typed) return null;
  // Caricamento ed errore si dicono (review della #217, K3): mai campi vuoti modificabili.
  if (defs.isPending) return null;
  const groups = defs.data?.ok
    ? defs.data.groups.filter(
        (g) => g.appliesTo === "task_type" && g.taskTypeId === task.taskTypeId && g.fields.length > 0,
      )
    : null;
  if (groups !== null && groups.length === 0) return null;
  const failed = groups === null || values.isError || (values.data !== undefined && !values.data.ok);
  if (failed || values.isPending) {
    return (
      <Section title={t("taskDetail.customFields.title")}>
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
          task={task}
          group={g}
          valueOf={valueOf}
          draftOf={draftOf}
          canEdit={canEdit}
          draftsFailed={drafts.isError || (drafts.data !== undefined && !drafts.data.ok)}
          retryDrafts={() => void drafts.refetch()}
        />
      ))}
    </>
  );
}

function GroupBlock({
  task,
  group,
  valueOf,
  draftOf,
  canEdit,
  draftsFailed,
  retryDrafts,
}: {
  task: Task;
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
  const writes = useTaskFieldWrites();
  const deciding = writes.confirm.isPending || writes.discard.isPending;
  const [error, setError] = useState<string | null>(null);
  const keysWithDraft = group.fields.filter((f) => draftOf.has(f.id)).map((f) => f.key);
  const confirmAll = async () => {
    setError(null);
    const r = await writes.confirm
      .mutateAsync({ taskId: task.id, keys: keysWithDraft })
      .catch(() => null);
    if (!r?.ok) setError(errorText(t, r));
  };
  return (
    <Section
      title={group.name}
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
            task={task}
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
type Writes = ReturnType<typeof useTaskFieldWrites>;

function errorText(
  t: T,
  r: { ok: false; error: string; reason?: string } | { ok: true } | null,
): string {
  if (!r) return t("taskDetail.customFields.errors.network");
  if (r.ok) return "";
  if (r.error === "forbidden") return t("taskDetail.customFields.errors.forbidden");
  return t(`taskDetail.customFields.errors.${r.reason ?? "invalid"}`, {
    defaultValue: t("taskDetail.customFields.errors.invalid"),
  });
}

/** Il valore come si legge: valuta e date nella lingua di chi guarda, le opzioni per etichetta. */
function display(t: T, lang: string, field: CustomField, value: CustomFieldValue | null): string {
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
    default:
      return String(value);
  }
}

function FieldRow({
  task,
  field,
  value,
  draft,
  canEdit,
  writes,
  draftsFailed,
  retryDrafts,
}: {
  task: Task;
  field: CustomField;
  value?: CustomFieldValueView;
  draft?: CustomFieldDraftView;
  canEdit: boolean;
  writes: Writes;
  draftsFailed: boolean;
  retryDrafts: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const current = value?.value ?? null;
  const shown = display(t, i18n.language, field, current);
  return (
    <li aria-label={field.label} data-field={field.key} className="flex flex-col gap-1">
      <div className="flex min-h-7 items-baseline gap-2">
        <span className="w-32 shrink-0 truncate text-sm text-ink-muted" title={field.label}>
          {field.label}
          {field.required && (
            <>
              <span aria-hidden="true"> *</span>
              <span className="sr-only"> ({t("taskDetail.customFields.required")})</span>
            </>
          )}
        </span>
        {!editing &&
          (field.type === "link" && typeof current === "string" && isHttpUrl(current) ? (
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
        {canEdit && !editing && (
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
      {editing && (
        <FieldEditor task={task} field={field} current={current} onDone={() => setEditing(false)} />
      )}
      {draft && <DraftNote task={task} field={field} draft={draft} canEdit={canEdit} writes={writes} />}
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
  task,
  field,
  current,
  onDone,
}: {
  task: Task;
  field: CustomField;
  current: CustomFieldValue | null;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const writes = useTaskFieldWrites();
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
    const r = await writes.set
      .mutateAsync({ taskId: task.id, values: [{ key: field.key, value }] })
      .catch(() => null);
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
  task,
  field,
  draft,
  canEdit,
  writes,
}: {
  task: Task;
  field: CustomField;
  draft: CustomFieldDraftView;
  canEdit: boolean;
  writes: Writes;
}) {
  const { t, i18n } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const run = async (which: "confirm" | "discard") => {
    setError(null);
    const r = await writes[which]
      .mutateAsync({ taskId: task.id, keys: [field.key] })
      .catch(() => null);
    if (!r?.ok) setError(errorText(t, r));
  };
  return (
    <div
      data-draft={field.key}
      className="ml-[8.5rem] flex flex-col gap-1 rounded-md border border-dashed border-rule-strong px-2.5 py-2 compact:ml-0"
    >
      <p className="text-sm text-ink">
        <span className="font-medium">{t("taskDetail.customFields.draft")}</span>{" "}
        {display(t, i18n.language, field, draft.value)}
        {draft.meta.estimate && (
          <span className="ml-2 rounded bg-ink/6 px-1.5 text-xs text-ink-muted">
            {t("taskDetail.customFields.estimate")}
          </span>
        )}
      </p>
      {draft.meta.note && (
        <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{draft.meta.note}</p>
      )}
      {draft.meta.sources.length > 0 && (
        <ul aria-label={t("taskDetail.customFields.sources")} className="flex flex-col gap-0.5">
          {draft.meta.sources.map((s) => (
            <li key={s.url} className="min-w-0 truncate text-sm">
              {/* Una fonte viene dal web (contenuto non fidato): un link solo se è http(s). */}
              {isHttpUrl(s.url) ? (
                <a
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-ink-muted underline"
                >
                  {s.title || s.url}
                </a>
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
