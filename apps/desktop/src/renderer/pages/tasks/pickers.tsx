import { entersGuardedFamily } from "../../domain/blocks";
import { blockRefusalText, useBlockedReason } from "../../tasks-ui/blocked";
import { isAssignableIn } from "../../data/assignable";
import { planRefusalOf } from "../planning/planRefusal";
import { useTranslation } from "react-i18next";
import { useCloseGuard } from "./closeGuard";
import {
  usePeople,
  useProjects,
  useProjectStatuses,
  useTaskWrite,
  useUpdateTask,
  type TaskWrite,
} from "../../data/queries";
import type { Milestone, Person, ProjectStatus, Task, TaskPatch, TaskSize } from "../../data/types";
import { addWeeks, currentWeek, shortWeekIn, weekLabel } from "../../domain/weeks";
import i18n from "../../i18n";
import { MenuGroup, RadioItem } from "../../tasks-ui/Menu";
import { PROJECT_COMPANY_ROLES, type ProjectCompanyRole } from "@stubwise/shared";
import { Avatar, PersonChip, personName } from "../../tasks-ui/PersonChip";
import { FamilySign, StatusLabel } from "../../tasks-ui/StatusLabel";
import { useToast } from "../../tasks-ui/Toast";
import { Chevron, MenuButton } from "./controls";
import { useCurrentWeek } from "../../data/clock";
import { claudeRunText } from "../../tasks-ui/claudeRun";

// Le scelte di un campo di task, come voci di menu: le usano il menu in riga
// dell'elenco e la barra delle azioni in blocco.

const SIZES: TaskSize[] = ["XS", "S", "M", "L", "XL"];

/** Le settimane che si possono scegliere: da due prima di questa a otto dopo. */
export function weekChoices(): string[] {
  return Array.from({ length: 11 }, (_, i) => addWeeks(currentWeek(), i - 2));
}

/**
 * «W43» / «S43» da «2026-W43», nella lingua di adesso: la convenzione unica
 * di `shortWeekIn` (M2 della revisione finale dell'area 10a).
 */
export function shortWeek(week: string): string {
  return shortWeekIn(i18n.t.bind(i18n), week);
}

/**
 * Gli assegnatari possibili di un progetto: i membri (Claude compreso), per
 * nome. Una persona disattivata non c'è (il campo lo calcola il livello dati).
 */
export function useProjectMembers(projectId: string | undefined): Person[] | undefined {
  const projects = useProjects().data;
  const people = usePeople().data;
  if (!projectId || !projects || !people) return undefined;
  // I membri, e Claude dove si assegna (nella build app: `claudeAssignableProjectIds`).
  const project = projects.find((p) => p.id === projectId);
  return people
    .filter((p) => isAssignableIn(p, project) && !p.deactivated)
    .sort((a, b) => Number(a.isClaude) - Number(b.isClaude) || a.name.localeCompare(b.name));
}

export function StatusOptions({
  statuses,
  current,
  onPick,
  blockedReason,
}: {
  statuses: ProjectStatus[];
  current?: string;
  onPick: (statusId: string) => void;
  /**
   * Sviluppo prodotti, fetta 2 (D11): la task è bloccata. Gli stati che la farebbero ENTRARE in
   * active o closed da un'altra famiglia sono spenti, con questo motivo.
   */
  blockedReason?: string | null;
}) {
  const from = statuses.find((s) => s.id === current)?.family;
  return (
    <>
      {statuses.map((s) => (
        <RadioItem
          key={s.id}
          checked={s.id === current}
          onSelect={() => onPick(s.id)}
          disabled={!!blockedReason && entersGuardedFamily(from, s.family)}
          reason={blockedReason ?? undefined}
        >
          <FamilySign family={s.family} />
          <span className="min-w-0 truncate" title={s.name}>
            {s.name}
          </span>
        </RadioItem>
      ))}
    </>
  );
}

