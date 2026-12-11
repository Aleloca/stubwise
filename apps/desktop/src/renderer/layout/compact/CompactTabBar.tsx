import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  useChatSignal,
  useMailProposalDecisions,
  useMyAutomationApprovals,
  useVaultEntry,
  useWaitingOnMe,
} from "../../data/queries";
import { usePendingAnswers } from "../../pages/home/pendingAnswers";
import { AllProjectsIcon, ChatIcon, HomeIcon, MailIcon, MoreIcon } from "../icons";
import { COMPACT_TABS, tabOf, type CompactTab } from "./compactRoutes";

const ICONS: Record<CompactTab, ReactNode> = {
  home: <HomeIcon />,
  mail: <MailIcon />,
  chat: <ChatIcon />,
  projects: <AllProjectsIcon />,
  more: <MoreIcon />,
};

/**
 * I pallini delle voci, gli stessi del binario: Chat (menzioni e risposte per
 * te), Posta (proposte da decidere), Progetti (qualcosa ti aspetta), Altro
 * (accessi della Cassaforte da confermare, decisioni delle automazioni).
 */
function useTabSignals(): Partial<Record<CompactTab, string>> {
  const { t } = useTranslation();
  const chatNews = useChatSignal().data === true;
  const mailWaiting = (useMailProposalDecisions().data ?? []).filter(
    (v) => v.proposal.source !== "calendar",
  ).length;
  const waiting = useWaitingOnMe();
  const answering = usePendingAnswers();
  const automationsWaiting = (useMyAutomationApprovals().data ?? []).filter(
    (d) => !answering.has(d.runId),
  ).length;
  const vault = useVaultEntry().data;
  const more = [
    vault?.show && vault.waitingMe ? t("rail.vaultWaiting") : null,
    automationsWaiting > 0 ? t("rail.automationsWaiting", { count: automationsWaiting }) : null,
  ].filter(Boolean);
  return {
    chat: chatNews ? t("rail.chatNews") : undefined,
    mail: mailWaiting > 0 ? t("rail.mailWaiting", { count: mailWaiting }) : undefined,
    projects: waiting.size > 0 ? t("rail.waitingOnYou") : undefined,
    more: more.length > 0 ? more.join(" · ") : undefined,
  };
}

/**
 * La barra in basso del formato compatto: cinque voci, la attiva da
 * `tabOf`. Ogni voce è un link alla radice della sua sezione, quindi
 * toccare la voce attiva riporta alla radice. Bersagli da 44 px e oltre, e
 * l'area sicura in basso (la barra di Home dell'iPhone).
 */
export function CompactTabBar() {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = tabOf(pathname);
  const signals = useTabSignals();
  return (
    <nav
      aria-label={t("compact.tabs")}
      data-compact-tabbar
      className="shrink-0 border-t border-rule bg-rail pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
    >
      <ul className="grid h-14 grid-cols-5">
        {COMPACT_TABS.map((tab) => {
          const signal = signals[tab.id];
          const label = t(tab.key);
          return (
            <li key={tab.id} className="flex">
              <Link
                to={tab.to}
                // La voce attiva la decide `tabOf`: dentro un progetto è
                // «Progetti», anche se il router non considera attivo
                // `/projects` (dove il router la segna attiva, `tabOf` è d'accordo).
                aria-current={tab.id === active ? "page" : undefined}
                aria-label={signal ? `${label} · ${signal}` : label}
                data-tab={tab.id}
                className="relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=page]:text-ink"
              >
                <span className="relative">
                  {ICONS[tab.id]}
                  {signal && (
                    <span
                      aria-hidden="true"
                      data-signal={tab.id}
                      className="absolute -top-1 -right-1.5 size-2.5 rounded-full border-2 border-rail bg-ink"
                    />
                  )}
                </span>
                <span aria-hidden="true">{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
