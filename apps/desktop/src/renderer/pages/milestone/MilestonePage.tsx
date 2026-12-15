import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useToday } from "../../data/clock";
import { TODAY } from "../../data/dates";
import { useMilestones, usePeople, useProject, useTasks } from "../../data/queries";
import { useMilestoneActivity } from "../../data/queries/projectSettings";
import type { MilestoneActivityEntryView } from "../../data/model";
import { can, useViewer } from "../../data/viewing";
import { formatDate } from "../../notifications/time";
import { PageError } from "../../tasks-ui/PageStates";
import { DueDate } from "../../tasks-ui/TaskRow";
import { AutomationOriginLine } from "../automations/AutomationOrigin";
import { MilestonesDialog } from "../overview/MilestonesDialog";
import { TasksLink } from "../overview/links";
import { MilestoneFieldsSection } from "../task/CustomFieldsSection";
import { Section, ghostButton, smallSecondary } from "../task/parts";

/**
 * La pagina di un traguardo (`#/p/MKX/milestones/<id>`, Wilco 1d, D9): nome,
 * scadenza, stato, descrizione; i CAMPI dei gruppi dei traguardi (la sezione
 * della task, sul traguardo); le sue task; la sua storia (D5: per ora i cambi
 * dei campi). Nome, data e stato si modificano da «Manage milestones», che la
 * pagina apre: niente seconda strada per le stesse scritture. Un traguardo
 * che non c'è, o di un progetto che non si vede, risponde uguale.
 */
