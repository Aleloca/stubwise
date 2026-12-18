import { useId } from "react";
import { useTranslation } from "react-i18next";
import { availableFields, scopeAt, type AutomationFlow, type Condition, type DataField, type FieldInit, type PersonTarget } from "@stubwise/shared";
import { useProjectStatuses } from "../../../data/queries";
import { useBuilder } from "./context";
import { Field, Note, Section, selectClass, smallInput } from "./controls";
import { tokenLabel } from "./DataText";
import { DateRuleField, FieldInitRow, keysByOrigin } from "./TaskDetails";
import { PersonPicker, ROLES, TextField, useFieldProblem, type KindProps } from "./stepFields";

// Sviluppo prodotti, fetta 4.2 (D9–D12): le form di «trova task», «chiedi una decisione»,
// «registra decisione» e «aggiorna task». La task si sceglie fra i dati che
// portano l'id di una task (l'evento, un «crea task» o un «trova task» con un
// nome), come il padre di «crea task»; una chiave che non c'è più si vede
// «non più disponibile».

function KeySelect({
  label,
  value,
  keys,
  none,
  onChange,
}: {
  label: string;
  value: string | null;
  keys: DataField[];
  /** Il testo della scelta vuota; assente = obbligatoria. */
  none?: string;
  onChange: (key: string | null) => void;
}) {
  const { t } = useTranslation();
  const b = useBuilder();
  const known = !value || keys.some((f) => f.key === value);
  return (
    <select aria-label={label} className={selectClass} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{none ?? t("automations.builder.panel.decision.chooseTask")}</option>
      {!known && <option value={value!}>{t("automations.builder.panel.rich.gone")}</option>}
      {keys.map((f) => (
        <option key={f.key} value={f.key}>
          {tokenLabel(b.flow, f.key, b.labels)}
        </option>
      ))}
    </select>
  );
}

/** Una persona fissa, il dato Persona (dal picker) o un ruolo nel progetto (solo in un'automazione di progetto). */
function PersonOrRole({ label, path, value, onChange }: { label: string; path: string; value: PersonTarget; onChange: (v: PersonTarget) => void }) {
  const { t } = useTranslation();
  const b = useBuilder();
  const role = "projectRole" in value;
  return (
    <>
      {(b.automation.projectId !== null || role) && (
        <select
          aria-label={t("automations.builder.panel.decision.whoKind", { what: label })}
          className={selectClass}
          value={role ? "role" : "person"}
          onChange={(e) => onChange(e.target.value === "role" ? { projectRole: "project_lead" } : { personId: "" })}
        >
          <option value="person">{t("automations.builder.panel.aPerson")}</option>
          <option value="role">{t("automations.builder.panel.aRole")}</option>
        </select>
      )}
      {"projectRole" in value ? (
        <select aria-label={t("automations.builder.panel.aRole")} className={selectClass} value={value.projectRole} onChange={(e) => onChange({ projectRole: e.target.value })}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`automations.roles.${r}`)}
            </option>
          ))}
        </select>
      ) : (
        <PersonPicker label={label} path={path} value={value} onChange={(v) => onChange(v)} />
      )}
    </>
  );
}

/**
 * Il tipo della task di un passo, quando il costruttore lo sa (review 12):
 * la task dell'evento se il filtro dell'inizio fissa `task.tipo.id`, o la
 * task di un «crea task»/«trova task» col nome e col tipo. Null: non noto.
 */
export function knownTaskType(flow: AutomationFlow, path: string, taskKey: string): string | null {
  if (taskKey === "task.id") {
    const t = flow.trigger;
    if (t.kind !== "stubwise" || !t.filter) return null;
    const leaves: Condition[] = t.filter.all ?? (t.filter.any ? [] : [t.filter]);
    for (const c of leaves) {
      if (c.left && "ref" in c.left && c.left.ref === "task.tipo.id" && c.op === "is" && c.right && "value" in c.right && typeof c.right.value === "string" && c.right.value !== "")
        return c.right.value;
    }
    return null;
  }
  const name = taskKey.endsWith(".id") ? taskKey.slice(0, -3) : "";
  if (!name) return null;
  const producer = scopeAt(flow, path)
    .preceding.filter((s) => (s.kind === "createTask" || s.kind === "findTask") && s.as?.trim() === name)
    .at(-1);
  return producer && (producer.kind === "createTask" || producer.kind === "findTask") ? (producer.taskTypeId ?? null) : null;
}

