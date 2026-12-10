import { useMediaQuery } from "./useMediaQuery";

/**
 * Il formato compatto (il sito dal telefono, design
 * `docs/plans/2026-12-10-web-mobile-design.md`): sotto i 900 px il renderer
 * mostra il guscio compatto invece di binario e colonna. La soglia è scritta
 * qui e, identica, nella variante `compact:` di `styles/index.css` (un test
 * le tiene d'accordo). Electron ha `minWidth: 1024`: lì non scatta mai.
 */
export const COMPACT_QUERY = "(max-width: 899px)";

/** Vero sotto la soglia; cambia dal vivo, ruotando il telefono. */
export function useCompact(): boolean {
  return useMediaQuery(COMPACT_QUERY);
}
