import { useTranslation } from "react-i18next";
import { AUTOMATION_LIMITS, ancestorsAt, availableFields, scopeAt } from "@stubwise/shared";
import { WarningGlyph } from "../glyphs";
import { useDepartments } from "../../../data/queries";
import { useBuilder } from "./context";
import { Field, Note, Section, Segmented, selectClass } from "./controls";
import { tokenLabel } from "./DataText";
import { TaskDetails } from "./TaskDetails";
import { richTaskAvailable } from "../../../data/integration";
import {
  DueField,
  PersonPicker,
  ROLES,
  TextField,
  useFieldProblem,
  type KindProps,
} from "./stepFields";

// I moduli dei passi che fanno qualcosa (shape builder §6): task, traguardo,
// richiesta, email, avviso, avvio di un'altra automazione.

/** I reparti, uno per riga con la striscia del colore: «Who does it» e «Notify» (area 10b). */
function DepartmentPicker({
  value,
  onChange,
  describedBy,
}: {
  value: string;
  onChange: (departmentId: string) => void;
  describedBy?: string;
}) {
  const { t } = useTranslation();
  const departments = useDepartments().data ?? [];
  return (
    <div
      role="radiogroup"
      aria-label={t("automations.builder.panel.aDepartment")}
      aria-describedby={describedBy}
      className="flex flex-col"
    >
      {departments.map((d) => {
        const on = value === d.id;
        return (
          <button
            key={d.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(d.id)}
            className={`relative flex h-8 items-center rounded-md pl-4 text-left text-md ${on ? "bg-ink/10 font-medium text-ink" : "text-ink-muted hover:bg-ink/6 hover:text-ink"}`}
          >
            <span
              aria-hidden="true"
              className="absolute top-2 bottom-2 left-1 w-[3px] rounded-[1px]"
              style={{ background: `var(${d.colorToken})` }}
            />
            {d.name}
          </button>
        );
      })}
    </div>
  );
}

export function TaskForm({ step, path, set, problems }: KindProps<"createTask">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const who = useFieldProblem(problems, "assignee");
  const a = step.assignee;
  const mode =
    a === null || "personId" in a || "personRef" in a
      ? "person"
      : "departmentId" in a
        ? "department"
        : "claude" in a
          ? "claude"
          : "role";
  const milestones = scopeAt(b.flow, path, b.sources, b.customFields).preceding.filter(
    (s) => s.kind === "createMilestone",
  );
  return (
    <>
      <Section title={t("automations.builder.panel.what")}>
        <TextField
          label={t("automations.builder.panel.title")}
          field="title"
          required
          value={step.title}
          onChange={(title) => set({ title })}
          path={path}
          problems={problems}
        />
        <TextField
          label={t("automations.builder.panel.description")}
          field="description"
          multiline
          rows={3}
          value={step.description}
          onChange={(description) => set({ description })}
          path={path}
          problems={problems}
        />
        <Field label={t("automations.builder.panel.whoDoesIt")} required>
          <Segmented
            label={t("automations.builder.panel.whoDoesIt")}
            value={mode}
            options={[
              { value: "person", label: t("automations.builder.panel.aPerson") },
              { value: "department", label: t("automations.builder.panel.aDepartment") },
              { value: "role", label: t("automations.builder.panel.aRole") },
              // Fetta 4b: Claude, solo con un tipo «analisi» (lo dice la validazione e l'esecuzione).
              { value: "claude", label: t("automations.builder.panel.claude") },
            ]}
            onChange={(m) =>
              set({
                assignee:
                  m === "person"
                    ? { personId: "" }
                    : m === "department"
                      ? { departmentId: "" }
                      : m === "claude"
                        ? { claude: true }
                        : { projectRole: "project_lead" },
              })
            }
          />
          {mode === "claude" && <Note>{t("automations.builder.panel.claudeNote")}</Note>}
          {mode === "person" && (
            <PersonPicker
              label={t("automations.builder.panel.aPerson")}
              describedBy={who.describedBy}
              invalid={who.invalid}
              path={path}
              value={a && ("personId" in a || "personRef" in a) ? a : { personId: "" }}
              onChange={(assignee) => set({ assignee })}
            />
          )}
          {mode === "department" && (
            <>
              <DepartmentPicker
                describedBy={who.describedBy}
                value={a !== null && "departmentId" in a ? a.departmentId : ""}
                onChange={(departmentId) => set({ assignee: { departmentId } })}
              />
              <Note>
                {t("automations.builder.panel.departmentNote", {
                  name:
                    a && "departmentId" in a && a.departmentId
                      ? b.names.department(a.departmentId)
                      : "…",
                })}
              </Note>
            </>
          )}
          {mode === "role" && (
            <>
              <select
                aria-label={t("automations.builder.panel.aRole")}
                className={selectClass}
                value={a && "projectRole" in a ? a.projectRole : ""}
                onChange={(e) => set({ assignee: { projectRole: e.target.value } })}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {t(`automations.roles.${r}`)}
                  </option>
                ))}
              </select>
              <Note>{t("automations.builder.panel.roleNote")}</Note>
            </>
          )}
          {who.error}
        </Field>
        {/* Review D8: con una scadenza da una regola, «giorni dopo» non vale. */}
        {!step.dueDate && (
          <DueField value={step.dueInDays} onChange={(dueInDays) => set({ dueInDays })} />
        )}
        <Field label={t("automations.builder.panel.milestone")}>
          <select
            aria-label={t("automations.builder.panel.milestone")}
            className={selectClass}
            value={step.milestoneRef ?? ""}
            onChange={(e) => set({ milestoneRef: e.target.value || null })}
          >
            <option value="">{t("automations.builder.panel.noMilestone")}</option>
            {step.milestoneRef && !milestones.some((m) => m.id === step.milestoneRef) && (
              <option value={step.milestoneRef}>
                {t("automations.builder.panel.milestoneGone")}
              </option>
            )}
            {milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {t("automations.builder.panel.milestoneFrom", {
                  n: b.numbers.get(b.paths.get(m.id) ?? ""),
                })}
              </option>
            ))}
          </select>
        </Field>
      </Section>
      {/* Review D11: solo dove la build offre il «crea task» ricco. */}
      {richTaskAvailable() && <TaskDetails step={step} path={path} set={set} problems={problems} />}
    </>
  );
}

