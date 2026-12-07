// Un elenco di nomi in una frase (area 10b, Task 7; minore T5 e M6 del 10a):
// la frase sopra una scheda («I'm asking first: it notifies …») e la riga
// «Notifies» della scheda dicono le stesse persone allo stesso modo. Una
// funzione sola, pura: i nomi li sceglie il chiamante (solo quelli che chi
// legge vede, R-G5).

/** La `t` della lingua di chi legge. */
type T = (key: string, options?: Record<string, unknown>) => string;

/** Quanti nomi prima di «and N more» [CA 4]. */
const NAMED = 3;

/** «Marco Bellini», «Marco Bellini and Laura Costa», «A, B, C and 2 more»: una funzione sola per scheda e motivi. */
export function nameList(t: T, names: string[], max = NAMED): string {
  if (names.length > max) {
    return t("claude.conversation.proposal.reasons.andMore", {
      names: names.slice(0, max).join(", "),
      count: names.length - max,
    });
  }
  if (names.length < 2) return names[0] ?? "";
  const and = t("claude.conversation.proposal.reasons.and");
  return `${names.slice(0, -1).join(", ")}${and}${names.at(-1)}`;
}

/**
 * Il nome di chi ha fatto qualcosa (API pubbliche, fetta 1): una chiave API
 * si dice «Key <nome>» / «Chiave <nome>», una persona col suo nome; nessuno,
 * stringa vuota (la frase sceglie «Someone»).
 */
export function actorName(t: T, person: { name: string; isApiKey?: boolean } | undefined): string {
  if (!person) return "";
  return person.isApiKey ? t("people.apiKey", { name: person.name }) : person.name;
}

/**
 * Una persona vera (API pubbliche, fetta 1): né Claude né l'utente di
 * servizio di una chiave API. È il filtro di ogni elenco di persone da
 * scegliere (messaggi, canali, decisioni, automazioni, attività).
 */
export const isHuman = (p: { isClaude: boolean; isApiKey?: boolean }): boolean => !p.isClaude && !p.isApiKey;
