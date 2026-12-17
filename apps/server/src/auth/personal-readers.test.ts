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
  "apps/server/src/services/closures.ts": { kind: "fuori", why: "le chiusure (la mail fonte): rotte `/api/closures` negate al token" },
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
};

const PERSONAL =
  /\b(emailMessages|emailBodies|emailProposals|emailProposalRecipients|googleAccounts|calendarEvents|calendarSeries|calendarSeriesRecurrence|calendarProposals|calendarProposalRecipients|meetingNotes|mailOutgoing|mailDrafts|mailDraftAttachments|driveFolderLinks|agentSessions|automationRuns|email_messages|email_bodies|email_proposals|email_proposal_recipients|google_accounts|calendar_events|calendar_series|calendar_proposals|calendar_proposal_recipients|meeting_notes|mail_outgoing|mail_drafts|drive_folder_links|agent_sessions|automation_runs)\b/;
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
  const found = [...sources(join(root, "apps/server/src")), ...sources(join(root, "packages/notifications/src"))]
    .map((path) => relative(root, path))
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