export function MilestoneForm({ step, path, set, problems }: KindProps<"createMilestone">) {
  const { t } = useTranslation();
  return (
    <Section title={t("automations.builder.panel.what")}>
      <TextField
        label={t("automations.builder.panel.name")}
        field="name"
        required
        value={step.name}
        onChange={(name) => set({ name })}
        path={path}
        problems={problems}
      />
      <DueField value={step.dueInDays} onChange={(dueInDays) => set({ dueInDays })} />
    </Section>
  );
}

export function RequestForm({ step, path, set, problems }: KindProps<"createRequest">) {
  const { t } = useTranslation();
  return (
    <Section title={t("automations.builder.panel.what")}>
      <TextField
        label={t("automations.builder.panel.title")}
        field="title"
        required
        value={step.title}
        onChange={(title) => set({ title })}
        path={path}
        problems={problems}
      />
      <TextField
        label={t("automations.builder.panel.description")}
        field="description"
        multiline
        rows={3}
        value={step.description}
        onChange={(description) => set({ description })}
        path={path}
        problems={problems}
      />
    </Section>
  );
}

export function EmailForm({ step, path, set, problems }: KindProps<"sendEmail">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const files = availableFields(b.flow, path, b.sources, b.customFields).filter(
    (f) => f.type === "file",
  );
  // [A 21]: dentro un «Per ogni» le email possono superare il tetto: un avviso, non un errore.
  const inLoop = ancestorsAt(b.flow.steps, path).some((s) => s.kind === "forEach");
  return (
    <Section title={t("automations.builder.panel.what")}>
      {inLoop && (
        <p data-email-limit className="flex items-start gap-1.5 text-sm text-ink">
          <WarningGlyph />
          {t("automations.builder.warning.emailLimitLong", {
            count: AUTOMATION_LIMITS.emailsPerRun,
          })}
        </p>
      )}
      <TextField
        label={t("automations.builder.panel.to")}
        field="to"
        required
        value={step.to}
        onChange={(to) => set({ to })}
        path={path}
        problems={problems}
        types={["email", "person", "text"]}
      />
      <TextField
        label={t("automations.builder.panel.subject")}
        field="subject"
        required
        value={step.subject}
        onChange={(subject) => set({ subject })}
        path={path}
        problems={problems}
      />
      <TextField
        label={t("automations.builder.panel.body")}
        field="body"
        required
        multiline
        rows={8}
        value={step.body}
        onChange={(body) => set({ body })}
        path={path}
        problems={problems}
      />
      <Field label={t("automations.builder.panel.attachments")}>
        {files.length === 0 && step.attachRefs.length === 0 ? (
          <Note>{t("automations.builder.panel.noFiles")}</Note>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {[...new Set([...files.map((f) => f.key), ...step.attachRefs])].map((key) => {
              const on = step.attachRefs.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    set({
                      attachRefs: on
                        ? step.attachRefs.filter((k) => k !== key)
                        : [...step.attachRefs, key],
                    })
                  }
                  className={`h-7 rounded-[4px] px-2 text-sm ${on ? "bg-ink/10 text-ink" : "border border-rule text-ink-muted hover:text-ink"}`}
                >
                  {tokenLabel(b.flow, key, b.labels)}
                </button>
              );
            })}
          </div>
        )}
      </Field>
      <Note>{t("automations.builder.panel.sentFromOwner")}</Note>
    </Section>
  );
}

