import { useRouterState } from "@tanstack/react-router";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { APP_ROUTES } from "../../data/routes";
import { useNotifications } from "../../data/queries";
import { unreadCount } from "../../notifications/time";
import { useCloseToParent } from "../backToParent";
import { CLAUDE_PANEL_ID, openClaudePanel, useClaudePanelStatus } from "../claudePanel/panelEvents";
import { BackIcon, BellIcon, SearchIcon } from "../icons";
import { useFullscreenPanelOpen } from "../useDetailPanel";
import { openNotifications, openPalette } from "../useShortcuts";
import { CompactContextSheet, contextSheetOf } from "./CompactContextSheet";
import { compactParentOf } from "./compactRoutes";

/** Un bottone della testata: 44×44, l'icona al centro. */
export const topButtonClass =
  "relative grid size-11 shrink-0 place-items-center rounded-lg text-ink-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-focus active:bg-ink/10";

function Dot() {
  return (
    <span
      aria-hidden="true"
      data-unread-dot
      className="absolute top-2 right-2 size-2.5 rounded-full border-2 border-rail bg-ink"
    />
  );
}

/** Il titolo della sezione dall'indirizzo: la voce del binario, o il codice del progetto. */
export function useCompactTitle(): string {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [first = "home", second] = pathname.split("/").filter(Boolean);
  if ((first === "p" || first === "archived") && second) return second.toUpperCase();
  if (first === "more") return t("compact.more");
  if (first === "projects") return t("compact.projects");
  if ((APP_ROUTES as readonly string[]).includes(first)) return t(`nav.${first}`);
  return t("nav.home");
}

/**
 * Il riquadro di Claude dalla testata (sul Mac sta in fondo al binario):
 * l'anello pulsa mentre risponde e il pallino resta a risposta finita,
 * come il bottone del binario.
 */
function ClaudeButton() {
  const { t } = useTranslation();
  const { open, signal } = useClaudePanelStatus();
  const label =
    signal === "answering"
      ? t("claude.panel.railAnswering")
      : signal === "answered"
        ? t("claude.panel.railAnswered")
        : t("claude.panel.rail");
  return (
    <button
      type="button"
      data-claude-topbar
      aria-label={label}
      aria-expanded={open}
      aria-controls={CLAUDE_PANEL_ID}
      onClick={() => openClaudePanel({ mode: "toggle" })}
      className={topButtonClass}
    >
      <span
        aria-hidden="true"
        data-claude-ring={signal ?? undefined}
        className={`block size-5 rounded-full border-2 border-dashed border-current ${signal === "answering" ? "rail-pulse" : ""}`}
      />
      {signal === "answered" && <Dot />}
    </button>
  );
}

/**
 * La testata del formato compatto: ‹ quando c'è un livello sopra
 * (`compactParentOf`, chiuso con `useCloseToParent`), il titolo, poi Claude,
 * ricerca (la palette) e campanella. Sotto la tacca, l'area sicura.
 */
export function CompactTopBar({ title, after }: { title?: ReactNode; after?: ReactNode }) {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Con un pannello a tutto schermo aperto il ‹ è suo: qui non se ne mostra un secondo.
  const panelOpen = useFullscreenPanelOpen();
  const parent = panelOpen ? null : compactParentOf(pathname);
  const closeToParent = useCloseToParent();
  const fallbackTitle = useCompactTitle();
  const { data: notifications } = useNotifications();
  const unread = notifications ? unreadCount(notifications) : 0;
  // Le colonne di oggi, provvisorie (Task 8): il ▾ del titolo apre la colonna in un foglio.
  const context = contextSheetOf(pathname);
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  return (
    <header
      data-compact-topbar
      className="shrink-0 border-b border-rule bg-rail pt-[env(safe-area-inset-top)] pr-[max(4px,env(safe-area-inset-right))] pl-[max(4px,env(safe-area-inset-left))]"
    >
      <div className="flex h-11 items-center gap-1">
        {parent ? (
          <button
            type="button"
            aria-label={t("compact.back")}
            onClick={() => closeToParent({ to: parent } as never)}
            className={topButtonClass}
          >
            <BackIcon />
          </button>
        ) : (
          <span aria-hidden="true" className="w-2 shrink-0" />
        )}
        {/* Non un titolo: l'h1 è della pagina sotto (una sola per pagina). */}
        {context ? (
          <button
            type="button"
            data-compact-title
            aria-expanded={sheet}
            aria-haspopup="dialog"
            onClick={() => setSheet(true)}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-1 text-left text-[15px] font-semibold text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span className="min-w-0 truncate">{title ?? fallbackTitle}</span>
            <span aria-hidden="true" data-context-caret className="shrink-0 text-ink-muted">
              ▾
            </span>
          </button>
        ) : (
          <p data-compact-title className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">
            {title ?? fallbackTitle}
          </p>
        )}
        {after}
        <ClaudeButton />
        <button
          type="button"
          aria-label={t("rail.palette")}
          onClick={() => openPalette()}
          className={topButtonClass}
        >
          <SearchIcon />
        </button>
        <button
          type="button"
          aria-label={
            unread > 0 ? t("rail.notificationsUnread", { count: unread }) : t("rail.notifications")
          }
          onClick={openNotifications}
          className={topButtonClass}
        >
          <span data-bell-glyph="" className="contents">
            <BellIcon />
          </span>
          {unread > 0 && <Dot />}
        </button>
      </div>
      {sheet && context && (
        <CompactContextSheet context={context} title={fallbackTitle} onClose={closeSheet} />
      )}
    </header>
  );
}
