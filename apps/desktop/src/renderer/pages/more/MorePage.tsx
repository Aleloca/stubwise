import { Link, Navigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { administersSomething, canSeeAdmin } from "../../data/adminSections";
import { landingSearch } from "../../data/integration";
import {
  useMyAutomationApprovals,
  usePinnedFilters,
  useSavedFilters,
  useVaultEntry,
} from "../../data/queries";
import { can, useViewer } from "../../data/viewing";
import { useCompact } from "../../layout/compact";
import {
  AutomationsIcon,
  CalendarIcon,
  ClaudeIcon,
  DriveIcon,
  VaultIcon,
} from "../../layout/icons";
import { ProfileContent } from "../../layout/ProfileMenu";
import { usePendingAnswers } from "../home/pendingAnswers";

/** Una riga di Altro: 44 px e oltre, tutta toccabile. */
const rowClass =
  "flex min-h-11 items-center gap-3 px-4 text-[15px] text-ink outline-none active:bg-ink/10 focus-visible:bg-ink/6";

function Row({
  to,
  search,
  params,
  icon,
  label,
  signal,
}: {
  to: string;
  search?: Record<string, unknown>;
  params?: Record<string, string>;
  icon?: ReactNode;
  label: string;
  /** Un segnale per chi guarda (il pallino del binario), detto anche a parole. */
  signal?: string | undefined;
}) {
  return (
    <li className="border-b border-rule last:border-b-0">
      <Link
        to={to as never}
        search={search as never}
        params={params as never}
        aria-label={signal ? `${label} · ${signal}` : label}
        className={rowClass}
      >
        <span aria-hidden="true" className="grid size-5 place-items-center text-ink-muted">
          {icon}
        </span>
        <span aria-hidden="true" className="min-w-0 flex-1 truncate">
          {label}
        </span>
        {signal && (
          <span aria-hidden="true" data-signal className="size-2.5 rounded-full bg-ink" />
        )}
      </Link>
    </li>
  );
}

function Group({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      {label && <h2 className="heading-group px-4 pt-5 pb-1.5">{label}</h2>}
      <ul className="border-y border-rule bg-surface">{children}</ul>
    </section>
  );
}

/**
 * «Altro» del formato compatto (design, «Barra in basso»): tutto ciò che sul
 * Mac sta nel binario e nella colonna personale e non ha una voce sua nella
 * barra in basso, poi il profilo ed «Esci». È una rotta (`/more`) perché ‹ e
 * il tasto indietro funzionino. Sopra la soglia non esiste: rimanda alla
 * Home (un link aperto dal Mac, o il telefono girato e poi il Mac).
 */
export function MorePage() {
  const compact = useCompact();
  if (!compact) return <Navigate to="/home" search={landingSearch()} replace />;
  return <MoreList />;
}

function MoreList() {
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const vault = useVaultEntry().data;
  const answering = usePendingAnswers();
  const automationsWaiting = (useMyAutomationApprovals().data ?? []).filter(
    (d) => !answering.has(d.runId),
  ).length;
  const filters = useSavedFilters();
  const pinned = usePinnedFilters();
  const pinnedFilters = (pinned.data ?? []).flatMap((id) => {
    const f = filters.data?.find((x) => x.id === id);
    return f ? [f] : [];
  });
  return (
    <div data-more className="flex flex-col pb-6">
      <h1 className="sr-only">{t("compact.more")}</h1>
      <Group>
        <Row to="/calendar" icon={<CalendarIcon />} label={t("nav.calendar")} />
        <Row to="/drive" icon={<DriveIcon />} label={t("nav.drive")} />
        <Row to="/claude" icon={<ClaudeIcon />} label={t("nav.claude")} />
        <Row
          to="/automations"
          icon={<AutomationsIcon />}
          label={t("nav.automations")}
          signal={
            automationsWaiting > 0
              ? t("rail.automationsWaiting", { count: automationsWaiting })
              : undefined
          }
        />
        {vault?.show && (
          <Row
            to="/vault"
            icon={<VaultIcon />}
            label={t("nav.vault")}
            signal={vault.waitingMe ? t("rail.vaultWaiting") : undefined}
          />
        )}
      </Group>
      <Group label={t("compact.mine")}>
        <Row to="/home" search={{ view: "week" }} label={t("column.subviews.home.week")} />
        {pinnedFilters.map((f) => (
          <Row key={f.id} to="/filters/$id" params={{ id: f.id }} label={f.name} />
        ))}
        <Row to="/filters" label={t("column.allFilters")} />
        {can(viewer, "planning.others") && <Row to="/planning" label={t("column.planning")} />}
      </Group>
      <Group label={t("compact.settings")}>
        <Row to="/preferences" label={t("nav.preferences")} />
        {canSeeAdmin(viewer) && (
          <Row
            to="/admin"
            label={administersSomething(viewer) ? t("nav.admin") : t("nav.people")}
          />
        )}
      </Group>
      <section aria-label={t("rail.profile")} className="mt-5 border-y border-rule bg-surface p-2">
        <ProfileContent onDone={() => {}} linkClass={`${rowClass} rounded-md px-2`} links={false} />
      </section>
    </div>
  );
}
