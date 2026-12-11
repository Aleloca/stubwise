import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useViewer } from "../data/viewing";
import { useCompact } from "./compact";
import { BackIcon } from "./icons";
import { useMediaQuery } from "./useMediaQuery";

/**
 * Affiancato all'area di lavoro, sovrapposto a destra, o — nel formato
 * compatto (sotto i 900 px) — a tutto schermo fra testata e barra in basso.
 */
export type DetailPanelMode = "docked" | "overlay" | "fullscreen";

/** Da questa larghezza in su il pannello sta accanto all'area di lavoro. */
export const DOCKED_PANEL_QUERY = "(min-width: 1200px)";

/**
 * Le route in cui il pannello si apre sempre sovrapposto, a ogni larghezza:
 * Planning (progetto e trasversale), perché affiancato stringerebbe la
 * matrice (shape planning.md §6).
 */
export function forcesOverlay(pathname: string): boolean {
  return /^\/(p\/[^/]+\/)?planning\/?$/.test(pathname);
}

// Quanti pannelli a tutto schermo sono aperti: la testata compatta, finché
// ce n'è uno, non mostra il suo ‹ (il pannello ha il proprio, e chiudere
// viene prima di salire di livello).
let fullscreenOpen = 0;
const fullscreenListeners = new Set<() => void>();
function setFullscreenOpen(delta: number) {
  fullscreenOpen += delta;
  for (const l of fullscreenListeners) l();
}

/** Vero finché un pannello di dettaglio è aperto a tutto schermo. */
export function useFullscreenPanelOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      fullscreenListeners.add(l);
      return () => fullscreenListeners.delete(l);
    },
    () => fullscreenOpen > 0,
    () => false,
  );
}

export const DETAIL_PANEL_MIN_WIDTH = 320;
export const DETAIL_PANEL_MAX_WIDTH = 640;
/** Larghezza di partenza, finché chi guarda non l'ha cambiata. */
const DEFAULT_WIDTH: Record<Exclude<DetailPanelMode, "fullscreen">, number> = {
  docked: 360,
  overlay: 400,
};
/** Passo delle frecce sul bordo. */
const KEY_STEP = 16;

/** La larghezza è di chi guarda (non della vista): una chiave per persona. */
export function detailPanelWidthKey(personId: string): string {
  return `stubwise.detailPanelWidth.${personId}`;
}

const clamp = (w: number) =>
  Math.min(DETAIL_PANEL_MAX_WIDTH, Math.max(DETAIL_PANEL_MIN_WIDTH, Math.round(w)));

// Lo storage può mancare o essere bloccato: il pannello funziona lo stesso,
// solo senza ricordare la larghezza.
function readWidth(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? clamp(n) : null;
  } catch {
    return null;
  }
}

function writeWidth(key: string, width: number): void {
  try {
    window.localStorage.setItem(key, String(width));
  } catch {
    // Niente da fare: la larghezza vale per questa sessione.
  }
}

export interface DetailPanelState {
  isOpen: boolean;
  mode: DetailPanelMode;
  open(): void;
  close(): void;
  toggle(): void;
}

/**
 * Il modo di un pannello, deciso in UN posto per tutti gli host: a tutto
 * schermo nel formato compatto (vince su tutto), altrimenti affiancato se
 * `dockedQuery` corrisponde (di default `DOCKED_PANEL_QUERY`; la PR e la
 * credenziale hanno la loro, 1024) e il pannello non è forzato sovrapposto
 * (Planning), altrimenti sovrapposto. Segue la finestra dal vivo.
 */
export function usePanelMode(opts?: {
  dockedQuery?: string;
  forceOverlay?: boolean;
}): DetailPanelMode {
  const compact = useCompact();
  const docked = useMediaQuery(opts?.dockedQuery ?? DOCKED_PANEL_QUERY);
  if (compact) return "fullscreen";
  return docked && !opts?.forceOverlay ? "docked" : "overlay";
}

/**
 * Apertura del pannello di dettaglio e la sua modalità (`usePanelMode`). La
 * modalità segue la finestra mentre il pannello è aperto.
 */
