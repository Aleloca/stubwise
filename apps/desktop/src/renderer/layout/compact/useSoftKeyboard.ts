import { useEffect, useState } from "react";

const NOT_TYPING = new Set([
  "button",
  "checkbox",
  "radio",
  "range",
  "color",
  "file",
  "submit",
  "reset",
  "image",
]);

/** Un campo in cui si scrive: lì il telefono apre la tastiera. */
export function isWritable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return !NOT_TYPING.has(el.type) && !el.readOnly && !el.disabled;
  }
  return false;
}

function keyboardOpen(): boolean {
  if (!isWritable(document.activeElement)) return false;
  const vv = window.visualViewport;
  // Senza visualViewport basta il fuoco in un campo scrivibile.
  if (!vv) return true;
  return vv.height < window.innerHeight * 0.75;
}

/**
 * Vero mentre la tastiera del telefono è aperta su un campo di scrittura:
 * la barra in basso del compatto si nasconde e torna alla chiusura (design,
 * «Barra in basso»). Fuoco in un campo E viewport visibile ridotto di oltre
 * un quarto; senza `visualViewport` basta il fuoco.
 */
export function useSoftKeyboard(): boolean {
  const [open, setOpen] = useState(keyboardOpen);
  useEffect(() => {
    // Il fuoco cambia prima che il viewport si restringa: si rilegge anche
    // al ridimensionamento del viewport visibile.
    const update = () => setOpen(keyboardOpen());
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      vv?.removeEventListener("resize", update);
    };
  }, []);
  return open;
}