export function FindTaskForm({ step, path, set, problems }: KindProps<"findTask">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const nameId = useId();
  const name = useFieldProblem(problems, "as");
  const project = useFieldProblem(problems, "project");
  const keys = keysByOrigin(b, availableFields(b.flow, path, b.sources, b.customFields));
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.rich.name")} htmlFor={nameId} note={t("automations.builder.panel.decision.findNameNote")} required>
        <input
          id={nameId}
          className={smallInput}
          aria-describedby={name.describedBy}
          aria-invalid={name.invalid || undefined}
          value={step.as}
          placeholder={t("automations.builder.panel.rich.namePlaceholder")}
          onChange={(e) => set({ as: e.target.value })}
        />
        {name.error}
      </Field>
      <Field label={t("automations.builder.panel.rich.milestoneFromData")}>
        <KeySelect
          label={t("automations.builder.panel.rich.milestoneFromData")}
          value={step.milestoneKey}
          keys={keys.milestones}
          none={t("automations.builder.panel.rich.none")}
          onChange={(milestoneKey) => set({ milestoneKey })}
        />
      </Field>
      <Field label={t("automations.builder.panel.rich.taskType")}>
        <select
          aria-label={t("automations.builder.panel.rich.taskType")}
          className={selectClass}
          value={step.taskTypeId ?? ""}
          onChange={(e) => set({ taskTypeId: e.target.value || null })}
        >
          <option value="">{t("automations.builder.panel.decision.anyType")}</option>
          {step.taskTypeId && !b.projectRefs.taskTypes.some((x) => x.id === step.taskTypeId) && (
            <option value={step.taskTypeId}>{t("automations.builder.panel.rich.gone")}</option>
          )}
          {b.projectRefs.taskTypes.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-center gap-2 text-md text-ink">
        <input type="checkbox" checked={step.openOnly} onChange={(e) => set({ openOnly: e.target.checked })} />
        {t("automations.builder.panel.decision.openOnly")}
      </label>
      {project.error}
      <Note>{t("automations.builder.panel.decision.findNote")}</Note>
    </Section>
  );
}

export function AskDecisionForm({ step, path, set, problems }: KindProps<"askDecision">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const task = useFieldProblem(problems, "taskKey");
  // «whoRole» (un ruolo in una generale) sta sotto lo stesso campo, come in «Avvisa».
  const who = useFieldProblem(
    problems.map((p) => (p.field === "whoRole" ? { ...p, field: "who" } : p)),
    "who",
  );
  const keys = keysByOrigin(b, availableFields(b.flow, path, b.sources, b.customFields));
  const setOption = (i: number, v: string) => set({ options: step.options.map((o, j) => (j === i ? v : o)) });
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.decision.task")} required>
        <KeySelect label={t("automations.builder.panel.decision.task")} value={step.taskKey || null} keys={keys.tasks} onChange={(taskKey) => set({ taskKey: taskKey ?? "" })} />
        {task.error}
      </Field>
      <Field label={t("automations.builder.panel.decision.who")} required>
        <PersonOrRole label={t("automations.builder.panel.decision.who")} path={path} value={step.who} onChange={(next) => set({ who: next })} />
        {who.error}
        <Note>{t("automations.builder.panel.decision.whoNote")}</Note>
      </Field>
      <TextField
        label={t("automations.builder.panel.decision.question")}
        field="question"
        required
        multiline
        rows={2}
        value={step.question}
        onChange={(question) => set({ question })}
        path={path}
        problems={problems}
      />
      <Field label={t("automations.builder.panel.decision.options")}>
        <div role="group" aria-label={t("automations.builder.panel.decision.options")} className="flex flex-col gap-1.5">
          {step.options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                aria-label={t("automations.builder.panel.decision.option", { n: i + 1 })}
                className={smallInput}
                value={o}
                onChange={(e) => setOption(i, e.target.value)}
              />
              <button type="button" className="text-sm text-ink underline" onClick={() => set({ options: step.options.filter((_, j) => j !== i) })}>
                {t("automations.builder.panel.rich.remove")}
              </button>
            </div>
          ))}
          {step.options.length < 8 && (
            <button type="button" className="self-start text-sm text-ink underline" onClick={() => set({ options: [...step.options, ""] })}>
              {t("automations.builder.panel.decision.addOption")}
            </button>
          )}
        </div>
      </Field>
      <Note>{t("automations.builder.panel.decision.waitNote")}</Note>
    </Section>
  );
}

