/**
 * Tronca entro `max` caratteri, con l'ellissi finale. La PAROLA in coda può
 * restare a metà, ma un CARATTERE no: si accumula per punto di codice, così un
 * testo con un'emoji non viene spezzato a metà della coppia di surrogati (uno
 * `slice` secco lo farebbe). Il tetto resta contato in code unit UTF-16
 * (`length`).
 *
 * Serve a ogni testo destinato a una notifica: il poller del brief tronca il
 * markdown che finisce nel payload, e quel payload è un `jsonb`. Un `slice`
 * secco che spezzi una coppia di surrogati produce un orfano, Postgres lo
 * RIFIUTA (`json_errsave_error`), `publishNotification` lancia e il brief resta
 * `done` senza notifica — nessuno lo legge, e il sintomo non assomiglia alla
 * causa. Chi ha bisogno di tagliare testo destinato a una notifica usa questa,
 * non `slice`. (Stava coi blocchi Slack, tolti col ritiro del web vecchio, R2.)
 *
 * Sta in `@stubwise/shared` dal 9 dic 2026 perché la usa anche
 * `proposalClosureTitle` di `@stubwise/db`, che non può importare
 * `@stubwise/notifications`; quest'ultimo la ri-esporta, nessun import è cambiato.
 */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = "";
  for (const point of text) {
    // -1: l'ellissi occupa l'ultimo posto.
    if (kept.length + point.length > max - 1) break;
    kept += point;
  }
  return `${kept.trimEnd()}…`;
}

/**
 * Il tetto del titolo di una proposta della posta come lo vede il modello che
 * decide se è fatta (`proposalClosureTitle` di `@stubwise/db`). Qui perché lo
 * leggono anche i prompt che lo mostrano (la nota di rilascio in
 * `@stubwise/docs-engine`): una costante sola, nessuna copia da tenere allineata.
 */
export const PROPOSAL_CLOSURE_TITLE_MAX = 900;
/** Il tetto della descrizione di UN'azione nel titolo di una proposta (`proposalClosureTitle`). */
export const PROPOSAL_ACTION_DETAIL_MAX = 200;
