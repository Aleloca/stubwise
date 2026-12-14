import { useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { contextOf } from "../Column";
import { PersonalColumn, type Destination } from "../PersonalColumn";
import { ProjectColumn } from "../ProjectColumn";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Le destinazioni la cui colonna di oggi ha un contenuto proprio (non la Home:
 * sta in Altro). Preferenze e Admin no: dalla tappa 5 il loro elenco è il
 * primo livello (`/preferences`, `/admin`).
 */
const WITH_COLUMN: ReadonlySet<string> = new Set(["drive", "automations"]);

/**
 * La colonna di oggi da aprire in un foglio, per l'indirizzo, o `null`.
 * Dentro un progetto solo dove la colonna ha delle sottovoci (gli spazi dei
 * Docs): le sezioni sono già le pillole.
 */
export function contextSheetOf(pathname: string): string | null {
  const context = contextOf(pathname);
  if (context.startsWith("p/")) {
    // Settings no: dalla tappa 5 il suo elenco è `/p/:code/settings`.
    return /^\/p\/[^/]+\/docs(\/|$)/.test(pathname) ? context : null;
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
  // Il fuoco: dentro all'apertura, intrappolato con Tab, di ritorno a chi
  // l'ha aperto (il ▾) alla chiusura, come `Dialog`.
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButton.current?.focus();
    return () => {
      if (origin?.isConnected) origin.focus();
    };
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  // In fondo al body: sopra un pannello a tutto schermo aperto (z-40, dopo nel DOM).
  return createPortal(
    <div
      ref={root}
      onKeyDown={onKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-sheet="fullscreen"
      data-context-sheet={context}
      className="fixed inset-0 z-50 flex flex-col bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-ink"
    >
      <div className="flex h-11 shrink-0 items-center border-b border-rule pl-4">
        <p className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</p>
        <button
          ref={closeButton}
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
    </div>,
    document.body,
  );
}
