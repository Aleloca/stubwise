import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useToday } from "../../data/clock";
import { TODAY } from "../../data/dates";
import { useMilestones, usePeople, useProject, useTasks } from "../../data/queries";
import { useMilestoneActivity } from "../../data/queries/projectSettings";
import type { MilestoneActivityEntryView } from "../../data/model";
import { can, useViewer } from "../../data/viewing";
import { PageError } from "../../tasks-ui/PageStates";
import { DueDate } from "../../tasks-ui/TaskRow";
import { AutomationOriginLine } from "../automations/AutomationOrigin";
import { MilestonesDialog } from "../overview/MilestonesDialog";
import { MilestoneDriveFolderSection } from "./MilestoneDriveFolder";
import { TasksLink } from "../overview/links";
import { authorLabel, When } from "../task/ActivityFeed";
import { MilestoneFieldsSection, customChangeText, usePersonLabel } from "../task/CustomFieldsSection";
import { Section, ghostButton, smallSecondary } from "../task/parts";

/**
 * La pagina di un traguardo (`#/p/MKX/milestones/<id>`, sviluppo prodotti, fetta 1d, D9): nome,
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
  const navigate = useNavigate();
  const project = useProject(projectCode);
  const projectId = project.data?.id;
  // Senza l'id del progetto si aspetta: `undefined` leggerebbe tutta l'istanza (review della #218, K3).
  const milestones = useMilestones(projectId, { enabled: !!projectId });
  const [managing, setManaging] = useState(false);
  // L'errore a tutta pagina solo se non c'è niente da mostrare (K5): un aggiornamento fallito tiene la pagina.
  if (project.isError || (milestones.isError && !milestones.data)) {
    return (
      <section className="p-8 compact:p-4">
        <PageError
          message={t("overview.milestones.page.error")}
          onRetry={() => void Promise.all([project.refetch(), milestones.refetch()])}
        />
      </section>
    );
  }
  if (project.isPending || (projectId && !milestones.data)) {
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
      <section className="flex flex-col items-start gap-3 p-8 compact:p-4">
        <p className="text-md text-ink-muted">{t("overview.milestones.page.notFound")}</p>
        {project.data && (
          <Link to="/p/$code/$section" params={{ code: projectCode, section: "overview" }} className={smallSecondary}>
            {t("overview.milestones.page.backToOverview")}
          </Link>
        )}
      </section>
    );
  }
  const canEdit = can(viewer, "tickets.edit", milestone.projectId);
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
              className="min-w-0 max-w-full truncate rounded-sm underline-offset-4 compact:inline-flex compact:min-h-11 compact:items-center hover:text-ink hover:underline"
            >
              {/* Il testo in uno span: in un link flex un nodo di testo anonimo non prende l'ellissi (R2). */}
              <span className="min-w-0 truncate">{project.data.name}</span>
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
        {/* Sviluppo prodotti, fetta 5: la cartella Google del traguardo (`drive.manage` per crearla, legarla, spostarla). */}
        <MilestoneDriveFolderSection
          milestone={milestone}
          milestones={milestones.data ?? []}
          canManage={can(viewer, "drive.manage", milestone.projectId)}
        />
        <MilestoneTasks projectCode={projectCode} projectId={milestone.projectId} milestoneId={milestone.id} />
        <MilestoneHistory milestoneId={milestone.id} />
      </div>
      {managing && (
        <MilestonesDialog
          projectId={milestone.projectId}
          startWithNew={false}
          onClose={() => setManaging(false)}
          // Il traguardo di questa pagina eliminato: si torna alla panoramica del progetto (K5).
          onDeleted={(id) => {
            if (id !== milestoneId) return;
            setManaging(false);
            void navigate({ to: "/p/$code/$section", params: { code: projectCode, section: "overview" } });
          }}
        />
      )}
    </section>
  );
}