export function RecordDecisionForm({ step, path, set, problems }: KindProps<"recordDecision">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const keys = keysByOrigin(b, availableFields(b.flow, path, b.sources, b.customFields));
  const claude = useFieldProblem(problems, "claude");
  const task = useFieldProblem(problems, "taskKey");
  const decided = step.decidedBy;
  return (
    <Section title={t("automations.builder.panel.what")}>
      <TextField label={t("automations.builder.panel.title")} field="title" required value={step.title} onChange={(title) => set({ title })} path={path} problems={problems} />
      <TextField label={t("automations.builder.panel.decision.decision")} field="decision" required multiline rows={2} value={step.decision} onChange={(decision) => set({ decision })} path={path} problems={problems} />
      <TextField label={t("automations.builder.panel.decision.context")} field="context" multiline rows={2} value={step.context} onChange={(context) => set({ context })} path={path} problems={problems} />
      <TextField label={t("automations.builder.panel.decision.consequences")} field="consequences" multiline rows={2} value={step.consequences} onChange={(consequences) => set({ consequences })} path={path} problems={problems} />
      <Field label={t("automations.builder.panel.decision.task")}>
        <KeySelect
          label={t("automations.builder.panel.decision.task")}
          value={step.taskKey}
          keys={keys.tasks}
          none={t("automations.builder.panel.decision.noTask")}
          onChange={(taskKey) => set({ taskKey })}
        />
        {task.error}
      </Field>
      <Field label={t("automations.builder.panel.decision.decidedBy")}>
        <select
          aria-label={t("automations.builder.panel.decision.decidedByKind")}
          className={selectClass}
          value={decided === null ? "none" : "person"}
          onChange={(e) => set({ decidedBy: e.target.value === "none" ? null : { personRef: "decisione.da" } })}
        >
          <option value="none">{t("automations.builder.panel.decision.nobody")}</option>
          <option value="person">{t("automations.builder.panel.aPerson")}</option>
        </select>
        {decided !== null && <PersonOrRole label={t("automations.builder.panel.decision.decidedBy")} path={path} value={decided} onChange={(v) => set({ decidedBy: v })} />}
        <Note>{t("automations.builder.panel.decision.decidedByNote")}</Note>
      </Field>
      {claude.error}
      <Note>{t("automations.builder.panel.decision.neverClaude")}</Note>
    </Section>
  );
}

