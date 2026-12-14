import { useNavigate, useSearch } from "@tanstack/react-router";
import { useProjectClients } from "../../data/queries/projectSettings";
import { ClientMark } from "../../tasks-ui/ClientMark";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePeople, useProject, useRequests } from "../../data/queries";
import type { ProjectRequest, RequestStatus } from "../../data/types";
import { can, useViewer } from "../../data/viewing";
import { OPEN_REQUEST_STATUSES } from "../../domain/requests";
import { inputClass } from "../../tasks-ui/Dialog";
import { MenuGroup, RadioItem } from "../../tasks-ui/Menu";
import { PageEmpty, PageError, PageSkeleton } from "../../tasks-ui/PageStates";
import { Avatar } from "../../tasks-ui/PersonChip";
import { Chevron, MenuButton, primaryButton, secondaryButton } from "../tasks/controls";
import { SizeMark } from "../../tasks-ui/SizeMark";
import { RequestStatusLabel, UrgencyMark } from "./marks";
import { RefineView } from "./RefineView";
import { WhoCanLink } from "../../components/WhoCanLink";
import { featureIntegrated } from "../../data/integration";

/** L'ordine dei gruppi dell'elenco: prima ciò su cui si lavora ancora. */
export const REQUEST_STATUSES: readonly RequestStatus[] = [
  "new",
  "refining",
  "ready",
  "converted",
  "archived",
];

type StatusFilter = "open" | "all" | RequestStatus;
// Nel menu: prima «Open» e «All», poi i singoli stati.
const STATUS_FILTER_GROUPS: readonly (readonly StatusFilter[])[] = [
  ["open", "all"],
  REQUEST_STATUSES,
];

function matchesStatus(request: ProjectRequest, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return OPEN_REQUEST_STATUSES.includes(request.status);
  return request.status === filter;
}

function matchesText(request: ProjectRequest, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  return `${request.code}\n${request.title}\n${request.description}`.toLowerCase().includes(q);
}

/**
 * «Requests» di un progetto (il backlog di prima, rinominato): le idee e i
 * bisogni che chiunque nel progetto può mandare, e che il team trasforma in
 * task. Testata come Tasks (h1 col conteggio, sotto una riga che spiega a
 * cosa serve la pagina), riga dei comandi (stato, ricerca, «New request»
 * con `backlog.create`), poi l'elenco raggruppato per stato. Clic su una
 * richiesta → `?request=<id>`: il pannello lo monta il layout.
 */
export function RequestsPage({ projectCode }: { projectCode: string }) {
  const search = useSearch({ strict: false }) as { request?: string; refine?: string };
  // `?request=<id>&refine=1`: l'area di lavoro passa alla conversazione di refine.
  // Nella build app il refine è «in arrivo» (area 3): `?refine=1` resta il dettaglio.
  if (search.request && search.refine === "1" && featureIntegrated("refine")) {
    return <RefineView key={search.request} requestId={search.request} projectCode={projectCode} />;
  }
  return <RequestsList projectCode={projectCode} />;
}

