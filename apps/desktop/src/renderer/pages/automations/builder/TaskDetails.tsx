import { useId } from "react";
import { useTranslation } from "react-i18next";
import {
  availableFields,
  type DataField,
  type DateRule,
  type FieldInit,
  type Step,
} from "@stubwise/shared";
import { useBuilder } from "./context";
import { Field, Note, Section, selectClass, smallInput } from "./controls";
import { tokenLabel } from "./DataText";
import { PersonPicker, type KindProps } from "./stepFields";

// Wilco 4.1 (D2, D5, D6, D8): i dettagli di «Crea task» — il nome dei dati
// che il passo scrive, il tipo, l'azienda, il traguardo e il padre da un
// dato, i bloccanti, le date relative e i valori iniziali dei campi. Tipo,
// azienda fissa e valori solo nelle automazioni di progetto (`project_only`).

type CreateTask = Extract<Step, { kind: "createTask" }>;

/** I dati che portano l'id di una task (dell'inizio o di un passo con un nome). */
const isTaskId = (f: DataField) =>
  f.type === "text" &&
  f.key.endsWith(".id") &&
  !/\.(tipo|traguardo|azienda)\.id$/.test(f.key) &&
  !f.key.startsWith("traguardo.");

export function TaskDetails({
  step,
  path,
  set,
}: Pick<KindProps<"createTask">, "step" | "path" | "set">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const nameId = useId();
  const general = b.automation.projectId === null;
  const data = availableFields(b.flow, path, b.sources, b.customFields);
  const label = (key: string) => tokenLabel(b.flow, key, b.labels);
  const taskKeys = data.filter(isTaskId);
  const milestoneKeys = data.filter(
    (f) => f.key === "traguardo.id" || f.key.endsWith(".traguardo.id"),
  );
  const companyKeys = data.filter((f) => f.key.endsWith("azienda.id"));
  const dateKeys = data.filter((f) => f.type === "date");
  const fields = step.taskTypeId
    ? (b.projectRefs.fieldsByType[step.taskTypeId] ?? []).filter((f) => f.type !== "table")
    : [];
  const company = step.clientId
    ? `id:${step.clientId}`
    : step.clientKey
      ? `ref:${step.clientKey}`
      : "";

  const keyOptions = (keys: DataField[]) =>
    keys.map((f) => (
      <option key={f.key} value={f.key}>
        {label(f.key)}
      </option>
    ));

  return (
    <Section title={t("automations.builder.panel.rich.title")}>
      <Field
        label={t("automations.builder.panel.rich.name")}
        htmlFor={nameId}
        note={t("automations.builder.panel.rich.nameNote")}
      >
        <input
          id={nameId}
          className={smallInput}
          value={step.as ?? ""}
          placeholder={t("automations.builder.panel.rich.namePlaceholder")}
          onChange={(e) => set({ as: e.target.value.replace(/[^A-Za-z0-9_]/g, "") || null })}
        />
      </Field>

      {!general && (
        <Field label={t("automations.builder.panel.rich.taskType")}>
          <select
            aria-label={t("automations.builder.panel.rich.taskType")}
            className={selectClass}
            value={step.taskTypeId ?? ""}
            onChange={(e) => set({ taskTypeId: e.target.value || null, fields: [] })}
          >
            <option value="">{t("automations.builder.panel.rich.noTaskType")}</option>
            {b.projectRefs.taskTypes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field label={t("automations.builder.panel.rich.company")}>
        <select
          aria-label={t("automations.builder.panel.rich.company")}
          className={selectClass}
          value={company}
          onChange={(e) => {
            const v = e.target.value;
            set({
              clientId: v.startsWith("id:") ? v.slice(3) : null,
              clientKey: v.startsWith("ref:") ? v.slice(4) : null,
            });
          }}
        >
          <option value="">{t("automations.builder.panel.rich.noCompany")}</option>
          {companyKeys.length > 0 && (
            <optgroup label={t("automations.builder.panel.fromData")}>
              {companyKeys.map((f) => (
                <option key={f.key} value={`ref:${f.key}`}>
                  {label(f.key)}
                </option>
              ))}
            </optgroup>
          )}
          {!general && b.projectRefs.companies.length > 0 && (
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
          {keyOptions(milestoneKeys)}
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
          {keyOptions(taskKeys)}
        </select>
      </Field>

      {taskKeys.length > 0 && (
        <Field label={t("automations.builder.panel.rich.blockedBy")}>
          <div
            role="group"
            aria-label={t("automations.builder.panel.rich.blockedBy")}
            className="flex flex-col gap-1"
          >
            {taskKeys.map((f) => {
              const on = (step.blockedByKeys ?? []).includes(f.key);
              return (
                <label key={f.key} className="flex items-center gap-2 text-md text-ink">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      set({
                        blockedByKeys: on
                          ? (step.blockedByKeys ?? []).filter((k) => k !== f.key)
                          : [...(step.blockedByKeys ?? []), f.key],
                      })
                    }
                  />
                  {label(f.key)}
                </label>
              );
            })}
          </div>
        </Field>
      )}

      <DateRuleField
        label={t("automations.builder.panel.rich.start")}
        value={step.startDate ?? null}
        dateKeys={dateKeys}
        onChange={(startDate) => set({ startDate })}
      />
      <DateRuleField
        label={t("automations.builder.panel.rich.due")}
        value={step.dueDate ?? null}
        dateKeys={dateKeys}
        onChange={(dueDate) => set({ dueDate, ...(dueDate ? { dueInDays: null } : {}) })}
      />
      <Note>{t("automations.builder.panel.rich.calendarDays")}</Note>

      {fields.length > 0 && (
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

function DateRuleField({
  label,
  value,
  dateKeys,
  onChange,
}: {
  label: string;
  value: DateRule | null;
  dateKeys: DataField[];
  onChange: (v: DateRule | null) => void;
}) {
  const { t } = useTranslation();
  const b = useBuilder();
  return (
    <Field label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={label}
          className={selectClass}
          value={value?.from ?? ""}
          onChange={(e) =>
            onChange(e.target.value ? { from: e.target.value, days: value?.days ?? 0 } : null)
          }
        >
          <option value="">{t("automations.builder.panel.rich.noDate")}</option>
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
              type="number"
              aria-label={t("automations.builder.panel.rich.days", { what: label })}
              className={`${smallInput} w-16`}
              value={value.days}
              onChange={(e) =>
                onChange({ ...value, days: Math.trunc(Number(e.target.value) || 0) })
              }
            />
            {t("automations.builder.panel.rich.daysUnit", { count: value.days })}
          </span>
        )}
      </div>
    </Field>
  );
}

function FieldInitRow({
  field,
  path,
  value,
  onChange,
}: {
  field: {
    key: string;
    label: string;
    type: string;
    options: { id: string; label: string }[];
    role: string | null;
  };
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
          value={
            value && "person" in value && !("projectRole" in value.person)
              ? value.person
              : { personId: "" }
          }
          onChange={(person) =>
            onChange("personId" in person && !person.personId ? null : { key: field.key, person })
          }
        />
      </div>
    );
  }
  const choices =
    field.type === "choice"
      ? field.options
      : field.type === "company"
        ? b.projectRefs.companies
            .filter((c) => field.role === null || c.roles.includes(field.role))
            .map((c) => ({ id: c.id, label: c.name }))
        : null;
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm text-ink-muted">{field.label}</span>
      {choices ? (
        <select
          className={selectClass}
          value={text}
          onChange={(e) =>
            onChange(e.target.value ? { key: field.key, value: e.target.value } : null)
          }
        >
          <option value="">{t("automations.builder.panel.rich.noValue")}</option>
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
          onChange={(e) =>
            onChange(e.target.value ? { key: field.key, value: e.target.value } : null)
          }
        />
      )}
    </label>
  );
}