export function UpdateTaskForm({ step, path, set, problems }: KindProps<"updateTask">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const task = useFieldProblem(problems, "taskKey");
  const changes = useFieldProblem(problems, "changes");
  const project = useFieldProblem(problems, "project");
  const keys = keysByOrigin(b, availableFields(b.flow, path, b.sources, b.customFields));
  const statuses = useProjectStatuses(b.automation.projectId ?? "").data ?? [];
  // Review 12: i campi del tipo della task se è noto; se no quelli di tutti i tipi (per chiave),
  // e all'esecuzione un campo che il tipo della task non ha fa fallire il passo (`unknownTaskField`).
  const type = step.taskKey ? knownTaskType(b.flow, path, step.taskKey) : null;
  const fields = (type ? (b.projectRefs.fieldsByType[type] ?? []) : Object.values(b.projectRefs.fieldsByType).flat()).filter(
    (f, i, all) => f.type !== "table" && all.findIndex((x) => x.key === f.key) === i,
  );
  const withInit = (key: string, next: FieldInit | null): FieldInit[] => [...(step.fields ?? []).filter((x) => x.key !== key), ...(next ? [next] : [])];
  // Review della #227: «non di questo tipo» solo col tipo NOTO e i campi caricati, e solo per
  // la chiave di un campo vivo di un ALTRO tipo: un campo archiviato (in nessun elenco) o una
  // tabella (nell'elenco di questo tipo) non si segnano da togliere.
  const byType = b.projectRefs.fieldsByType;
  const thisType = new Set((type ? (byType[type] ?? []) : []).map((f) => f.key));
  const otherTypes = new Set(Object.entries(byType).flatMap(([id, fs]) => (id === type ? [] : fs.map((f) => f.key))));
  const stray = type && Object.keys(byType).length > 0 ? (step.fields ?? []).filter((x) => !thisType.has(x.key) && otherTypes.has(x.key)) : [];
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.decision.task")} required>
        <KeySelect label={t("automations.builder.panel.decision.task")} value={step.taskKey || null} keys={keys.tasks} onChange={(taskKey) => set({ taskKey: taskKey ?? "" })} />
        {task.error}
      </Field>
      <Field label={t("automations.builder.panel.decision.status")}>
        <select
          aria-label={t("automations.builder.panel.decision.status")}
          className={selectClass}
          value={step.statusId ?? ""}
          onChange={(e) => set({ statusId: e.target.value || null })}
        >
          <option value="">{t("automations.builder.panel.decision.unchanged")}</option>
          {step.statusId && !statuses.some((s) => s.id === step.statusId) && <option value={step.statusId}>{t("automations.builder.panel.rich.gone")}</option>}
          {[...statuses]
            .sort((a, c) => a.order - c.order)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
      </Field>
      <Field label={t("automations.builder.panel.whoDoesIt")}>
        <select
          aria-label={t("automations.builder.panel.decision.assigneeKind")}
          className={selectClass}
          value={step.assignee ? ("claude" in step.assignee ? "claude" : "set") : "keep"}
          onChange={(e) => set({ assignee: e.target.value === "keep" ? null : e.target.value === "claude" ? { claude: true } : { personId: "" } })}
        >
          <option value="keep">{t("automations.builder.panel.decision.unchanged")}</option>
          <option value="set">{t("automations.builder.panel.decision.change")}</option>
          {/* Fetta 4b: Claude, solo su una task di un tipo «analisi» (lo controlla l'esecuzione). */}
          <option value="claude">{t("automations.builder.panel.claude")}</option>
        </select>
        {step.assignee && "claude" in step.assignee && <Note>{t("automations.builder.panel.claudeNote")}</Note>}
        {step.assignee && !("claude" in step.assignee) && (
          <PersonOrRole label={t("automations.builder.panel.whoDoesIt")} path={path} value={step.assignee} onChange={(assignee) => set({ assignee })} />
        )}
      </Field>
      <DateRuleField label={t("automations.builder.panel.rich.start")} value={step.startDate ?? null} dateKeys={keys.dates} onChange={(startDate) => set({ startDate })} />
      <DateRuleField label={t("automations.builder.panel.rich.due")} value={step.dueDate ?? null} dateKeys={keys.dates} onChange={(dueDate) => set({ dueDate })} />
      {(fields.length > 0 || stray.length > 0) && (
        <Field label={t("automations.builder.panel.rich.values")}>
          <div className="flex flex-col gap-2">
            {fields.map((f) => (
              <FieldInitRow key={f.key} field={f} path={path} value={(step.fields ?? []).find((x) => x.key === f.key) ?? null} onChange={(next) => set({ fields: withInit(f.key, next) })} />
            ))}
            {/* Ritocco dopo la #225: un valore di un campo che il tipo della task non ha
                (scelto prima di cambiare task, o archiviato) si vede e si toglie. */}
            {stray.map((x) => (
              <div key={x.key} className="flex items-center justify-between gap-2 text-sm text-ink-muted">
                <span>{t("automations.builder.panel.decision.otherTypeField", { key: x.key })}</span>
                <button type="button" className="text-ink underline" onClick={() => set({ fields: withInit(x.key, null) })}>
                  {t("automations.builder.panel.rich.remove")}
                </button>
              </div>
            ))}
          </div>
        </Field>
      )}
      {changes.error}
      {project.error}
      <Note>{t("automations.builder.panel.decision.updateNote")}</Note>
    </Section>
  );
}


/**
 * Sviluppo prodotti, fetta 5 (D3, S5): «crea cartella Google». Il traguardo si
 * sceglie fra i dati che portano l'id di un traguardo (l'evento, la task
 * dell'evento, un «crea task»/«trova task» con un nome); la cartella la crea
 * il service account dell'istanza nella madre del progetto, con le
 * sottocartelle del modello. Un traguardo che ha già la cartella: il passo
 * riesce ed espone quella. Scrive `cartella.url` e `cartella.nome`.
 */
export function CreateDriveFolderForm({ step, path, set, problems }: KindProps<"createDriveFolder">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const milestone = useFieldProblem(problems, "milestoneKey");
  const project = useFieldProblem(problems, "project");
  const keys = keysByOrigin(b, availableFields(b.flow, path, b.sources, b.customFields));
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.driveFolder.milestone")} required>
        <KeySelect
          label={t("automations.builder.panel.driveFolder.milestone")}
          value={step.milestoneKey || null}
          keys={keys.milestones}
          none={t("automations.builder.panel.driveFolder.chooseMilestone")}
          onChange={(milestoneKey) => set({ milestoneKey: milestoneKey ?? "" })}
        />
        {milestone.error}
      </Field>
      {project.error}
      <Note>{t("automations.builder.panel.driveFolder.note")}</Note>
      <Note>{t("automations.builder.panel.driveFolder.outputs")}</Note>
    </Section>
  );
}
