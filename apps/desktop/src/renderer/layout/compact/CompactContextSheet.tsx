import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { contextOf } from "../Column";
import { PersonalColumn, type Destination } from "../PersonalColumn";
import { ProjectColumn } from "../ProjectColumn";

/** Le destinazioni la cui colonna di oggi ha un contenuto proprio (non la Home: sta in Altro). */
const WITH_COLUMN: ReadonlySet<string> = new Set([
  "mail",
  "chat",
  "calendar",
  "drive",
  "claude",
  "automations",
  "preferences",
  "admin",
]);

/**
 * La colonna di oggi da aprire in un foglio, per l'indirizzo, o `null`.
 * Dentro un progetto solo dove la colonna ha delle sottovoci (canali della
 * Chat, spazi dei Docs, sezioni di Settings): le sezioni sono già le pillole.
 */
export function contextSheetOf(pathname: string): string | null {
  const context = contextOf(pathname);
  if (context.startsWith("p/")) {
    return /^\/p\/[^/]+\/(chat|docs|settings)(\/|$)/.test(pathname) ? context : null;
  }
  return WITH_COLUMN.has(context) ? context : null;
}

/**
 * Provvisorio, finché le tappe 2–5 non fanno di ogni colonna il primo livello
 * della sua sezione (piano, Task 8): la colonna di oggi (`Column`) in un
 * foglio a tutto schermo, aperto dal ▾ del titolo della testata e chiuso alla
 * prima navigazione.
 */
export function CompactContextSheet({
  context,
  title,
  onClose,
}: {
  context: string;
  title: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const href = useRouterState({ select: (s) => s.location.href });
  const first = useRef(href);
  useEffect(() => {
    if (href !== first.current) onClose();
  }, [href, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-sheet="fullscreen"
      data-context-sheet={context}
      className="fixed inset-0 z-40 flex flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-ink"
    >
      <div className="flex h-11 shrink-0 items-center border-b border-rule pl-4">
        <p className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</p>
        <button
          type="button"
          onClick={onClose}
          className="flex min-h-11 shrink-0 items-center px-4 text-sm font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {t("compact.close")}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {context.startsWith("p/") ? (
          <ProjectColumn code={context.slice(2)} />
        ) : (
          <PersonalColumn destination={context as Destination} />
        )}
      </div>
    </div>
  );
}