function RequestsList({ projectCode }: { projectCode: string }) {
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { request?: string };
  const project = useProject(projectCode).data ?? undefined;
  const query = useRequests(project?.id ?? "");
  const requests = project ? query.data : undefined;
  const [status, setStatus] = useState<StatusFilter>("open");
  const [text, setText] = useState("");
  // Il cliente di progetto (4 dic 2026): un filtro locale; «none» = senza cliente.
  const [clientFilter, setClientFilter] = useState<string | null>(null);
  const clientsResult = useProjectClients(project?.id ?? "", { includeArchived: true }).data;
  const clients = clientsResult && clientsResult.ok ? clientsResult.items : [];
  const searchId = useId();

  const canCreate = !!project && can(viewer, "backlog.create", project.id);
  const filtered = useMemo(
    () =>
      (requests ?? []).filter(
        (r) =>
          matchesStatus(r, status) &&
          matchesText(r, text) &&
          (clientFilter === null || (r.clientId ?? "none") === clientFilter),
      ),
    [requests, status, text, clientFilter],
  );
  const byId = useMemo(() => new Map((requests ?? []).map((r) => [r.id, r])), [requests]);

  const setSearch = (patch: Record<string, unknown>) =>
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, ...patch }),
    } as never);
  const open = (r: ProjectRequest) => setSearch({ request: r.id, task: undefined });
  const newRequest = () => setSearch({ newRequest: projectCode });
  const clear = () => {
    setStatus("all");
    setText("");
  };

  let body;
  if (query.isError) {
    body = <PageError message={t("requests.states.error")} onRetry={() => void query.refetch()} />;
  } else if (!requests) {
    body = <PageSkeleton rows={6} />;
  } else if (requests.length === 0) {
    body = (
      <PageEmpty
        title={t("requests.states.emptyTitle")}
        body={
          canCreate ? (
            t("requests.states.emptyBody", { project: project?.name })
          ) : (
            <>
              {t("requests.states.emptyWho", { project: project?.name })}
              {project && (
                <>
                  {" "}
                  <WhoCanLink
                    action="addRequests"
                    projectId={project.id}
                    projectCode={project.code}
                  />
                </>
              )}
            </>
          )
        }
        action={
          canCreate ? (
            <button type="button" className={primaryButton} onClick={newRequest}>
              {t("requests.new")}
            </button>
          ) : undefined
        }
      />
    );
  } else if (filtered.length === 0) {
    body = (
      <PageEmpty
        title={t("requests.states.noMatchTitle")}
        body={t("requests.states.noMatchBody")}
        action={
          <button type="button" className={secondaryButton} onClick={clear}>
            {t("requests.states.clear")}
          </button>
        }
      />
    );
  } else {
    const groups = REQUEST_STATUSES.map((s) => {
      const rows = filtered
        .filter((r) => r.status === s)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (rows.length === 0) return null;
      const label = t(`requests.status.${s}`);
      return (
        <section key={s} aria-labelledby={`requests-${s}`}>
          <h2 id={`requests-${s}`} className="heading-group flex h-9 items-end gap-2 pb-2 pl-4">
            <span className="min-w-0 truncate">{label}</span>
            <span className="num font-normal tracking-normal text-ink-faint">{rows.length}</span>
          </h2>
          <div role="list" aria-label={label}>
            {rows.map((r) => (
              <RequestRow
                key={r.id}
                request={r}
                related={byId.get(r.mergedIntoId ?? r.similarToId ?? "")}
                current={search.request === r.id}
                onOpen={open}
              />
            ))}
          </div>
        </section>
      );
    });
    body = (
      <>
        <ColumnHeader />
        {groups}
      </>
    );
  }

  const title = t("project.sections.requests");
  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="page-header flex shrink-0 flex-col gap-3 pb-3 pl-8 [--page-header-pr:32px] [--page-header-pt:32px]">
        <div className="flex flex-col gap-1">
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="min-w-0 truncate text-2xl font-semibold text-ink">{title}</h1>
            {requests && (
              <span className="num text-lg text-ink-faint">
                <span aria-hidden="true">{filtered.length}</span>
                <span className="sr-only">{t("requests.count", { count: filtered.length })}</span>
              </span>
            )}
          </div>
          {project && (
            <p className="max-w-[72ch] text-sm text-ink-muted">
              {t("requests.intro", { project: project.name })}
            </p>
          )}
        </div>
        <div
          role="toolbar"
          aria-label={t("requests.commands")}
          className="flex flex-wrap items-center gap-x-3 gap-y-2"
        >
          <label htmlFor={searchId} className="sr-only">
            {t("requests.filter.search")}
          </label>
          <span className="flex w-60 min-w-0">
            <input
              id={searchId}
              type="search"
              value={text}
              placeholder={t("requests.filter.search")}
              onChange={(e) => setText(e.target.value)}
              className={`${inputClass} h-8 py-0 text-sm`}
            />
          </span>
          <MenuButton
            menuLabel={t("requests.filter.label")}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm text-ink-muted compact:h-11 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink aria-expanded:bg-ink/8"
            label={
              <>
                <span>{t("requests.filter.label")}:</span>
                <span className="font-medium text-ink">{filterName(t, status)}</span>
                <Chevron />
              </>
            }
          >
            {(close) =>
              STATUS_FILTER_GROUPS.map((group) => (
                <MenuGroup key={group[0]}>
                  {group.map((f) => (
                    <RadioItem
                      key={f}
                      checked={f === status}
                      onSelect={() => {
                        close();
                        setStatus(f);
                      }}
                    >
                      {filterName(t, f)}
                    </RadioItem>
                  ))}
                </MenuGroup>
              ))
            }
          </MenuButton>
          {clients.length > 0 && (
            <MenuButton
              menuLabel={t("clients.field.label")}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm text-ink-muted compact:h-11 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink aria-expanded:bg-ink/8"
              label={
                <>
                  <span>{t("clients.field.label")}:</span>
                  <span className="font-medium text-ink">
                    {clientFilter === null
                      ? t("requests.filter.all")
                      : clientFilter === "none"
                        ? t("clients.field.none")
                        : (clients.find((c) => c.id === clientFilter)?.name ?? "")}
                  </span>
                  <Chevron />
                </>
              }
            >
              {(close) => (
                <MenuGroup>
                  {[
                    { id: null, name: t("requests.filter.all") },
                    { id: "none", name: t("clients.field.none") },
                    ...clients
                      .filter((c) => !c.archivedAt || c.id === clientFilter)
                      .map((c) => ({ id: c.id, name: c.name })),
                  ].map((o) => (
                    <RadioItem
                      key={o.id ?? "all"}
                      checked={o.id === clientFilter}
                      onSelect={() => {
                        close();
                        setClientFilter(o.id);
                      }}
                    >
                      {o.name}
                    </RadioItem>
                  ))}
                </MenuGroup>
              )}
            </MenuButton>
          )}
          {canCreate && (
            <button type="button" className={`${primaryButton} ml-auto`} onClick={newRequest}>
              {t("requests.new")}
            </button>
          )}
        </div>
      </header>
      <div data-requests-body className="min-h-0 flex-1 overflow-auto border-t border-rule">
        {body}
      </div>
    </section>
  );
}

