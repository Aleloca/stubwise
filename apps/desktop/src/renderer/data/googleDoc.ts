// I link verso Google che l'app apre (review F5a, 5): solo un Google Doc per
// «Open the transcript», e solo un indirizzo di Gmail, Google Docs, Drive,
// Meet, Calendar o Maps per `openOnGoogle` (Meet, Calendar e Maps dal 1° dic
// 2026: «Join», «Open in Google Calendar» e il luogo nella build app). Un link
// che arriva dal server con un altro host non si apre: la difesa vale per la
// build app e per il web.

const GOOGLE_DOC = /^https:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+(?:[/?#].*)?$/;
/** Gli host di Google che si aprono interi. */
const GOOGLE_HOSTS = new Set(["mail.google.com", "docs.google.com", "drive.google.com", "meet.google.com", "calendar.google.com"]);
/**
 * Su www.google.com solo Maps e il link di un evento del Calendario
 * (`htmlLink`: `https://www.google.com/calendar/event?eid=…`). Si guarda il
 * pathname GIÀ NORMALIZZATO da `URL` (revisione della #178): `..` e `%2e%2e`
 * risalgono prima del confronto, quindi non portano al redirect `/url?q=`.
 */
const WWW_PATHS = ["/maps/", "/calendar/"];

/** Il link se è un Google Doc, altrimenti `null`. */
export const googleDocUrl = (url: string | null | undefined): string | null =>
  url && GOOGLE_DOC.test(url) ? url : null;

/**
 * Un indirizzo di Gmail, Google Docs, Drive, Meet, Calendar o Maps: https,
 * host in un insieme fisso, niente credenziali né porta nell'indirizzo.
 */
export function isOpenableOnGoogle(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return false;
  if (GOOGLE_HOSTS.has(parsed.hostname)) return true;
  return parsed.hostname === "www.google.com" && WWW_PATHS.some((p) => parsed.pathname.startsWith(p));
}
