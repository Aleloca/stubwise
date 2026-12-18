import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * «Accedi con Stubwise» (review della #226, terza verifica: la difesa
 * STRUTTURALE di D10). Tre volte una rotta raggiungibile dal token di un'app ha
 * portato fuori dati personali. Qui sta l'elenco CHIUSO dei moduli del server e
 * di `@stubwise/notifications` che leggono le tabelle personali — posta,
 * caselle Google, calendario, riunioni, bozze e invii, collegamenti a Google
 * Drive, sessioni degli agenti, esecuzioni delle automazioni (i titoli possono
 * ripetere una mail) —, ognuno marcato:
 *
 * - `scope`: è raggiungibile dal token e CONTROLLA lo scope
 *   (`currentOAuthScope()`, o la maschera dei titoli delle esecuzioni, o
 *   `productSourceViews`), verificato sul sorgente;
 * - `progetto`: legge solo ciò che è contenuto del PROGETTO (decisione 5 di
 *   46: ciò che una persona ha già messo nel progetto e i membri vedono col
 *   cookie), col perché;
 * - `fuori`: non è raggiungibile dal token di un'app, col perché (una rotta
 *   interna, d'istanza o negata da `oauth-routes.ts`).
 *
 * Un modulo nuovo che legge una di quelle tabelle fa fallire il test finché
 * non lo si classifica. I commenti non contano.
 */

type Mark = { kind: "scope" | "progetto" | "fuori"; why: string };

const INTERNAL_ME = "le rotte `/api/me/*` (posta, calendario, Google, riunioni): interne `person`/`mail_calendar`, mai del token";
const INTERNAL_CLAUDE = "la chat con Claude e le sue proposte: rotte interne `conversation`";
const INTERNAL_CHAT = "la Chat fra persone (canali, DM, messaggi, allegati): rotte interne `conversation`";
const WRITES = "scrive (pubblica o chiude card, deduplica) a partire da un fatto del progetto: non restituisce il contenuto";