/**
 * Le intestazioni delle colonne, come quelle di Tasks (stesse larghezze di
 * `RequestRow`, stessi punti di rottura): qui non ordinano, dicono solo cosa
 * c'è in ogni colonna. Ferme in alto mentre l'elenco scorre.
 */
function ColumnHeader() {
  const { t } = useTranslation();
  const cell = "shrink-0 truncate text-xs font-medium text-ink-faint";
  return (
    <div aria-hidden="true" className="@container sticky top-0 z-10 border-b border-rule bg-ground">
      <div className="flex h-8 items-center gap-3 pr-3 pl-4">
        <span className="flex min-w-0 flex-1 items-center gap-3">
          <span className={`${cell} w-16`}>{t("requests.columns.code")}</span>
          <span className={`${cell} min-w-0`}>{t("requests.columns.title")}</span>
        </span>
        <span className={`${cell} w-[168px] @max-[700px]:w-11 @max-[700px]:invisible`}>
          {t("requests.columns.requestedBy")}
        </span>
        <span className={`${cell} w-[132px] @max-[560px]:w-4 @max-[560px]:invisible`}>
          {t("requests.columns.status")}
        </span>
        <span className={`${cell} w-[76px] @max-[560px]:w-3 @max-[560px]:invisible`}>
          {t("requests.columns.urgency")}
        </span>
        <span className={`${cell} w-10 text-center`}>{t("requests.columns.size")}</span>
        <span className="w-16 shrink-0 @max-[820px]:hidden" />
      </div>
    </div>
  );
}

function filterName(t: (key: string) => string, f: StatusFilter): string {
  return f === "open" || f === "all" ? t(`requests.filter.${f}`) : t(`requests.status.${f}`);
}

/**
 * Una richiesta nell'elenco, colonne fisse a destra come `TaskRow`: codice e titolo
 * (con «Similar to …» o «Merged into …» accanto, se c'è) · chi l'ha chiesta
 * · stato · urgenza · task nate. Stretta, la riga lascia prima il conteggio
 * delle task, poi i nomi (restano le iniziali e i segni).
 */
