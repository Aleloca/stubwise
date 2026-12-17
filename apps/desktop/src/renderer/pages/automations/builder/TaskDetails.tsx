import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { availableFields, visitSteps, type DataField, type DateRule, type FieldInit, type Step } from "@stubwise/shared";
import { useBuilder, type BuilderState } from "./context";
import { Field, Note, Section, selectClass, smallInput } from "./controls";
import { tokenLabel } from "./DataText";
import { PersonPicker, useFieldProblem, type KindProps } from "./stepFields";

// Sviluppo prodotti, fetta 4.1 (D2, D5, D6, D8): i dettagli di «Crea task» — il nome dei dati
// che il passo scrive, il tipo, l'azienda, il traguardo e il padre da un
// dato, i bloccanti, le date relative e i valori iniziali dei campi. Tipo,
// azienda fissa e valori solo in un'automazione di progetto e col progetto
// del passo `own` (`project_only`, review D3). Un valore salvato che non c'è
// più si vede «non più disponibile» e si toglie (review D4).

type CreateTask = Extract<Step, { kind: "createTask" }>;

/**
 * I dati per provenienza (review D10), non per forma della chiave: l'id della
 * task dell'inizio e di un «crea task» con un nome; il traguardo dell'inizio,
 * della task dell'inizio e di quei passi; l'azienda della task dell'inizio e i
 * campi «azienda».
 */
export function keysByOrigin(b: BuilderState, available: DataField[]) {
  const names: string[] = [];
  visitSteps(b.flow.steps, (s) => {
    if ((s.kind === "createTask" || s.kind === "findTask") && s.as) names.push(s.as.trim());
  });
  const here = new Set(available.map((f) => f.key));
  const keep = (keys: string[]) => available.filter((f) => keys.includes(f.key) && here.has(f.key));
  const companyFields = Object.entries(b.projectRefs.dataFields)
    .filter(([, f]) => f.type === "company")
    .map(([k]) => k);
  return {
    tasks: keep(["task.id", ...names.map((n) => `${n}.id`)]),
    milestones: keep(["traguardo.id", "task.traguardo.id", ...names.map((n) => `${n}.traguardo.id`)]),
    companies: keep(["task.azienda.id", ...companyFields]),
    dates: available.filter((f) => f.type === "date"),
  };
}

