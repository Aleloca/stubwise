import { state } from "./store";

/**
 * I codici vecchi dei progetti nel prototipo (10 dic 2026), come gli alias
 * del server: un codice col prefisso di progetto attuale. Dopo WIL2 → NEW,
 * «WIL2-12» è «NEW-12» e «WIL2» è «NEW»; un prefisso che non è un codice
 * vecchio lascia il codice com'è (in maiuscolo). Chi cerca per codice passa
 * da qui, così i link e i codici scritti prima del cambio trovano ancora.
 */
export function withCurrentPrefix(code: string): string {
  const upper = code.toUpperCase();
  const dash = upper.indexOf("-");
  const prefix = dash === -1 ? upper : upper.slice(0, dash);
  const owner = state.projects.find((p) => p.formerCodes?.includes(prefix));
  return owner ? owner.code + upper.slice(prefix.length) : upper;
}

/** Il codice è preso: attuale o vecchio di un progetto (diverso da `except`). */
export function projectCodeTaken(code: string, except?: string): boolean {
  return state.projects.some((p) => p.id !== except && (p.code === code || p.formerCodes?.includes(code)));
}