const READERS: Record<string, Mark> = {
  "apps/server/src/auth/chat-tool-routes.ts": { kind: "fuori", why: "l'elenco delle rotte del token del turno della chat (`stw_chat_`), un'altra credenziale" },
  "apps/server/src/auth/project-resolvers.ts": { kind: "progetto", why: "da una sessione ricava solo l'id del progetto della rotta; poi decide lo scope" },
  "apps/server/src/automations/entry.ts": { kind: "scope", why: "le esecuzioni aperte del progetto, col titolo mascherato (`runTitlesFor`)" },
  "apps/server/src/automations/examples.ts": { kind: "fuori", why: "gli esempi (la posta della casella) stanno solo dietro `…/examples` e le sorgenti, negate al token" },
  "apps/server/src/automations/me.ts": { kind: "fuori", why: "`/api/me/automation-*`: interne `person`" },
  "apps/server/src/automations/model.ts": { kind: "progetto", why: "l'indirizzo della casella scelta da un'automazione di progetto e i conteggi delle esecuzioni: configurazione del progetto" },
  "apps/server/src/automations/runs.ts": { kind: "scope", why: "le esecuzioni: la posta e il titolo li legge solo il proprietario della casella, mai col token" },
  "apps/server/src/automations/sources.ts": { kind: "fuori", why: "le sorgenti delle automazioni generali: d'istanza o negate al token" },
  "apps/server/src/automations/writes.ts": { kind: "fuori", why: "le scritture delle automazioni: negate al token (D11)" },
  "apps/server/src/chat/claude.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/claude-actions/proposals.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/claude-actions/retry-effect.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/drive/google.ts": { kind: "fuori", why: "le rotte `/drive/google` (Drive personale e collegamenti): negate al token (D10)" },
  "apps/server/src/drive/service.ts": { kind: "progetto", why: "i riferimenti a Google Drive GIÀ nel Drive di un progetto (cartella, scadenza): contenuto del progetto (decisione 5)" },
  "apps/server/src/routes/agent-sessions.ts": { kind: "progetto", why: "legge attraverso `services/agent-sessions.ts`, che col token toglie le sessioni senza progetto" },
  "apps/server/src/routes/automations.ts": { kind: "scope", why: "le ultime esecuzioni del dettaglio passano da `runRowOf`" },
  "apps/server/src/routes/calendar-status.ts": { kind: "fuori", why: "lo stato di un evento del calendario, solo per `/api/me/mail` e `/api/me/calendar`" },
  "apps/server/src/routes/google-workspaces.ts": { kind: "fuori", why: "le Google Workspace dell'istanza: `integrations.manage`, che il token non ha" },
  "apps/server/src/routes/me-calendar.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/routes/me-google.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/routes/me-mail.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/routes/me-waiting-customers.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/routes/search.ts": { kind: "scope", why: "la ricerca: niente posta col token, titoli delle esecuzioni mascherati" },
  "apps/server/src/services/agent-sessions.ts": { kind: "scope", why: "col token niente sessioni senza progetto, né in elenco né in dettaglio" },
  "apps/server/src/services/backlog-refine.ts": { kind: "progetto", why: "le sessioni di refinement di una voce di un progetto" },
  "apps/server/src/services/calendar-freebusy.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/calendar-project.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/calendar-writes.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/claude-capabilities.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/claude-conversations.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/claude-decisions.ts": { kind: "progetto", why: "le decisioni dei lavori di un progetto, con la sessione del loro job" },
  "apps/server/src/services/claude-public.ts": { kind: "fuori", why: "le conversazioni pubbliche: rotte `conversation`; dalle sessioni (senza progetto) le toglie lo scope" },
  "apps/server/src/services/closures.ts": { kind: "fuori", why: "fuori per le rotte `/api/closures`, negate al token; `latestAppliedClosures` è raggiungibile (task, richieste, storia) e restituisce solo id, fonte, auto e data (`closures-latest.test.ts` ne fissa le chiavi)" },
  "apps/server/src/services/google-oauth.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/google-proposal.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/inbox.ts": { kind: "fuori", why: "l'inbox: rotte interne `notifications`" },
  "apps/server/src/services/instance-settings-writes.ts": { kind: "fuori", why: "le impostazioni d'istanza: permessi d'istanza, che il token non ha" },
  "apps/server/src/services/instance-status.ts": { kind: "scope", why: "lo Stato dell'istanza (permesso d'istanza): i titoli delle esecuzioni mascherati per tutti" },
  "apps/server/src/services/mail-body-target.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/mail-claude-draft.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-drafts.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-proposal-sources.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-proposals-calendar.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-proposals-decide.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-proposals-legacy.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-proposals.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-recipients.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-send-as.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/mail-send.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/meetings.ts": { kind: "fuori", why: INTERNAL_ME },
  "apps/server/src/services/product-claude-actions.ts": { kind: "scope", why: "l'aggiornamento di una pagina da una fonte: la fonte la apre `productSourceViews`, chiusa col token per posta e riunioni" },
  "apps/server/src/services/product-claude.ts": { kind: "scope", why: "le fonti delle pagine (marks, revisioni): col token posta e riunioni senza titolo né apertura" },
  "apps/server/src/services/product-first-version.ts": { kind: "scope", why: "le fonti della prima versione: col token niente posta né riunioni (422 `invalid_source`)" },
  "apps/server/src/services/project-archive.ts": { kind: "progetto", why: "le sessioni vive e le esecuzioni aperte di un progetto da archiviare" },
  "apps/server/src/services/project-queue.ts": { kind: "progetto", why: "il conteggio delle esecuzioni aperte di un progetto" },
  "apps/server/src/services/task-work.ts": { kind: "progetto", why: "la sessione del job di una task" },
  "packages/notifications/src/automation-mailbox.ts": { kind: "fuori", why: "la casella di un'automazione: scritture (D11) e worker" },
  "packages/notifications/src/drive-folder-link.ts": { kind: "progetto", why: "chi ha collegato una cartella del progetto e se è scaduta (decisione 5)" },
  "packages/notifications/src/mail-proposal-actions.ts": { kind: "fuori", why: INTERNAL_ME },
  "packages/notifications/src/mail-recipients.ts": { kind: "fuori", why: INTERNAL_ME },
  "packages/notifications/src/meeting-visibility.ts": { kind: "fuori", why: "chi vede una riunione: `/api/me/meetings`, `/api/me/calendar` e le proposte" },
  "packages/notifications/src/waiting-customers.ts": { kind: "fuori", why: INTERNAL_ME },
  // Terza verifica della review, l'elenco allargato: esecuzioni ed eventi delle automazioni, eventi e
  // input delle sessioni, conversazioni e proposte di Claude, Chat, card dell'inbox, filtri salvati,
  // cronologia della ricerca; più `packages/db/src`.
  "apps/server/src/auth/session.ts": { kind: "fuori", why: "risolve l'utente dei token (chat, chiavi, OAuth): non restituisce contenuto" },
  "apps/server/src/automations/inbound-hook.ts": { kind: "fuori", why: "il webhook in arrivo delle automazioni generali: pubblico col suo segreto, non il token" },
  "apps/server/src/chat/access.ts": { kind: "fuori", why: "chi vede e legge un canale: rotte della Chat; per «chi si conosce» col token i canali li toglie `people-known.ts`" },
  "apps/server/src/chat/attachments.ts": { kind: "fuori", why: INTERNAL_CHAT },
  "apps/server/src/chat/events.ts": { kind: "fuori", why: INTERNAL_CHAT },
  "apps/server/src/chat/links.ts": { kind: "fuori", why: INTERNAL_CHAT },
  "apps/server/src/chat/service.ts": { kind: "fuori", why: INTERNAL_CHAT },
  "apps/server/src/claude-actions/catalog.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/claude-actions/execute.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/claude-actions/undo.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/routes/filters.ts": { kind: "fuori", why: "i filtri salvati: rotte negate al token (D10)" },
  "apps/server/src/routes/project-statuses.ts": { kind: "progetto", why: "riscrive i filtri salvati che citano uno stato del progetto: " + WRITES },
  "apps/server/src/services/alert-subscriptions.ts": { kind: "fuori", why: "`/api/me/alert-subscriptions` e `/api/inbox/…`: interne" },
  "apps/server/src/services/automation-origin.ts": { kind: "progetto", why: "l'origine di una decisione (fetta 4.2): solo il codice dell'automazione e il numero dell'esecuzione, mai il titolo né l'evento" },
  "apps/server/src/services/claude-citations.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/claude-contexts-view.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/claude-conversation-questions.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/claude-suggestions.ts": { kind: "fuori", why: INTERNAL_CLAUDE },
  "apps/server/src/services/home.ts": { kind: "fuori", why: "la Home personale e di reparto: `/api/me` e la Home di reparto, negata al token" },
  "apps/server/src/services/notifications-propagation.ts": { kind: "progetto", why: "chiude le card di una decisione presa sul progetto: " + WRITES },
  "apps/server/src/services/people-known.ts": { kind: "scope", why: "«chi si conosce»: progetti dello scope, e col token niente canali della Chat" },
  "apps/server/src/services/pr-alerts.ts": { kind: "progetto", why: "l'avviso di una PR aperta: " + WRITES },
  "apps/server/src/services/pulse.ts": { kind: "progetto", why: "lo stato delle proposte del pulse del progetto, per chi guarda" },
  "apps/server/src/services/questions.ts": { kind: "progetto", why: "dalla card della domanda dell'agente ricava solo il job della task" },
  "apps/server/src/services/task-filters.ts": { kind: "scope", why: "un filtro salvato (della persona) non si applica col token (D10)" },
  "packages/db/src/closures.ts": { kind: "fuori", why: "lo scrittore delle chiusure: il worker e le rotte `/api/closures`, negate al token" },
  "packages/db/src/drive-references.ts": { kind: "progetto", why: "i riferimenti a Google Drive già nel Drive di un progetto (decisione 5)" },
  "packages/db/src/email-proposal-cards.ts": { kind: "fuori", why: INTERNAL_ME },
  "packages/db/src/mail-classify-gate.ts": { kind: "fuori", why: "la classificazione della posta, nel worker" },
  "packages/db/src/storage-orphans.ts": { kind: "fuori", why: "la pulizia oraria degli allegati orfani, senza rotta" },
  "packages/db/src/testing.ts": { kind: "fuori", why: "gli aiuti dei test" },
  "packages/notifications/src/inbox-visibility.ts": { kind: "fuori", why: "la visibilità delle card dell'inbox: interna (`notifications`)" },
  "packages/notifications/src/project-pulse-summary.ts": { kind: "progetto", why: "il polso del progetto: i lavori che aspettano chi guarda" },
  "packages/notifications/src/publish.ts": { kind: "progetto", why: "pubblica le card degli eventi del progetto: " + WRITES },
  "packages/notifications/src/unread.ts": { kind: "fuori", why: "il conto delle card non lette: inbox interna" },
  // Sviluppo prodotti, fetta 5: la cartella Google dei traguardi e il service account d'istanza.
  "apps/server/src/drive/milestone-folders.ts": { kind: "progetto", why: "la cartella dei traguardi di un progetto (rotte `onProject`): un collegamento già nel Drive del progetto, o creato dal service account d'istanza (decisione 5)" },
  "apps/server/src/routes/google-service-account.ts": { kind: "fuori", why: "Admin → Google: d'istanza (`integrations.manage`, che il token non ha); scrivere e togliere vogliono la riconferma, mai del token; la chiave non esce mai" },
  "packages/notifications/src/drive-folder-create.ts": { kind: "progetto", why: "crea o ritrova la cartella di un traguardo del progetto col service account d'istanza; restituisce solo nome e link della cartella, mai la chiave" },
  "packages/notifications/src/google-service-account.ts": { kind: "fuori", why: "`loadServiceAccount` decifra la chiave d'istanza solo per chiedere il token a Google: non la restituisce a nessuna rotta" },
};

