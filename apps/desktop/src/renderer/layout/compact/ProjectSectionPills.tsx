import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useProject } from "../../data/queries";
import type { Project } from "../../data/types";
import { ProjectAlerts } from "../ProjectAlerts";
import {
  ONE_LINE,
  QueuePausedLine,
  SectionSignals,
  useProjectKind,
  useProjectSectionEntries,
} from "../ProjectColumn";

/** Il codice del progetto dall'indirizzo (`/p/:code/...`), o null fuori da un progetto. */
export function projectCodeOf(pathname: string): string | null {
  return /^\/p\/([^/]+)/.exec(pathname)?.[1]?.toUpperCase() ?? null;
}

/** La sezione dell'indirizzo dentro un progetto: il terzo segmento. */
function sectionOf(pathname: string): string | undefined {
  return pathname.split("/").filter(Boolean)[2];
}

/** Titolo della testata dentro un progetto: codice e nome. */
export function ProjectTitle({ code }: { code: string }) {
  const project = useProject(code).data;
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="num shrink-0">{project?.code ?? code}</span>
      {project && (
        <span className="min-w-0 truncate font-normal text-ink-muted">{project.name}</span>
      )}
    </span>
  );
}

/**
 * Gli avvisi del progetto, accanto al titolo: un «⋯» (sul Mac è la
 * campanella sulla riga del codice), così nella testata resta una sola
 * campanella, quella delle notifiche.
 */
export function ProjectMore({ code }: { code: string }) {
  const project = useProject(code).data;
  if (!project) return null;
  return <ProjectAlerts projectId={project.id} code={project.code} trigger="more" />;
}

/**
 * Le sezioni del progetto nel formato compatto (design «Dentro un
 * progetto»): pillole che scorrono di lato DENTRO il loro riquadro
 * (`data-scroll-x`), le stesse voci e gli stessi segnali della colonna di
 * oggi (`useProjectSectionEntries`), la attiva sempre portata in vista.
 */
export function ProjectSectionPills({ code }: { code: string }) {
  const project = useProject(code).data;
  if (!project) return null;
  return <Pills project={project} />;
}

/**
 * Gli avvisi del progetto sopra le pillole (design «Dentro un progetto»): il
 * tipo (cliente o interno) e la coda in pausa, come nella testata della
 * colonna di oggi.
 */
function ProjectNotices({ project }: { project: Project }) {
  const kind = useProjectKind(project);
  return (
    <div data-project-notices className="px-4 pt-1 pb-0.5">
      {kind && (
        <p data-project-kind title={kind} style={ONE_LINE} className="text-xs text-ink-muted">
          {kind}
        </p>
      )}
      <QueuePausedLine projectId={project.id} />
    </div>
  );
}

function Pills({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { sections, signals } = useProjectSectionEntries(project);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = sectionOf(pathname);
  const activeRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [active]);
  return (
    <div className="shrink-0 border-b border-rule bg-rail">
      <ProjectNotices project={project} />
      <nav
        aria-label={t("column.projectSections")}
        data-project-pills
        data-scroll-x
        className="overflow-x-auto [scrollbar-width:none]"
      >
        <ul className="flex w-max gap-1.5 px-3 py-1">
          {sections.map((s) => {
            const current = s.id === active;
            return (
              <li key={s.id} className="flex">
                <Link
                  ref={current ? activeRef : undefined}
                  {...(s.id === "docs"
                    ? { to: "/p/$code/docs", params: { code: project.code } }
                    : { to: "/p/$code/$section", params: { code: project.code, section: s.id } })}
                  data-section={s.id}
                  aria-current={current ? "page" : undefined}
                  className="flex min-h-11 items-center gap-2 rounded-full px-3.5 text-sm whitespace-nowrap text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=page]:bg-ink/10 aria-[current=page]:font-medium aria-[current=page]:text-ink"
                >
                  {t(`project.sections.${s.id}`)}
                  <SectionSignals id={s.id} signals={signals} />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
