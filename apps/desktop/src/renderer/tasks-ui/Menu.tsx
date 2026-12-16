import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Menu a comparsa dei chip e delle righe (barra dei filtri, menu in riga,
// barra delle azioni in blocco): un solo comportamento da tastiera e un solo
// aspetto. Stava dentro `FilterBar`; ne è uscito quando l'hanno voluto anche
// le pagine delle task.

const ITEM_SELECTOR = '[role^="menuitem"]';

/**
 * Il menu di un chip: si apre sotto, prende il fuoco sul primo elemento,
 * frecce/Home/End scorrono, Esc lo chiude e rende il fuoco al chip — con
 * `preventDefault`, così pannelli e palette sotto non lo prendono per loro.
 * Tab o un clic fuori lo chiudono senza spostare il fuoco.
 */
export function Menu({
  label,
  onClose,
  align = "left",
  placement = "below",
  anchor = null,
  initialFocus = ITEM_SELECTOR,
  wide = false,
  children,
}: {
  label: string;
  onClose: (restoreFocus: boolean) => void;
  align?: "left" | "right";
  /** Sopra il controllo quando sotto non c'è posto (la barra in fondo all'area). */
  placement?: "below" | "above";
  /**
   * Il controllo che lo apre: con questo il menu va in un PORTAL nel body, in
   * posizione fissa accanto al controllo (sotto, o sopra se sotto non c'è
   * posto), e nessun contenitore con `overflow` lo taglia (la Home, 5 dic 2026).
   */
  anchor?: HTMLElement | null;
  /** Dove va il fuoco all'apertura (di base la prima voce; un campo di ricerca, se c'è). */
  initialFocus?: string;
  /** Largo quanto il suo contenitore (un foglio in fondo allo schermo, nel compatto). */
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const fixed = useFixedPosition(anchor, ref, align);

  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>(initialFocus)?.focus();
  }, [initialFocus]);

  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      // Il riquadro di «Who?» aperto da una voce del menu sta in un portal:
      // un clic lì dentro non è un clic fuori.
      if ((e.target as Element | null)?.closest?.("[data-who-can-popover]")) return;
      const target = e.target as Node;
      if (anchor) {
        // In un portal: dentro il menu o sul controllo che lo apre non è fuori.
        if (ref.current?.contains(target) || anchor.parentElement?.contains(target)) return;
        onClose(false);
        return;
      }
      const wrap = ref.current?.parentElement;
      if (wrap && !wrap.contains(target)) onClose(false);
    };
    document.addEventListener("pointerdown", onPointer);
    // In un portal il menu non scorre col suo contenitore: uno scroll fuori dal
    // menu (il pannello della Posta, «Decide» della Home) lo chiude, o resterebbe
    // sopra le intestazioni seguendo un bottone uscito di vista. Scorrere
    // l'elenco del menu no.
    const onScroll = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose(false);
    };
    if (anchor) document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, anchor]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // I tasti di un portal aperto da una voce (il riquadro di «Who?») risalgono
    // l'albero di React fin qui: sono suoi, non del menu.
    if (!ref.current?.contains(e.target as Node)) return;
    // In un campo di ricerca Home e End spostano il cursore, non il fuoco.
    const inField = (e.target as HTMLElement).tagName === "INPUT";
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    // Il campo di ricerca in cima (se c'è) fa parte del giro delle frecce.
    const field = ref.current?.querySelector<HTMLElement>("input");
    switch (e.key) {
      case "ArrowDown":
        return go(inField ? 0 : at + 1);
      case "ArrowUp":
        if (inField) return go(items.length - 1);
        if (at === 0 && field) {
          e.preventDefault();
          field.focus();
          return;
        }
        return go(at - 1);
      case "Home":
        return inField ? undefined : go(0);
      case "End":
        return inField ? undefined : go(items.length - 1);
      case "Escape":
        e.preventDefault();
        onClose(true);
        return;
      case "Tab":
        // In un portal il menu sta in fondo al body: il Tab nativo partirebbe
        // da lì (e uscirebbe da un Dialog). Riparte dal bottone che l'ha aperto.
        anchor?.focus();
        onClose(false);
        return;
    }
  }

  const look =
    `menu-enter flex ${wide ? "w-full" : "max-w-80 min-w-56"} flex-col overflow-y-auto rounded-lg border border-rule-strong bg-surface p-1.5 shadow-[0_12px_32px_-8px_oklch(0_0_0/0.4)]`;
  if (anchor) {
    return createPortal(
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        onKeyDown={onKeyDown}
        style={fixed}
        className={`${look} fixed z-50`}
      >
        {children}
      </div>,
      document.body,
    );
  }
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`${look} absolute z-30 ${placement === "above" ? "bottom-full mb-1" : "top-full mt-1"} max-h-96 ${align === "right" ? "right-0" : "left-0"}`}
    >
      {children}
    </div>
  );
}

