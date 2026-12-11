import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Chevron, Menu } from "../../tasks-ui/Menu";

// Controlli comuni della pagina Tasks: i bottoni della barra dei comandi e
// un bottone che apre un menu (raggruppamento, menu in riga, azioni in blocco).

/**
 * Nel compatto ogni bottone condiviso è almeno 44×44 (regola 1 del design del
 * sito dal telefono): `min-height` vince su qualunque `h-*` della chiamata.
 */

/** Azione primaria della pagina («New task»): l'inchiostro pieno, una sola per pagina. */
export const primaryButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-ink px-3 text-sm font-semibold text-ground transition-opacity duration-[var(--duration-fast)] ease-out hover:opacity-90 active:opacity-80 compact:min-h-11 compact:min-w-11";

/** Azione secondaria: contorno forte, testo d'inchiostro. */
export const secondaryButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 active:bg-ink/10 compact:min-h-11 compact:min-w-11";

/**
 * Conferma di un'azione distruttiva in un dialogo («Delete», «Unlink»,
 * «Disconnect account»): il rosso pieno, la parola dice cosa fa.
 */
export const dangerSolidButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-critical px-3 text-sm font-semibold text-ground transition-opacity duration-[var(--duration-fast)] ease-out hover:opacity-90 active:opacity-80 disabled:opacity-40 compact:min-h-11 compact:min-w-11";

/** Azione quieta della barra («Save as filter», azioni del filtro): solo testo, tinta al passaggio. */
export const quietButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-ink-muted transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 hover:text-ink active:bg-ink/10 disabled:pointer-events-none compact:min-h-11 compact:min-w-11";

/**
 * Un bottone che apre un menu sotto (o sopra) di sé. Il menu rende il fuoco
 * al bottone quando si chiude con Esc o con una scelta; con un clic fuori o
 * Tab lo lascia dov'è. `children` riceve `close` per chiudere dopo la scelta.
 */
export function MenuButton({
  label,
  menuLabel,
  className,
  placement,
  align,
  title,
  ariaLabel,
  wrapperClassName = "inline-flex min-w-0",
  disabled = false,
  buttonProps,
  portal = false,
  initialFocus,
  children,
}: {
  /** Il contenuto del bottone (ne è anche il nome, se `ariaLabel` manca). */
  label: ReactNode;
  /** Il nome accessibile del menu. */
  menuLabel: string;
  className: string;
  placement?: "below" | "above";
  align?: "left" | "right";
  title?: string;
  ariaLabel?: string;
  /** Il contenitore del bottone e del menu (di base si stringe sul contenuto). */
  wrapperClassName?: string;
  disabled?: boolean;
  /**
   * Attributi in più per il SOLO bottone (non per il menu che apre): gli
   * ascoltatori di un trascinamento, la sua descrizione. Quelli del
   * componente vincono.
   */
  buttonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  /** Il menu in un portal, in posizione fissa: fuori da ogni contenitore che lo taglierebbe. */
  portal?: boolean;
  /** Dove va il fuoco all'apertura (vedi `Menu`). */
  initialFocus?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = (restore = true) => {
    setOpen(false);
    if (restore) button.current?.focus();
  };
  return (
    <span className={`relative ${wrapperClassName}`}>
      <button
        {...buttonProps}
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={className}
      >
        {label}
      </button>
      {open && (
        <Menu
          label={menuLabel}
          onClose={close}
          placement={placement}
          align={align}
          anchor={portal ? button.current : null}
          {...(initialFocus ? { initialFocus } : {})}
        >
          {children(() => close())}
        </Menu>
      )}
    </span>
  );
}

export { Chevron };