export function NotifyForm({ step, path, set, problems }: KindProps<"notify">) {
  const { t } = useTranslation();
  const b = useBuilder();
  // «whoRole» (un ruolo in una generale) sta sotto lo stesso campo.
  const who = useFieldProblem(
    problems.map((p) => (p.field === "whoRole" ? { ...p, field: "who" } : p)),
    "who",
  );
  const w = step.who;
  const projectCode = b.names.project(b.automation.projectId)?.code ?? null;
  // `department_cant_see`: come uscirne, sotto l'errore del campo.
  const hint = problems.find((p) => p.field === "whoHint")?.text ?? null;
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.notifyWho")} required>
        <Segmented
          label={t("automations.builder.panel.notifyWho")}
          value={"projectRole" in w ? "role" : "departmentId" in w ? "department" : "person"}
          options={[
            { value: "person", label: t("automations.builder.panel.aPerson") },
            // Area 10b: ogni membro del reparto che vede il progetto riceve il suo avviso.
            { value: "department", label: t("automations.builder.panel.aDepartment") },
            // Un ruolo si cerca nel progetto dell'automazione: una generale non ne ha.
            ...(b.automation.projectId !== null || "projectRole" in w
              ? [{ value: "role" as const, label: t("automations.builder.panel.aRole") }]
              : []),
          ]}
          onChange={(m) =>
            set({
              who:
                m === "role"
                  ? { projectRole: "project_lead" }
                  : m === "department"
                    ? { departmentId: "" }
                    : { personId: "" },
            })
          }
        />
        {"departmentId" in w ? (
          <>
            <DepartmentPicker
              describedBy={who.describedBy}
              value={w.departmentId}
              onChange={(departmentId) => set({ who: { departmentId } })}
            />
            {/* Con un problema la regola tace: lo dice l'errore, e non si contraddicono. */}
            {!who.invalid && (
              <Note>
                {projectCode
                  ? t("automations.builder.notify.department", {
                      name: w.departmentId ? b.names.department(w.departmentId) : "…",
                      code: projectCode,
                    })
                  : t("automations.builder.notify.departmentGeneral", {
                      name: w.departmentId ? b.names.department(w.departmentId) : "…",
                    })}
              </Note>
            )}
          </>
        ) : "projectRole" in w ? (
          <>
            <select
              aria-label={t("automations.builder.panel.aRole")}
              className={selectClass}
              value={w.projectRole}
              onChange={(e) => set({ who: { projectRole: e.target.value } })}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`automations.roles.${r}`)}
                </option>
              ))}
            </select>
            <Note>{t("automations.builder.panel.notifyRoleNote")}</Note>
          </>
        ) : (
          <PersonPicker
            label={t("automations.builder.panel.notifyWho")}
            describedBy={who.describedBy}
            invalid={who.invalid}
            path={path}
            value={w}
            onChange={(v) => set({ who: v })}
          />
        )}
        {who.error}
        {hint && <p className="pl-5 text-sm text-ink-muted">{hint}</p>}
      </Field>
      <TextField
        label={t("automations.builder.panel.message")}
        field="message"
        required
        multiline
        rows={3}
        value={step.text}
        onChange={(text) => set({ text })}
        path={path}
        problems={problems}
      />
    </Section>
  );
}

export function StartForm({ step, set, problems }: KindProps<"startAutomation">) {
  const { t } = useTranslation();
  const b = useBuilder();
  const p = useFieldProblem(problems, "automation");
  // R-J21: solo quelle che si possono gestire (chi accende ne diventa il proprietario).
  const choices = b.otherAutomations.filter(
    (a) => a.status === "active" && a.id !== b.automation.id && a.permissions.manage,
  );
  return (
    <Section title={t("automations.builder.panel.what")}>
      <Field label={t("automations.builder.panel.whichAutomation")} required>
        <select
          aria-label={t("automations.builder.panel.whichAutomation")}
          aria-describedby={p.describedBy}
          aria-invalid={p.invalid || undefined}
          className={selectClass}
          value={step.automationId}
          onChange={(e) => set({ automationId: e.target.value })}
        >
          <option value="" disabled>
            {t("automations.builder.panel.chooseAutomation")}
          </option>
          {step.automationId && !choices.some((a) => a.id === step.automationId) && (
            <option value={step.automationId}>
              {b.otherAutomations.find((a) => a.id === step.automationId)?.code ??
                t("automations.steps.anAutomation")}
            </option>
          )}
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </select>
        {p.error}
      </Field>
      <Note>{t("automations.builder.panel.startNote")}</Note>
    </Section>
  );
}