export function useDetailPanel(initialOpen = false): DetailPanelState {
  const [isOpen, setOpen] = useState(initialOpen);
  const mode = usePanelMode();
  const open = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  return { isOpen, mode, open, close, toggle };
}

const MODE_CLASS: Record<DetailPanelMode, string> = {
  docked: "relative h-full shrink-0 border-l border-rule bg-surface",
  // Il bordo destro rientra dall'area sicura: un iPhone Pro Max in
  // orizzontale (932/956 px) prende il guscio largo, con la tacca a destra.
  overlay:
    "panel-enter fixed inset-y-0 right-[env(safe-area-inset-right)] z-40 max-w-[100vw] border-l border-rule-strong bg-surface",
  // Fra la testata e la barra in basso del guscio compatto, che ne scrivono
  // le altezze nelle variabili (0 fuori dal guscio): `fixed` e non
  // `absolute`, perché alcuni pannelli stanno dentro una pagina con un
  // proprio contenitore posizionato (Calendario, costruttore).
  fullscreen:
    "fixed inset-x-0 top-[var(--compact-top,0px)] bottom-[var(--compact-bottom,0px)] z-40 bg-surface pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]",
};

/** Un dialogo modale aperto (la palette ⌘K) ha la precedenza su Esc. */
function modalOpen(self?: Element | null): boolean {
  // Il pannello stesso, sovrapposto e modale, non conta: Esc è suo.
  for (const el of document.querySelectorAll('[aria-modal="true"]')) if (el !== self) return true;

  try {
    return document.querySelector("dialog:modal") !== null;
  } catch {
    return false;
  }
}

/**
 * Il contenitore del pannello: le aree successive ci mettono dentro il
 * dettaglio.
 *
 * - Esc chiude, ma solo se nessun altro l'ha già usato (`defaultPrevented`:
 *   un menu dentro il pannello, la palette) e nessun dialogo modale è aperto.
 * - Sovrapposto, all'apertura il fuoco entra nel pannello e alla chiusura
 *   torna all'elemento da cui si era partiti (se il fuoco non è nel
 *   frattempo andato altrove di proposito). Affiancato non ruba il fuoco: la
 *   vista accanto resta navigabile (J/K).
 * - Si ridimensiona trascinando il bordo sinistro, o col fuoco sul bordo con
 *   frecce/Home/End: 320–640 px, salvata per persona in `localStorage`.
 */