export function AssigneeOptions({
  people,
  current,
  onPick,
}: {
  people: Person[];
  current?: string | null;
  onPick: (personId: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <RadioItem checked={current === null} onSelect={() => onPick(null)}>
        <Avatar person={null} />
        <span className="text-ink-muted">{t("taskUi.unassigned")}</span>
      </RadioItem>
      {people.map((p) => (
        <RadioItem key={p.id} checked={p.id === current} onSelect={() => onPick(p.id)}>
          <Avatar person={p} />
          <span className="min-w-0 truncate">{p.name}</span>
        </RadioItem>
      ))}
    </>
  );
}

export function WeekOptions({
  current,
  onPick,
}: {
  current?: string | null;
  onPick: (week: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useCurrentWeek();
  return (
    <>
      <RadioItem checked={current === null} onSelect={() => onPick(null)}>
        <span className="text-ink-muted">{t("tasks.bulk.noWeek")}</span>
      </RadioItem>
      {weekChoices().map((w) => (
        <RadioItem key={w} checked={w === current} onSelect={() => onPick(w)}>
          <span className="num w-9 shrink-0 font-semibold">{shortWeek(w)}</span>
          <span className="num text-ink-muted">
            {w === now
              ? t("tasks.bulk.thisWeek", { week: weekLabel(w, i18n.language) })
              : weekLabel(w, i18n.language)}
          </span>
        </RadioItem>
      ))}
    </>
  );
}

/**
 * Le aziende VIVE del progetto fra cui scegliere (4 dic 2026; sviluppo prodotti, fetta 3: coi
 * ruoli). «Nessuna azienda» la toglie. Il ruolo si vede sempre accanto al nome
 * (review della #221, D5); con più ruoli fra le aziende, raggruppate per il
 * PRIMO (l'ordine canonico). Dà da sé i suoi gruppi, al primo livello del menu:
 * chi la usa non la avvolge in un altro `MenuGroup` (niente gruppi annidati).
 */
export function ClientOptions({
  clients,
  current,
  onPick,
}: {
  clients: { id: string; name: string; roles?: readonly ProjectCompanyRole[] }[];
  current?: string | null;
  onPick: (clientId: string | null) => void;
}) {
  const { t } = useTranslation();
  const item = (c: (typeof clients)[number]) => (
    <RadioItem key={c.id} checked={c.id === current} onSelect={() => onPick(c.id)}>
      <span className="min-w-0 truncate" title={c.name}>
        {c.name}
      </span>
      {(c.roles ?? ["client"]).length > 0 && (
        <span data-company-roles className="ml-auto shrink-0 pl-2 text-xs text-ink-muted">
          {(c.roles ?? ["client"]).map((r) => t(`clients.roles.${r}`)).join(" · ")}
        </span>
      )}
    </RadioItem>
  );
  // Il primo ruolo NOTO; un'azienda coi soli ruoli che l'app non conosce va in un gruppo a parte, senza intestazione.
  const first = (c: (typeof clients)[number]) => (c.roles === undefined ? "client" : c.roles[0]);
  const groups: { role: ProjectCompanyRole | null; items: typeof clients }[] = [
    ...PROJECT_COMPANY_ROLES.map((role) => ({ role, items: clients.filter((c) => first(c) === role) })),
    { role: null, items: clients.filter((c) => first(c) === undefined) },
  ].filter((g) => g.items.length > 0);
  const none = (
    <RadioItem checked={!current} onSelect={() => onPick(null)}>
      <span className="text-ink-muted">{t("clients.field.none")}</span>
    </RadioItem>
  );
  // Un solo ruolo fra tutte: un gruppo solo, senza intestazione.
  if (groups.length <= 1)
    return (
      <MenuGroup>
        {none}
        {clients.map(item)}
      </MenuGroup>
    );
  return (
    <>
      <MenuGroup>{none}</MenuGroup>
      {groups.map((g) => (
        <MenuGroup key={g.role ?? "other"} label={g.role ? t(`clients.roles.${g.role}`) : undefined}>
          {g.items.map(item)}
        </MenuGroup>
      ))}
    </>
  );
}

export function MilestoneOptions({
  milestones,
  current,
  onPick,
}: {
  milestones: Milestone[];
  current?: string | null;
  onPick: (milestoneId: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <RadioItem checked={current === null} onSelect={() => onPick(null)}>
        <span className="text-ink-muted">{t("tasks.groups.noMilestone")}</span>
      </RadioItem>
      {milestones
        .filter((m) => !m.closed)
        .map((m) => (
          <RadioItem key={m.id} checked={m.id === current} onSelect={() => onPick(m.id)}>
            <span className="min-w-0 truncate" title={m.name}>
              {m.name}
            </span>
          </RadioItem>
        ))}
    </>
  );
}

export function SizeOptions({
  current,
  onPick,
}: {
  current?: TaskSize | null;
  onPick: (size: TaskSize | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <RadioItem checked={current === null} onSelect={() => onPick(null)}>
        <span className="text-ink-muted">{t("taskUi.size.none")}</span>
      </RadioItem>
      {SIZES.map((s) => (
        <RadioItem key={s} checked={s === current} onSelect={() => onPick(s)}>
          <span className="num font-semibold">{s}</span>
        </RadioItem>
      ))}
    </>
  );
}

// --- modifica in riga -----------------------------------------------------------

const cellButton =
  "group/cell -mx-1.5 flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 aria-expanded:bg-ink/8";

/** Cambia un campo di una task subito; se non riesce, torna com'era e lo dice. */
export function useInlineUpdate() {
  const { t } = useTranslation();
  const toast = useToast();
  const update = useUpdateTask();
  return (task: Task, patch: TaskPatch) =>
    update.mutate(
      { id: task.id, patch },
      {
        // Assegnato a Claude ma il lavoro non è partito: la frase del codice.
        onSuccess: (updated) => {
          const text = claudeRunText(t, updated);
          if (text) toast.error(text);
        },
        // Claude a chi non ne può avviare il lavoro (area 3, 3e): la sua frase.
        onError: (error) =>
          toast.error(
            planRefusalOf(error) === "claude_assign_forbidden"
              ? t("planning.refused.claude_assign_forbidden", { code: task.code })
              : // Sviluppo prodotti, fetta 2: il blocco vero e la data di inizio dicono il loro perché.
                (blockRefusalText(t, error, task.code) ?? t("tasks.list.changeFailed", { code: task.code })),
          ),
      },
    );
}

/**
 * Una scrittura dedicata della task (seguire, ferma, allegati, collegamenti):
 * `preview` è il cambio che si vede subito, come per `useInlineUpdate`.
 * `onError` sostituisce l'avviso di sempre (gli allegati spenti dicono altro).
 */
export function useInlineWrite() {
  const { t } = useTranslation();
  const toast = useToast();
  const write = useTaskWrite();
  return (task: Task, w: TaskWrite, preview: TaskPatch, onError?: (error: unknown) => void) =>
    write.mutate(
      { id: task.id, write: w, preview },
      {
        onError: (error) =>
          onError ? onError(error) : toast.error(blockRefusalText(t, error, task.code) ?? t("tasks.list.changeFailed", { code: task.code })),
      },
    );
}

/** Le voci dello stato di una task bloccata, spente col motivo (Sviluppo prodotti, fetta 2, D11). */
function BlockedStatusOptions({ task, statuses, onPick }: { task: Task; statuses: ProjectStatus[]; onPick: (statusId: string) => void }) {
  const blocked = useBlockedReason(task);
  return <StatusOptions statuses={statuses} current={task.statusId} blockedReason={blocked} onPick={onPick} />;
}

/** Lo stato di una task nell'elenco, modificabile: il segno, il nome e il menu degli stati. */
export function InlineStatus({ task }: { task: Task }) {
  const { t } = useTranslation();
  const statuses = useProjectStatuses(task.projectId).data;
  const status = statuses?.find((s) => s.id === task.statusId);
  const change = useInlineUpdate();
  // Fetta 4b (P2): chiudere con bozze di Claude da confermare chiede conferma.
  const closeGuard = useCloseGuard();
  const pick = (statusId: string) => {
    if (statusId !== task.statusId) closeGuard.guard([task], statuses?.find((s) => s.id === statusId), () => change(task, { statusId }));
  };
  if (!statuses || !status) return null;
  return (
    <>
    {closeGuard.dialog}
    <MenuButton
      menuLabel={t("tasks.list.statusMenu", { code: task.code })}
      ariaLabel={t("tasks.list.changeStatus", { code: task.code, name: status.name })}
      className={cellButton}
      label={
        <>
          <StatusLabel status={status} nameClassName="@max-[560px]:sr-only" />
          <span className="opacity-0 group-hover/cell:opacity-100 group-aria-expanded/cell:opacity-100 @max-[560px]:hidden">
            <Chevron />
          </span>
        </>
      }
    >
      {(close) => (
        <MenuGroup>
          {/* L'hook del motivo solo per una task bloccata (review della #220, D5): una riga non bloccata non legge la lista. */}
          {task.blockedBy ? (
            <BlockedStatusOptions
              task={task}
              statuses={statuses}
              onPick={(statusId) => {
                close();
                pick(statusId);
              }}
            />
          ) : (
            <StatusOptions
              statuses={statuses}
              current={task.statusId}
              onPick={(statusId) => {
                close();
                pick(statusId);
              }}
            />
          )}
        </MenuGroup>
      )}
    </MenuButton>
    </>
  );
}

/** L'assegnatario di una task nell'elenco, modificabile: fra i membri del progetto. */
export function InlineAssignee({ task }: { task: Task }) {
  const { t } = useTranslation();
  const members = useProjectMembers(task.projectId);
  const people = usePeople().data;
  const change = useInlineUpdate();
  if (!members) return <PersonChip personId={task.assigneeId} />;
  const assignee = people?.find((p) => p.id === task.assigneeId);
  // R.1414: un assegnatario che l'elenco non ha è chi guarda non conosce: «Someone».
  const name = assignee
    ? personName(t, assignee)
    : task.assigneeId
      ? t("taskUi.someone")
      : t("taskUi.unassigned");
  return (
    <MenuButton
      menuLabel={t("tasks.list.assigneeMenu", { code: task.code })}
      ariaLabel={t("tasks.list.changeAssignee", { code: task.code, name })}
      wrapperClassName="flex w-full min-w-0"
      className={`${cellButton} w-[calc(100%+12px)] max-w-none`}
      label={<PersonChip personId={task.assigneeId} nameClassName="@max-[760px]:sr-only" />}
    >
      {(close) => (
        <MenuGroup>
          <AssigneeOptions
            people={members}
            current={task.assigneeId}
            onPick={(assigneeId) => {
              close();
              if (assigneeId !== task.assigneeId) change(task, { assigneeId });
            }}
          />
        </MenuGroup>
      )}
    </MenuButton>
  );
}