const TABLES = [
  "emailMessages", "emailBodies", "emailProposals", "emailProposalRecipients", "googleAccounts", "calendarEvents", "calendarSeries",
  "calendarSeriesRecurrence", "calendarProposals", "calendarProposalRecipients", "meetingNotes", "mailOutgoing", "mailDrafts",
  "mailDraftAttachments", "driveFolderLinks", "agentSessions", "automationRuns",
  // Terza verifica della review: l'elenco allargato.
  "automationRunLog", "automationRunInputs", "automationEvents", "agentSessionEvents", "agentSessionInputs", "claudeConversations",
  "claudeProposals", "claudeTurnCitations", "chatMessages", "chatChannels", "taskFilters", "pinnedTaskFilters", "searchHistory",
  // Sviluppo prodotti, fetta 5: le creazioni delle cartelle dei traguardi e la chiave del service account d'istanza.
  "driveFolderCreations", "googleSaKeyEncrypted",
];
const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
/**
 * Le tabelle, col nome dello schema e con quello SQL. `notifications` a parte:
 * mai l'import di `@stubwise/notifications` né una stringa fra virgolette
 * (il motivo `"notifications"` delle rotte interne), solo la tabella usata.
 */
const PERSONAL = new RegExp(
  `\\b(${[...TABLES, ...TABLES.map(snake)].join("|")})\\b|(?<![@/\\w"'\`-])notifications(?=[.,)\\s}])`,
);
const CHECKS_SCOPE = /currentOAuthScope\(|runTitlesFor\(|runTitleReadableSql\(|runRowOf\(|productSourceViews\(/;

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../../../..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("chi legge le tabelle personali (elenco chiuso, D10)", () => {
  const found = [...sources(join(root, "apps/server/src")), ...sources(join(root, "packages/notifications/src")), ...sources(join(root, "packages/db/src"))]
    .map((path) => relative(root, path))
    // Lo schema le DEFINISCE, l'indice le esporta.
    .filter((path) => path !== "packages/db/src/schema.ts" && path !== "packages/db/src/index.ts")
    .filter((path) => PERSONAL.test(stripComments(readFileSync(join(root, path), "utf8"))))
    .sort();

  it("l'elenco è ESATTAMENTE questo, ognuno col suo motivo", () => {
    expect(found).toEqual(Object.keys(READERS).sort());
    expect(Object.entries(READERS).filter(([, m]) => m.why.trim() === "").map(([p]) => p)).toEqual([]);
  });

  it("chi è marcato `scope` controlla davvero lo scope", () => {
    const wrong = Object.entries(READERS)
      .filter(([, m]) => m.kind === "scope")
      .filter(([path]) => !CHECKS_SCOPE.test(stripComments(readFileSync(join(root, path), "utf8"))))
      .map(([path]) => path);
    expect(wrong).toEqual([]);
  });
});