function RequestRow({
  request,
  related,
  current,
  onOpen,
}: {
  request: ProjectRequest;
  related: ProjectRequest | undefined;
  current: boolean;
  onOpen: (r: ProjectRequest) => void;
}) {
  const { t } = useTranslation();
  const people = usePeople().data;
  const requesters = request.requesterIds.map((id) => people?.find((p) => p.id === id));
  const times = request.requesterIds.length;
  const names = requesters.map((p) => p?.name ?? "").filter(Boolean);
  const who =
    times > 1 ? t("requests.requestedTimes", { count: times }) : (requesters[0]?.name ?? "");
  const note = related
    ? request.mergedIntoId
      ? t("requests.mergedInto", { title: related.title })
      : t("requests.similarTo", { title: related.title })
    : null;
  // Le task che esistono ancora (area 10a: senza le eliminate), dal livello dati.
  const tasks = request.taskCount ?? request.taskIds.length;
  return (
    <div
      role="listitem"
      data-request-row={request.id}
      onClick={(e) => {
        if (!(e.target as Element).closest("button, a")) onOpen(request);
      }}
      className={`@container relative cursor-default border-b border-rule transition-colors duration-[var(--duration-fast)] ease-out has-[[data-row-open]:focus-visible]:outline-2 has-[[data-row-open]:focus-visible]:-outline-offset-2 has-[[data-row-open]:focus-visible]:outline-focus ${current ? "bg-ink/10" : "hover:bg-ink/4"}`}
    >
      <div className="flex h-9 items-center gap-3 pr-3 pl-4 compact:h-11">
        <button
          type="button"
          data-row-open
          aria-current={current ? "true" : undefined}
          title={request.title}
          onClick={() => onOpen(request)}
          className="flex min-w-0 flex-1 items-baseline gap-3 text-left outline-none after:absolute after:inset-0"
        >
          <span className="num w-16 shrink-0 text-xs font-semibold tracking-[0.02em] text-ink">
            {request.code}
          </span>
          <span className="min-w-0 truncate text-md text-ink">{request.title}</span>
          {request.clientId && (
            <ClientMark projectId={request.projectId} clientId={request.clientId} />
          )}
          {note && (
            <span
              data-request-note
              title={note}
              className="min-w-16 shrink-[3] truncate text-sm text-ink-faint"
            >
              {note}
            </span>
          )}
        </button>
        <span
          title={t("requests.requestedBy", { names: names.join(", ") })}
          className="relative flex w-[168px] shrink-0 items-center gap-2 @max-[700px]:w-11"
        >
          {/* Una persona sola per riga: i dischi sovrapposti si confondono; tutti i nomi sono nel `title` e nel pannello. */}
          <Avatar person={requesters[0]} />
          <span className="min-w-0 truncate text-sm text-ink-muted @max-[700px]:sr-only">
            {who}
          </span>
          {times > 1 && (
            <span
              aria-hidden="true"
              className="num hidden text-xs text-ink-faint @max-[700px]:inline"
            >
              +{times - 1}
            </span>
          )}
        </span>
        <span className="relative flex w-[132px] shrink-0 @max-[560px]:w-4">
          <RequestStatusLabel
            status={request.status}
            done={request.done === true}
            nameClassName="@max-[560px]:sr-only"
          />
        </span>
        <span className="relative flex w-[76px] shrink-0 @max-[560px]:w-3">
          <UrgencyMark
            urgency={request.urgency}
            urgent={request.urgent}
            nameClassName="@max-[560px]:sr-only"
          />
        </span>
        <span className="relative flex w-10 shrink-0 justify-center">
          <SizeMark size={request.size ?? null} />
        </span>
        <span className="relative w-16 shrink-0 text-right text-sm text-ink-muted @max-[820px]:hidden">
          {tasks > 0 ? (
            <span className="num">{t("requests.tasks", { count: tasks })}</span>
          ) : (
            <span className="text-ink-faint" title={t("requests.noTasks")}>
              <span aria-hidden="true">—</span>
              <span className="sr-only">{t("requests.noTasks")}</span>
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
