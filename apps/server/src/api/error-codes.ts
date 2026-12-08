/**
 * Il `code` di un errore che non ne ha uno (API pubbliche, fetta 2, Task 1):
 * ogni risposta d'errore dell'API è `{ code, message }`. Gli errori di regola
 * lo hanno già (`apiError`), quelli di validazione pure (`FST_ERR_VALIDATION`,
 * che l'app legge per nome e non si rinomina); qui il resto: un errore
 * `< 500` lanciato senza codice (il 429 di `@fastify/rate-limit`, un errore
 * di Fastify) prende quello del suo stato.
 */
export function fallbackErrorCode(status: number): string {
  switch (status) {
    case 400:
      return "bad_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 405:
      return "method_not_allowed";
    case 413:
      return "payload_too_large";
    case 415:
      return "unsupported_media_type";
    case 429:
      return "rate_limited";
    default:
      return `http_${status}`;
  }
}
