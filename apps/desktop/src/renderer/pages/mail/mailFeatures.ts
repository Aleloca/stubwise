import { featureIntegrated } from "../../data/integration";
import { isOpenableOnGoogle } from "../../data/googleDoc";

// Cosa la Posta fa oltre a leggere, in questa build. Nel prototipo tutto;
// nella build app (area 6, fetta 1) leggere, le proposte della casella e
// letto/non letto. Scrivere è della F3, l'importanza e i campi modificabili
// di una proposta della F2. Nascosti, come le altre parti non integrate.
// «Salva nel Drive» su un allegato non compare da sé: vuole il progetto unico
// della conversazione, che viene dalla classificazione (F2).

/** Scrivere: nuova email, rispondi, inoltra, bozze, la bozza di Claude (F3). */
export const mailWrites = (): boolean => featureIntegrated("mail-write");

/** L'importanza e la scadenza di una conversazione, e «Importanti» (F2). */
export const mailImportance = (): boolean => featureIntegrated("mail-importance");

/** Modificare i campi di una proposta prima di confermarla (F2). */
export const mailProposalEdits = (): boolean => featureIntegrated("mail-proposal-edit");

/** La bozza di Claude nel compositore (F3, il suo SSE). */
export const mailClaudeDraft = (): boolean => featureIntegrated("mail-claude-draft");

/** Aggiungere come Contributor gli incaricati fuori dal progetto, alla conferma (F2). */
export const mailContributors = (): boolean => featureIntegrated("mail-contributors");

/** Apre la conversazione su Gmail, fuori dall'app (build app). */
export function openInGmail(url: string): void {
  openOnGoogle(url);
}

/** Gmail, senza una conversazione: la posta oltre i 90 giorni (build app). */
export const GMAIL_HOME = "https://mail.google.com/mail/";

/**
 * Un link di Google (Gmail, Docs, Drive, Calendar, Meet, Maps) fuori
 * dall'app; un altro host non si apre, qualunque cosa abbia mandato il
 * server (review F5a, 5). L'allowlist vale per i link che il renderer
 * COSTRUISCE da dati, non per quelli che l'utente clicca (un link nel corpo
 * di un'email apre qualunque sito: il main controlla solo lo schema,
 * `isExternalOpenAllowed`, revisione della #178).
 */
export function openOnGoogle(url: string): void {
  if (!isOpenableOnGoogle(url)) return;
  window.open(url, "_blank", "noopener");
}