export function DetailPanel({
  mode,
  label,
  onClose,
  children,
  defaultWidth,
  modal = false,
  top,
  onWidth,
}: {
  mode: DetailPanelMode;
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** La larghezza di partenza, se non quella del dettaglio (il thread della Chat: 400). */
  defaultWidth?: number;
  /** Sovrapposto, è un dialogo modale (`aria-modal`): il thread della Chat, con velo e fuoco intrappolato. */
  modal?: boolean;
  /** Sovrapposto, parte da qui (px) invece che dal bordo alto: lascia libera una testata (il costruttore). */
  top?: number;
  /**
   * La larghezza di adesso, a ogni cambio (anche trascinando): chi sta sotto
   * il pannello sovrapposto le lascia lo spazio (il costruttore, area 9c).
   */
  onWidth?: (width: number) => void;
}) {
  const { t } = useTranslation();
  const personId = useViewer().viewer.personId;
  const storageKey = detailPanelWidthKey(personId);
  const [stored, setStored] = useState<number | null>(() => readWidth(storageKey));
  const fullscreen = mode === "fullscreen";
  useEffect(() => {
    if (!fullscreen) return;
    setFullscreenOpen(1);
    return () => setFullscreenOpen(-1);
  }, [fullscreen]);
  const width = stored ?? defaultWidth ?? DEFAULT_WIDTH[fullscreen ? "overlay" : mode];
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number; pointerId: number } | null>(null);

  useEffect(() => {
    onWidth?.(width);
  }, [width, onWidth]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Maiusc+Esc è un'altra scorciatoia (nella Chat: segna tutto letto), non «chiudi».
      if (e.key !== "Escape" || e.shiftKey || e.defaultPrevented || modalOpen(panel.current)) {
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Il fuoco, solo per la modalità con cui il pannello si è aperto: un cambio
  // di finestra a pannello aperto non lo sposta.
  const openedAs = useRef(mode);
  useLayoutEffect(() => {
    if (openedAs.current === "docked") return;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = panel.current;
    el?.focus();
    return () => {
      const active = document.activeElement;
      const focusLost = !active || active === document.body || (el?.contains(active) ?? false);
      if (focusLost && origin?.isConnected) origin.focus();
    };
  }, []);

  const resize = (next: number, save: boolean) => {
    const w = clamp(next);
    setStored(w);
    if (save) writeWidth(storageKey, w);
  };

  const onHandleKey = (e: ReactKeyboardEvent) => {
    // Il pannello sta a destra: allargarlo è spostare il bordo a sinistra.
    const next: Record<string, number> = {
      ArrowLeft: width + KEY_STEP,
      ArrowRight: width - KEY_STEP,
      Home: DETAIL_PANEL_MIN_WIDTH,
      End: DETAIL_PANEL_MAX_WIDTH,
    };
    if (!(e.key in next)) return;
    e.preventDefault();
    resize(next[e.key]!, true);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    drag.current = { x: e.clientX, width, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    resize(d.width + (d.x - e.clientX), false);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture?.(d.pointerId);
    resize(d.width + (d.x - e.clientX), true);
  };

  const resizeLabel = t("taskUi.panel.resize");
  const handle = createElement("div", {
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": resizeLabel,
    title: resizeLabel,
    "aria-valuenow": width,
    "aria-valuemin": DETAIL_PANEL_MIN_WIDTH,
    "aria-valuemax": DETAIL_PANEL_MAX_WIDTH,
    tabIndex: 0,
    onKeyDown: onHandleKey,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    // Area di presa di 8 px a cavallo del filetto; la linea d'inchiostro
    // compare al passaggio, al trascinamento e al fuoco.
    className:
      "group absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none outline-none",
    children: createElement("span", {
      "aria-hidden": true,
      className:
        "absolute inset-y-0 left-[3px] w-0.5 bg-transparent transition-colors duration-[var(--duration-fast)] ease-out group-hover:bg-ink/25 group-focus-visible:bg-focus group-active:bg-ink/40",
    }),
  });

  // A tutto schermo: niente maniglia (non c'è larghezza da scegliere), una
  // testata col ‹ che chiude, 44×44 come ogni bersaglio del compatto.
  const backLabel = t("compact.back");
  const backBar = createElement(
    "div",
    { className: "flex h-11 shrink-0 items-center border-b border-rule pr-2" },
    createElement(
      "button",
      {
        type: "button",
        onClick: onClose,
        "aria-label": backLabel,
        title: backLabel,
        className:
          "flex size-11 items-center justify-center text-ink-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-focus",
      },
      createElement(BackIcon),
    ),
    createElement(
      "span",
      { className: "min-w-0 truncate text-sm font-semibold text-ink" },
      label,
    ),
  );

  const asDialog = mode !== "docked";
  return createElement(
    "section",
    {
      ref: panel,
      // Affiancato è una regione della pagina; sovrapposto (o a tutto
      // schermo) copre il lavoro e si annuncia come dialogo.
      role: asDialog ? "dialog" : undefined,
      // A tutto schermo testata e barra in basso restano toccabili: non è modale.
      "aria-modal": mode === "overlay" && modal ? "true" : undefined,
      "aria-label": label,
      "data-mode": mode,
      "data-detail-panel": "",
      tabIndex: -1,
      style: fullscreen
        ? undefined
        : mode === "overlay" && top !== undefined
          ? { width, top }
          : { width },
      className: `flex min-h-0 flex-col outline-none ${MODE_CLASS[mode]}`,
    },
    fullscreen ? backBar : handle,
    createElement("div", { className: "flex min-h-0 flex-1 flex-col overflow-auto" }, children),
  );
}