/** Le task del traguardo, filtrate per progetto e traguardo nella lettura stessa (K3), con caricamento ed errore (K4). */
function MilestoneTasks({ projectCode, projectId, milestoneId }: { projectCode: string; projectId: string; milestoneId: string }) {
  const { t } = useTranslation();
  const tasks = useTasks({ projectIds: [projectId], milestoneIds: [milestoneId] });
  const own = (tasks.data ?? []).filter((x) => x.milestoneId === milestoneId);
  return (
    <Section title={t("overview.milestones.page.tasks")} level={2}>
      {tasks.isError && !tasks.data ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-critical">
          {t("overview.milestones.page.tasksError")}
          <button type="button" className={ghostButton} onClick={() => void tasks.refetch()}>
            {t("overview.milestones.page.retry")}
          </button>
        </p>
      ) : tasks.isPending ? (
        <p className="text-sm text-ink-faint">{t("overview.milestones.page.loading")}</p>
      ) : own.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("overview.milestones.page.noTasks")}</p>
      ) : (
        <ul aria-label={t("overview.milestones.page.tasks")} className="flex flex-col">
          {own.map((task) => (
            <li key={task.id} className="relative flex min-h-9 items-baseline gap-3 border-b border-rule py-1.5 compact:min-h-11 compact:items-center">
              <span className="num w-20 shrink-0 text-xs font-semibold text-ink-muted">{task.code}</span>
              {/* Il link copre la riga intera (come nel blocco della Home): un bersaglio comodo dal telefono (K2). */}
              <Link
                to="."
                search={((prev: Record<string, unknown>) => ({ ...prev, task: task.code })) as never}
                className="min-w-0 flex-1 truncate text-md text-ink underline-offset-4 outline-none after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
              >
                {task.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div>
        <TasksLink projectCode={projectCode} criteria={{ milestoneIds: [milestoneId] }} className={smallSecondary}>
          {t("overview.milestones.page.allTasks")}
        </TasksLink>
      </div>
    </Section>
  );
}

/**
 * La storia del traguardo (D5, decisa da 46): chi ha cambiato quale campo, da
 * cosa a cosa, quando; chi l'ha fatto e l'ora come nella storia della task
 * (`authorLabel`, `When`: «System», «… via Claude Code», K7).
 */
function MilestoneHistory({ milestoneId }: { milestoneId: string }) {
  const { t } = useTranslation();
  const activity = useMilestoneActivity(milestoneId);
  const people = usePeople().data;
  const nameOf = usePersonLabel();
  const failed = activity.isError || (activity.data !== undefined && !activity.data.ok);
  const entries: MilestoneActivityEntryView[] = activity.data?.ok ? activity.data.entries : [];
  const value = (entry: MilestoneActivityEntryView, v: string | null) => {
    if (v === null) return "—";
    // Sì/no, una persona per nome, una tabella col numero delle righe (Sviluppo prodotti, fetta 1e, D6).
    return customChangeText(t, entry.fieldType, v, nameOf);
  };
  return (
    <Section title={t("overview.milestones.page.history")} level={2}>
      {failed ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-critical">
          {t("overview.milestones.page.historyError")}
          <button type="button" className={ghostButton} onClick={() => void activity.refetch()}>
            {t("overview.milestones.page.retry")}
          </button>
        </p>
      ) : activity.isPending ? (
        <p className="text-sm text-ink-faint">{t("overview.milestones.page.loading")}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("overview.milestones.page.noHistory")}</p>
      ) : (
        <ol aria-label={t("overview.milestones.page.history")} className="flex flex-col gap-2">
          {[...entries].reverse().map((e) => {
            const name = (e.authorId ? people?.find((p) => p.id === e.authorId)?.name : undefined) ?? t("taskDetail.activity.system");
            const who = authorLabel(e, name, t);
            const field = e.fieldLabel ?? e.field;
            return (
              <li key={e.id} data-history-entry={e.id} className="flex flex-col gap-0.5 text-sm">
                <span className="flex flex-wrap items-baseline gap-2">
                  <span className="text-ink">
                    {t(e.confirmedDraft ? "overview.milestones.page.confirmedDraft" : "overview.milestones.page.changed", { who, field })}
                  </span>
                  <When at={e.at} />
                </span>
                <span className="text-ink-muted [overflow-wrap:anywhere]">
                  {value(e, e.from)} → {value(e, e.to)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}