export function MilestonePage({ projectCode, milestoneId }: { projectCode: string; milestoneId: string }) {
  // «Oggi» avanza nella build app: a mezzanotte si ridisegna.
  useToday();
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const project = useProject(projectCode);
  const projectId = project.data?.id;
  const milestones = useMilestones(projectId);
  const tasks = useTasks(projectId ? { projectIds: [projectId] } : undefined);
  const [managing, setManaging] = useState(false);
  if (project.isError || milestones.isError) {
    return (
      <section className="p-8 compact:p-4">
        <PageError
          message={t("overview.milestones.page.error")}
          onRetry={() => void Promise.all([project.refetch(), milestones.refetch()])}
        />
      </section>
    );
  }
  if (project.isPending || (projectId && milestones.isPending)) {
    return (
      <section aria-busy="true" className="flex max-w-[960px] flex-col gap-4 p-8 compact:p-4 skeleton-breathe">
        <span role="status" className="sr-only">
          {t("taskUi.states.loading")}
        </span>
        <span className="h-3 w-32 rounded-sm bg-ink/8" />
        <span className="h-7 w-2/3 rounded-sm bg-ink/8" />
        <span className="h-24 rounded-lg bg-ink/6" />
      </section>
    );
  }
  const milestone = (milestones.data ?? []).find((m) => m.id === milestoneId);
  if (!project.data || !milestone) {
    return (
      <section className="p-8 compact:p-4">
        <p className="text-md text-ink-muted">{t("overview.milestones.page.notFound")}</p>
      </section>
    );
  }
  const canEdit = can(viewer, "tickets.edit", milestone.projectId);
  const own = (tasks.data ?? []).filter((x) => x.milestoneId === milestone.id);
  const overdue = !milestone.closed && !!milestone.dueDate && milestone.dueDate < TODAY;
  return (
    <section className="@container flex min-h-full flex-col pb-16 pl-8 compact:pl-4">
      <div className="flex w-full max-w-[960px] flex-col gap-6 pr-8 compact:pr-4">
        <header className="page-header flex flex-col gap-1.5 pb-1 [--page-header-pr:32px] [--page-header-pt:32px] compact:[--page-header-pr:16px] compact:[--page-header-pt:16px]">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            <span className="font-semibold text-ink">{t("overview.milestones.page.kicker")}</span>
            <span aria-hidden="true">·</span>
            <Link
              to="/p/$code/$section"
              params={{ code: projectCode, section: "overview" }}
              className="rounded-sm underline-offset-4 compact:min-h-11 compact:inline-flex compact:items-center hover:text-ink hover:underline"
            >
              {project.data.name}
            </Link>
            {canEdit && (
              <button type="button" className={`ml-auto ${ghostButton}`} onClick={() => setManaging(true)}>
                {t("overview.milestones.page.manage")}
              </button>
            )}
          </p>
          <h1 className="text-2xl font-semibold text-ink [overflow-wrap:anywhere]">{milestone.name}</h1>
          <p className="flex flex-wrap items-center gap-3 text-md text-ink-muted">
            <span className={milestone.closed ? "text-ink-muted" : "text-ink"}>
              {t(milestone.closed ? "overview.milestones.page.closed" : "overview.milestones.page.open")}
            </span>
            {milestone.dueDate ? (
              <DueDate date={milestone.dueDate} overdue={overdue} />
            ) : (
              <span className="text-sm text-ink-faint">{t("overview.milestones.page.noDate")}</span>
            )}
          </p>
          {milestone.description && (
            <p className="text-md text-ink [overflow-wrap:anywhere] whitespace-pre-wrap">{milestone.description}</p>
          )}
          {milestone.automationRef && (
            <AutomationOriginLine
              automationRef={milestone.automationRef}
              createdCode={milestone.id}
              kind="milestone"
              className="text-xs text-ink-muted"
            />
          )}
        </header>

        <MilestoneFieldsSection milestone={milestone} canEdit={canEdit} />

        <Section title={t("overview.milestones.page.tasks")}>
          {own.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("overview.milestones.page.noTasks")}</p>
          ) : (
            <ul aria-label={t("overview.milestones.page.tasks")} className="flex flex-col">
              {own.map((task) => (
                <li key={task.id} className="flex min-h-9 items-baseline gap-3 border-b border-rule py-1.5 compact:min-h-11">
                  <span className="num w-20 shrink-0 text-xs font-semibold text-ink-muted">{task.code}</span>
                  <Link
                    to="."
                    search={((prev: Record<string, unknown>) => ({ ...prev, task: task.code })) as never}
                    className="min-w-0 flex-1 truncate text-md text-ink underline-offset-4 hover:underline"
                  >
                    {task.title}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div>
            <TasksLink projectCode={projectCode} criteria={{ milestoneIds: [milestone.id] }} className={smallSecondary}>
              {t("overview.milestones.page.allTasks")}
            </TasksLink>
          </div>
        </Section>

        <MilestoneHistory milestoneId={milestone.id} />
      </div>
      {managing && <MilestonesDialog projectId={milestone.projectId} startWithNew={false} onClose={() => setManaging(false)} />}
    </section>
  );
}

/** La storia del traguardo (D5, decisa da 46): chi ha cambiato quale campo, da cosa a cosa, quando. */
function MilestoneHistory({ milestoneId }: { milestoneId: string }) {
  const { t, i18n } = useTranslation();
  const activity = useMilestoneActivity(milestoneId);
  const people = usePeople().data;
  const nameOf = (id: string | null) => (id ? (people?.find((p) => p.id === id)?.name ?? null) : null);
  const failed = activity.isError || (activity.data !== undefined && !activity.data.ok);
  const entries: MilestoneActivityEntryView[] = activity.data?.ok ? activity.data.entries : [];
  const value = (entry: MilestoneActivityEntryView, v: string | null) => {
    if (v === null) return "—";
    if (entry.fieldType === "boolean") return t(v === "true" ? "taskDetail.customFields.yes" : "taskDetail.customFields.no");
    return v;
  };
  return (
    <Section title={t("overview.milestones.page.history")}>
      {failed ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-critical">
          {t("overview.milestones.page.historyError")}
          <button type="button" className={ghostButton} onClick={() => void activity.refetch()}>
            {t("overview.milestones.page.retry")}
          </button>
        </p>
      ) : activity.isPending ? null : entries.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("overview.milestones.page.noHistory")}</p>
      ) : (
        <ol aria-label={t("overview.milestones.page.history")} className="flex flex-col gap-2">
          {[...entries].reverse().map((e) => {
            const who = nameOf(e.authorId) ?? t("overview.milestones.page.someone");
            const field = e.fieldLabel ?? e.field;
            return (
              <li key={e.id} data-history-entry={e.id} className="flex flex-col gap-0.5 text-sm">
                <span className="text-ink">
                  {t(e.confirmedDraft ? "overview.milestones.page.confirmedDraft" : "overview.milestones.page.changed", { who, field })}
                  {e.viaClaudeCode && <span className="text-ink-muted"> · {t("overview.milestones.page.viaClaudeCode")}</span>}
                </span>
                <span className="text-ink-muted [overflow-wrap:anywhere]">
                  {value(e, e.from)} → {value(e, e.to)} · {formatDate(e.at, i18n.language)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}