export function TaskDetails({ step, path, set, problems }: KindProps<"createTask">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const nameId = useId();
  const nameProblem = useFieldProblem(problems, "as");
  const projectProblem = useFieldProblem(problems, "project");
  // Review D3: tipo, aziende fisse e valori solo nel progetto dell'automazione.
  const own = b.automation.projectId !== null && step.project.mode === "own";
  const data = availableFields(b.flow, path, b.sources, b.customFields);
  const label = (key: string) => tokenLabel(b.flow, key, b.labels);
  const keys = keysByOrigin(b, data);
  const typeFields = step.taskTypeId ? b.projectRefs.fieldsByType[step.taskTypeId] : undefined;
  const fields = (typeFields ?? []).filter((f) => f.type !== "table");
  const company = step.clientId ? `id:${step.clientId}` : step.clientKey ? `ref:${step.clientKey}` : "";
  const gone = t("automations.builder.panel.rich.gone");
  const goneOption = (value: string | null | undefined, known: boolean) =>
    value && !known ? <option value={value}>{gone}</option> : null;

  const keyOptions = (list: DataField[]) =>
    list.map((f) => (
      <option key={f.key} value={f.key}>
        {label(f.key)}
      </option>
    ));

  return (
    <Section title={t("automations.builder.panel.rich.title")}>
      <Field label={t("automations.builder.panel.rich.name")} htmlFor={nameId} note={t("automations.builder.panel.rich.nameNote")}>
        <input
          id={nameId}
          className={smallInput}
          aria-describedby={nameProblem.describedBy}
          aria-invalid={nameProblem.invalid || undefined}
          value={step.as ?? ""}
          placeholder={t("automations.builder.panel.rich.namePlaceholder")}
          onChange={(e) => set({ as: e.target.value || null })}
        />
        {nameProblem.error}
      </Field>

      {own && (
        <Field label={t("automations.builder.panel.rich.taskType")}>
          <select
            aria-label={t("automations.builder.panel.rich.taskType")}
            className={selectClass}
            value={step.taskTypeId ?? ""}
            onChange={(e) => set({ taskTypeId: e.target.value || null, fields: [] })}
          >
            <option value="">{t("automations.builder.panel.rich.noTaskType")}</option>
            {goneOption(step.taskTypeId, b.projectRefs.taskTypes.some((x) => x.id === step.taskTypeId))}
            {b.projectRefs.taskTypes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {projectProblem.error}

      <Field label={t("automations.builder.panel.rich.company")}>
        <select
          aria-label={t("automations.builder.panel.rich.company")}
          className={selectClass}
          value={company}
          onChange={(e) => {
            const v = e.target.value;
            set({ clientId: v.startsWith("id:") ? v.slice(3) : null, clientKey: v.startsWith("ref:") ? v.slice(4) : null });
          }}
        >
          <option value="">{t("automations.builder.panel.rich.noCompany")}</option>
          {goneOption(
            company || null,
            company === "" ||
              (step.clientKey ? keys.companies.some((f) => f.key === step.clientKey) : own && b.projectRefs.companies.some((c) => c.id === step.clientId)),
          )}
          {keys.companies.length > 0 && (
            <optgroup label={t("automations.builder.panel.fromData")}>
              {keys.companies.map((f) => (
                <option key={f.key} value={`ref:${f.key}`}>
                  {label(f.key)}
                </option>
              ))}
            </optgroup>
          )}
          {own && b.projectRefs.companies.length > 0 && (
            <optgroup label={t("automations.builder.panel.rich.companies")}>
              {b.projectRefs.companies.map((c) => (
                <option key={c.id} value={`id:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </Field>

      <Field label={t("automations.builder.panel.rich.milestoneFromData")}>
        <select
          aria-label={t("automations.builder.panel.rich.milestoneFromData")}
          className={selectClass}
          value={step.milestoneKey ?? ""}
          onChange={(e) => set({ milestoneKey: e.target.value || null })}
        >
          <option value="">{t("automations.builder.panel.rich.none")}</option>
          {goneOption(step.milestoneKey, keys.milestones.some((f) => f.key === step.milestoneKey))}
          {keyOptions(keys.milestones)}
        </select>
      </Field>

      <Field label={t("automations.builder.panel.rich.parent")}>
        <select
          aria-label={t("automations.builder.panel.rich.parent")}
          className={selectClass}
          value={step.parentKey ?? ""}
          onChange={(e) => set({ parentKey: e.target.value || null })}
        >
          <option value="">{t("automations.builder.panel.rich.noParent")}</option>
          {goneOption(step.parentKey, keys.tasks.some((f) => f.key === step.parentKey))}
          {keyOptions(keys.tasks)}
        </select>
      </Field>

      {(keys.tasks.length > 0 || (step.blockedByKeys ?? []).length > 0) && (
        <Field label={t("automations.builder.panel.rich.blockedBy")}>
          <div role="group" aria-label={t("automations.builder.panel.rich.blockedBy")} className="flex flex-col gap-1">
            {[...keys.tasks.map((f) => f.key), ...(step.blockedByKeys ?? []).filter((k) => !keys.tasks.some((f) => f.key === k))].map((key) => {
              const on = (step.blockedByKeys ?? []).includes(key);
              const known = keys.tasks.some((f) => f.key === key);
              return (
                <label key={key} className="flex items-center gap-2 text-md text-ink">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => set({ blockedByKeys: on ? (step.blockedByKeys ?? []).filter((k) => k !== key) : [...(step.blockedByKeys ?? []), key] })}
                  />
                  {known ? label(key) : gone}
                </label>
              );
            })}
          </div>
        </Field>
      )}

      <DateRuleField label={t("automations.builder.panel.rich.start")} value={step.startDate ?? null} dateKeys={keys.dates} onChange={(startDate) => set({ startDate })} />
      <DateRuleField
        label={t("automations.builder.panel.rich.due")}
        value={step.dueDate ?? null}
        dateKeys={keys.dates}
        onChange={(dueDate) => set({ dueDate, ...(dueDate ? { dueInDays: null } : {}) })}
      />
      <Note>{t("automations.builder.panel.rich.calendarDays")}</Note>

      {own && (fields.length > 0 || (step.fields ?? []).length > 0) && (
        <Field label={t("automations.builder.panel.rich.values")}>
          <div className="flex flex-col gap-2">
            {fields.map((f) => (
              <FieldInitRow
                key={f.key}
                field={f}
                path={path}
                value={(step.fields ?? []).find((x) => x.key === f.key) ?? null}
                onChange={(next) => set({ fields: withInit(step, f.key, next) })}
              />
            ))}
            {/* D4: un valore di un campo che il tipo non ha più (archiviato) si vede e si toglie. */}
            {(step.fields ?? [])
              .filter((x) => !fields.some((f) => f.key === x.key))
              .map((x) => (
                <div key={x.key} className="flex items-center justify-between gap-2 text-sm text-ink-muted">
                  <span>{t("automations.builder.panel.rich.goneField", { key: x.key })}</span>
                  <button type="button" className="text-ink underline" onClick={() => set({ fields: withInit(step, x.key, null) })}>
                    {t("automations.builder.panel.rich.remove")}
                  </button>
                </div>
              ))}
          </div>
        </Field>
      )}
    </Section>
  );
}

const withInit = (step: CreateTask, key: string, next: FieldInit | null): FieldInit[] => [
  ...(step.fields ?? []).filter((x) => x.key !== key),
  ...(next ? [next] : []),
];

export function DateRuleField({ label, value, dateKeys, onChange }: { label: string; value: DateRule | null; dateKeys: DataField[]; onChange: (v: DateRule | null) => void }) {
  const { t } = useTranslation();
  const b = useBuilder();
  // Review D9: i giorni come testo locale, così si scrivono anche vuoti e negativi.
  const [days, setDays] = useState(value ? String(value.days) : "0");
  useEffect(() => {
    if (value && String(value.days) !== days && !(days === "" || days === "-")) setDays(String(value.days));
  }, [value?.days]);
  const known = value === null || value.from === "now" || dateKeys.some((f) => f.key === value.from);
  return (
    <Field label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={label}
          className={selectClass}
          value={value?.from ?? ""}
          onChange={(e) => onChange(e.target.value ? { from: e.target.value, days: value?.days ?? 0 } : null)}
        >
          <option value="">{t("automations.builder.panel.rich.noDate")}</option>
          {!known && <option value={value!.from}>{t("automations.builder.panel.rich.gone")}</option>}
          <option value="now">{t("automations.builder.panel.rich.fromNow")}</option>
          {dateKeys.map((f) => (
            <option key={f.key} value={f.key}>
              {tokenLabel(b.flow, f.key, b.labels)}
            </option>
          ))}
        </select>
        {value && (
          <span className="flex items-center gap-1.5 text-sm text-ink-muted">
            +
            <input
              type="text"
              inputMode="numeric"
              aria-label={t("automations.builder.panel.rich.days", { what: label })}
              className={`${smallInput} w-16`}
              value={days}
              onChange={(e) => {
                const v = e.target.value.replace(/[^\d-]/g, "");
                setDays(v);
                const n = Number(v);
                if (v !== "" && v !== "-" && Number.isInteger(n)) onChange({ ...value, days: n });
              }}
              // All'uscita il campo mostra il valore salvato («3-», «» o «-» tornano al numero vero).
              onBlur={() => setDays(String(value.days))}
            />
            {t("automations.builder.panel.rich.daysUnit", { count: value.days })}
          </span>
        )}
      </div>
    </Field>
  );
}

export function FieldInitRow({
  field,
  path,
  value,
  onChange,
}: {
  field: { key: string; label: string; type: string; options: { id: string; label: string }[]; role: string | null };
  path: string;
  value: FieldInit | null;
  onChange: (v: FieldInit | null) => void;
}) {
  const b = useBuilder();
  const { t } = useTranslation();
  const text = value && "value" in value ? value.value : "";
  if (field.type === "person") {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-sm text-ink-muted">{field.label}</span>
        <PersonPicker
          label={field.label}
          path={path}
          value={value && "person" in value && !("projectRole" in value.person) ? value.person : { personId: "" }}
          onChange={(person) => onChange("personId" in person && !person.personId ? null : { key: field.key, person })}
        />
      </div>
    );
  }
  const choices =
    field.type === "choice"
      ? field.options
      : field.type === "company"
        ? b.projectRefs.companies.filter((c) => field.role === null || c.roles.includes(field.role)).map((c) => ({ id: c.id, label: c.name }))
        : null;
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm text-ink-muted">{field.label}</span>
      {choices ? (
        <select className={selectClass} value={text} onChange={(e) => onChange(e.target.value ? { key: field.key, value: e.target.value } : null)}>
          <option value="">{t("automations.builder.panel.rich.noValue")}</option>
          {text && !choices.some((c) => c.id === text) && <option value={text}>{t("automations.builder.panel.rich.gone")}</option>}
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={smallInput}
          value={text}
          placeholder={field.type === "date" ? "YYYY-MM-DD" : ""}
          onChange={(e) => onChange(e.target.value ? { key: field.key, value: e.target.value } : null)}
        />
      )}
    </label>
  );
}