/** Lo spazio fra il controllo e il menu, e fra il menu e il bordo della finestra. */
const GAP = 4;
const EDGE = 8;
/** L'altezza massima del menu, come `max-h-96`. */
const MAX_HEIGHT = 384;

/**
 * La posizione fissa di un menu in un portal: sotto il controllo; sopra se
 * sotto non ci sta e sopra c'è più spazio. L'altezza si stringe allo spazio
 * che c'è. Si ricalcola quando la finestra cambia misura (uno scorrimento
 * fuori dal menu lo chiude: `Menu`).
 */
function useFixedPosition(
  anchor: HTMLElement | null,
  menu: { current: HTMLDivElement | null },
  align: "left" | "right",
): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const height = Math.min(menu.current?.scrollHeight ?? MAX_HEIGHT, MAX_HEIGHT);
      const below = window.innerHeight - r.bottom - GAP - EDGE;
      const above = r.top - GAP - EDGE;
      const up = below < height && above > below;
      const width = menu.current?.offsetWidth ?? 0;
      // Dentro la finestra da entrambi i lati, anche allineato a destra.
      const horizontal =
        align === "right"
          ? { right: Math.max(EDGE, Math.min(window.innerWidth - r.right, window.innerWidth - EDGE - width)) }
          : { left: Math.max(EDGE, Math.min(r.left, window.innerWidth - EDGE - width)) };
      setStyle({
        ...horizontal,
        ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
        // Mai oltre la finestra, nemmeno quando è bassissima.
        maxHeight: Math.max(0, Math.min(MAX_HEIGHT, up ? above : below)),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, menu, align]);
  return style;
}

export const itemClass =
  "flex min-h-8 compact:min-h-11 w-full shrink-0 items-center gap-2.5 rounded-md px-2 py-1 text-left text-sm text-ink outline-none transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 focus-visible:bg-ink/8";

export function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-3.5 shrink-0 place-items-center rounded-[3px] border ${checked ? "border-ink bg-ink text-ground" : "border-rule-strong"}`}
    >
      {checked && (
        <svg viewBox="0 0 16 16" width={10} height={10} fill="none" stroke="currentColor" strokeWidth={2.4}>
          <path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

export function RadioDot({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-3.5 shrink-0 place-items-center rounded-full border ${checked ? "border-ink" : "border-rule-strong"}`}
    >
      {checked && <span className="size-1.5 rounded-full bg-ink" />}
    </span>
  );
}

export function CheckItem({
  checked,
  onToggle,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      tabIndex={-1}
      onClick={onToggle}
      className={itemClass}
    >
      <CheckBox checked={checked} />
      {children}
    </button>
  );
}

export function RadioItem({
  checked,
  onSelect,
  children,
  disabled = false,
  reason,
}: {
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
  /** Spenta (Sviluppo prodotti, fetta 2: uno stato che il blocco vero non lascia raggiungere), col motivo. */
  disabled?: boolean;
  reason?: string;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      // Spenta con `aria-disabled`, non col `disabled` nativo (review della #220, D4): le frecce la
      // attraversano e il motivo resta leggibile; il click non fa niente.
      aria-disabled={disabled || undefined}
      title={disabled ? reason : undefined}
      tabIndex={-1}
      onClick={disabled ? undefined : onSelect}
      className={`${itemClass} aria-disabled:cursor-not-allowed aria-disabled:text-ink-faint aria-disabled:hover:bg-transparent`}
    >
      <RadioDot checked={checked} />
      {children}
    </button>
  );
}

/** Un gruppo del menu con la sua intestazione (`heading-group`: è un'etichetta di gruppo). */
export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col not-first:mt-1 not-first:border-t not-first:border-rule not-first:pt-1">
      {label && (
        <span aria-hidden="true" className="heading-group px-2 pt-1.5 pb-1">
          {label}
        </span>
      )}
      {children}
    </div>
  );
}

/** Una riga che spiega, non un'azione: resta raggiungibile con le frecce. */
export function MenuNote({ children }: { children: ReactNode }) {
  return (
    <span
      role="menuitem"
      aria-disabled="true"
      tabIndex={-1}
      className="block px-2 py-1.5 text-xs text-ink-muted outline-none focus-visible:bg-ink/6"
    >
      {children}
    </span>
  );
}


export function Chevron() {
  return (
    <svg
      viewBox="0 0 16 16"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0 text-ink-faint"
    >
      <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
    </svg>
  );
}

