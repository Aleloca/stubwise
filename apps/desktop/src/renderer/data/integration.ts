import {
  AUTOMATION_F1_AVAILABILITY,
  AUTOMATION_F2_AVAILABILITY,
  AUTOMATION_F3_AVAILABILITY,
  AUTOMATION_F4_AVAILABILITY,
  AUTOMATION_W41_AVAILABILITY,
  AUTOMATION_W42_AVAILABILITY,
  AUTOMATION_W5_AVAILABILITY,
  type AutomationAvailability,
} from "@stubwise/shared";
import { isAppBuild } from "./build";

/**
 * Cosa è integrato col server vero in questa build (integrazione area 2,
 * fetta 1: `docs/plans/2026-11-09-integrazione-area2-task-design.md`, «Le
 * aree non ancora integrate»). Nel prototipo tutto; nella build app solo
 * l'ossatura e le Tasks. Il resto resta nella navigazione con lo stato
 * neutro «in arrivo», senza dati: nessuna sua lettura parte.
 */
export type IntegrationTarget =
  | { kind: "destination"; name: string }
  | { kind: "projectSection"; name: string }
  | { kind: "projectSettings"; name: string }
  | { kind: "admin"; name: string }
  | { kind: "taskView"; name: string }
  | { kind: "feature"; name: string };

/**
 * Le fette integrate. Una fetta nuova aggiunge qui le sue voci. Fetta 2
 * (`docs/plans/2026-11-09-integrazione-area2-fetta2-design.md`): il Planning
 * (trasversale e di progetto), La mia settimana (`/home?view=week`, la
 * funzione `my-week`: la Home a blocchi resta «in arrivo»), la Timeline e la
 * settimana pianificata (`planning-week`). Fetta 3
 * (`docs/plans/2026-11-09-integrazione-area2-fetta3-design.md`): la Home a
 * blocchi (`home`), i filtri salvati (`filters`, `saved-filters`) e i ruoli di
 * reparto (`department-home`: chi dispone la Home del reparto). I blocchi della
 * Home delle aree non integrate si spengono da soli (`registry.ts`, `area`).
 * `department-permissions` (un reparto che dà permessi di progetto) è accesa
 * dall'area 9, F8. Fetta 4
 * (`docs/plans/2026-11-09-integrazione-area2-fetta4-design.md`): Overview e
 * Requests di progetto, «Tutti i progetti» (`portfolio`); un progetto atterra
 * di nuovo sull'Overview. Refinement, task eliminate, archiviati, interruttori
 * di brief e report e pausa della coda restano delle loro aree. Area 3, fetta
 * 3a (`docs/plans/2026-11-10-integrazione-area3-claude-design.md`): la
 * destinazione `claude` con le sole sessioni di lavoro, e la funzione
 * `claude` (la sezione della task in lettura).
 */
const INTEGRATED: Record<IntegrationTarget["kind"], ReadonlySet<string>> = {
  // Area 4, fetta 1: la Chat fra persone (`chat`, destinazione e sezione di progetto).
  // Area 5, fetta 2: il Drive (`drive`, destinazione, sezione e feature).
  // Area 6, fetta 1: il Calendario in lettura (`calendar`) e la Posta (`mail`).
  // Area 7, fetta 1: le Automations (`automations`, destinazione, sezione e feature).
  // Area 10, cassaforte: la pagina unica Vault (`vault`) e la sezione Credentials.
  destination: new Set(["home", "projects", "planning", "filters", "claude", "chat", "drive", "calendar", "mail", "automations", "vault"]),
  // Area 5, fetta 1: i Docs del progetto (`docs`, sezione e feature).
  // Area 8, fetta 1: la sezione Releases con le sole PR aperte (`releases-prs`).
  // Area 8, fetta 3: Support (le conversazioni coi clienti, letture e scritture).
  // Area 8, F4a: i Server in sola lettura (`servers`, sezione e Amministrazione).
  projectSection: new Set(["overview", "tasks", "requests", "planning", "chat", "docs", "drive", "automations", "releases", "support", "servers", "credentials"]),
  // Stati e soglie del progetto.
  // Area 8, fetta 1 (46): «Repositories» ridotta al solo blocco «Releases» (`releases-repo-settings`).
  // Area 9, F1, R8: Members sulle letture calcolate del server.
  // Area 9, F2: Change log sulla lettura del server.
  // Area 9, F5: Integration (chiave d'ingestione, webhook git) e Plugins dal server.
  // Area 9, F6: Archive (anteprima e archiviazione), con la funzione `archive`.
  projectSettings: new Set([
    // Clienti di progetto (fetta 2, 4 dic 2026): `GET/POST /api/projects/:id/clients`.
    "clients",
    // Tipi di task del progetto (Sviluppo prodotti, fetta 1a): `GET/POST /api/projects/:id/task-types`.
    "task-types",
    // Campi personalizzati (Sviluppo prodotti, fetta 1b): `GET/POST /api/projects/:id/fields`.
    "fields",
    // Sviluppo prodotti, fetta 5: la cartella madre e il modello delle sottocartelle (`/api/projects/:id/drive/settings`).
    "drive",
    // API pubbliche, fetta 1: le chiavi API del progetto (`GET /api/projects/:id/api-keys`).
    "api-keys",
    "statuses",
    "repositories",
    "members",
    "changelog",
    "integration",
    "plugins",
    "archive",
    // Registro, area 9 r.1121: gli interruttori del progetto (Docs notturni,
    // report, discovery, pulse coi giorni, brief) e il tetto delle correzioni,
    // sulla lettura e la PATCH del progetto.
    "automations",
    // Ritiro del web vecchio (inventario 1.3): General (nome, descrizione,
    // modulo Docs) e AI (l'account preferito), sulla PATCH del progetto.
    "general",
    "ai",
    // E Usage, per chi ha `project.usage.view`, sul filtro per progetto di
    // `GET /api/ai-usage/summary`.
    "usage",
  ]),
  // Area 9, F1, R9: «Who can?» sulle rotte del server.
  // Area 9, F1, R7: People e Roles sulle letture calcolate del server.
  // Area 9, F2: Change log.
  // Area 9, F3: Outgoing webhooks sulle rotte del server.
  // Area 9, F3: la voce AI, scheda per scheda (`ai-<tab>` fra le funzioni).
  admin: new Set([
    // API pubbliche, fetta 1: le chiavi API (`/api/api-keys`).
    "api-keys",
    // «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app OAuth (`/api/oauth-apps`).
    "oauth-apps",
    "departments",
    "servers",
    "who-can",
    "people",
    "roles",
    "changelog",
    "webhooks",
    "ai",
    // Area 9, F3: Google Workspace e Git accounts sulle rotte del server.
    "google",
    "git-accounts",
    "plugins",
    "storage",
    // Area 9, F4: lo Stato dell'istanza, con pausa, ripresa e rilancio.
    "status",
    // Area 9, F6: Repositories (collegati e senza progetto), accesa con Archive:
    // il toast di Delete porta lì.
    "repositories",
  ]),
  taskView: new Set(["list", "board", "timeline"]),
  feature: new Set([
    // Le workspace (shape workspaces.md): colonna di All projects, pagina
    // filtrata, People, Members e Settings → General, sulle rotte `/api/workspaces`.
    "workspaces",
    // Ritiro del web vecchio (27 nov 2026): le proposte del polso in «Da decidere».
    "pulse-proposals",
    // Registro, area 9 r.1121: le frasi «spento» di brief, Docs notturni,
    // pulse e report (panoramica, Docs, Activity), dagli interruttori veri.
    "project-switches",
    // Area 9, F6: archiviare, riaprire ed eliminare un progetto (la scheda
    // Archived di All projects, la pagina dell'archiviato, Delete).
    "archive",
    // Area 9, F8: un reparto dà permessi di progetto (la riga «gives…», la
    // tabella del pannello coi motivi dell'anteprima del server).
    "department-permissions",
    // Area 9, F8 (F8-3 = a): il server chiede la riconferma sui reparti quando
    // si danno accessi; il pannello passa dal dialogo (il PAT del desktop
    // riconfermato vale, 0132).
    "department-reauth",
    // Area 7, fetta 1: le Automations (Home, «Da decidere», ⌘K, righe d'origine).
    "automations",
    // Area 7, fetta 2: email e attese (passo «Manda email», attese, «ripeti
    // finché», inizi a orario ed «email in arrivo»), con la casella vera.
    "automations-f2",
    // Area 7, fetta 3: i passi di Claude (la prova con Claude vero dal server,
    // col costo da confermare; il budget mensile prima di ogni passo).
    "automations-f3",
    // Area 7, fetta 4: le generali, le sorgenti webhook con la tabella cliente
    // → progetto e il tetto del webhook, «avvia un'altra» (via di 46 dopo la
    // review del renderer della F4, 13 nov 2026).
    "automations-f4",
    // Sviluppo prodotti, fetta 4.1: l'inizio «traguardo creato» e il «crea task» ricco (tipo,
    // padre, bloccanti, date relative, azienda, valori dei campi).
    "automations-w41",
    // Sviluppo prodotti, fetta 4.2: trova task, chiedi e registra una decisione, aggiorna task.
    "automations-w42",
    // Sviluppo prodotti, fetta 5: il passo «crea cartella Google» (la cartella del traguardo, col service account).
    "automations-w5",
    // Area 8, fetta 1 (R-1 = a): le PR aperte, la coda, il merge in due passi,
    // «Chiedi modifiche», «Solo analisi» e le note della PR. I rilasci
    // (`releases`), gli ambienti (`environments`) e le impostazioni del
    // repository (`releases-repo-settings`) restano «in arrivo».
    "releases-prs",
    // I rilasci: elenco e dettaglio (stato derivato, run col link al
    // provider), «Fai sistemare a Claude», la Home «Rilasci».
    "releases",
    // Le impostazioni di rilascio del repository (PR dei colleghi, pipeline,
    // ramo), nella sezione «Repositories» ridotta (decisione di 46).
    "releases-repo-settings",
    // «Spiega» un rilascio: Claude lo legge col tool `read_release` (verde col golden di 72).
    "releases-explain",
    // La ricerca ⌘K dei rilasci (rimandi, lotto 5; 72, 6ea466fa2).
    "releases-search",
    // Area 8, fetta 2 (R6): Preferenze → Notifiche sulle iscrizioni vere
    // (righe e stati dal server), la campanella del progetto e il menu
    // degli avvisi nel pannello. «Don't alert me» dalla card è `alerts-mute`.
    "alerts",
    // Area 8, fetta 3: Support — elenco, dettaglio, anteprima, risposta,
    // «Apri la richiesta», «Not concluded» e i widget (`support-widgets`, sulle
    // rotte di oggi). Email, «Segui» e la bozza di Claude non ci sono più
    // (decisione del maintainer: il team non scrive al cliente). «Clienti in
    // attesa» della Home è uscito da Support: viene dalla posta (`mail-waiting`).
    "support",
    "support-widgets",
    // La ricerca ⌘K di Support (rimandi, lotto 5; 72, d74cf6285).
    "support-search",
    // API per i siti (S6): il segreto d'identità dei clienti e «Solo clienti
    // verificati» nei widget, «verificato» / «dichiarato» nel dettaglio.
    "support-identity",
    // Area 9, F1, R4a: Preferenze → Account (profilo, foto, email, password).
    // Area 9, F3: le schede della voce AI accese (`AiPage`).
    "ai-automation",
    "ai-providers",
    "ai-models",
    "ai-budget",
    "ai-usage",
    // Area 9, F4: la pausa della coda nella colonna e in Tutti i progetti.
    "queue-pause",
    // Registro, «I blocchi dell'istanza fuori dalla pausa»: i blocchi dal server
    // (budget e pausa per progetto, i caricamenti da `GET /api/storage/uploads`);
    // si rileggono alla lettura dopo, nessun evento quando cambiano.
    "instance",
    "prefs-account",
    // Registro, A9 r.1200 (decisione del maintainer del 23 nov 2026, «Anche in
    // Preferenze»): le caselle Google in Account, sulle rotte del cassetto.
    "prefs-mailboxes",
    // Area 9, F1, R4b: Preferenze → Security (sul desktop le passkey restano del browser).
    "prefs-security",
    // Area 9, F1, R4c e R4d: Tokens e Claude Code (`/api/pats`), Language &
    // theme (gli stessi controlli del menu del profilo).
    "prefs-tokens",
    // «Accedi con Stubwise» (fetta 6): le app collegate (`/api/me/oauth-grants`).
    "prefs-connected-apps",
    "prefs-claude-code",
    "prefs-look",
    // Area 9, F1, R10: «Restore» e «Move to New» dell'Inbox.
    "notification-restore",
    // Area 8, F4a: i Server (letture e scritture, la chiave una volta).
    "servers-monitor",
    // La ricerca ⌘K dei server (rimandi, lotto 5; 72, a7557fe21).
    "servers-search",
    "servers-write",
    // «New server» dalla sezione di un progetto: dentro un ambiente, per tutto
    // il progetto (decisione c di 46: l'ambiente senza repository).
    "servers-create-in-env",
    // Area 8, F4b: l'analisi del server (le analisi lette da `serverOps.analyses`
    // sugli episodi e l'ultima a mano). Il bottone dell'analisi a mano segue
    // `canStartAnalysis` del server; la frase «niente letture SSH» aspetta
    // l'SSH (`servers-ssh`).
    "servers-analysis",
    // I tetti dell'analisi (R0-C), sotto Amministrazione → AI → Budget, su
    // GET/PUT /api/settings/server-analysis (registro, A8 r.964).
    "servers-analysis-limits",
    // Area 8, F4b: l'accesso SSH di sola lettura (`client.serverOps.ssh*`): lo
    // stato a chi vede il server (il riassunto del dettaglio), la vista intera
    // e le azioni a chi ha `servers.ssh.manage`, rigenerazione compresa (una
    // chiave sola: la vecchia smette subito, decisione del maintainer).
    "servers-ssh",
    // Area 8, F4b: la sezione Server della task e la correzione (piano dalla
    // vista, approva col digest, rifiuta con la nota, stop, il registro dei
    // comandi), su `GET /api/tasks/:id/server` e `client.serverOps`.
    "servers",
    // Gli ambienti col form (spenti dalla F1): i server si scelgono fra quelli visibili.
    "environments",
    // Area 8, F4b (R0-D): i container di un ambiente su un suo server
    // (`PUT …/environments/:id/containers`), scelti dal catalogo del server.
    "environment-containers",
    // «Don't alert me about this» dalla card (S6, `POST /api/inbox/:id/mute-type`),
    // con l'«Annulla» nel progetto della card; non su una card arrivata da obbligatorio.
    "alerts-mute",
    "notifications",
    "search",
    "task-detail",
    // Lotto 8, §1 (72, a5fdd0c23): i contesti di Claude che si accumulano.
    "claude-contexts",
    "new-task",
    "planning-week",
    "my-week",
    "saved-filters",
    "department-home",
    "portfolio",
    // Area 3, fetta 3a «Guardare»: le sessioni di lavoro in lettura (pagina
    // Claude, sezione Claude della task, una sessione seguita nel pannello).
    // Restano spente la chat libera (`claude-chat`, il riquadro come chat
    // compreso), le azioni (`claude-actions`, 3b) e le voci di Claude in «Da
    // decidere» (`claude-decisions`, 3b).
    "claude",
    // Fetta 3b «Agire»: le azioni della sezione, delle sessioni e del riquadro
    // (la sessione seguita), e le voci di Claude in «Da decidere».
    "claude-actions",
    "claude-decisions",
    // Fetta 3c: il refinement delle richieste («Refine with Claude»).
    "refine",
    // Chat con Claude, fetta 2: le conversazioni libere PRIVATE («Mine»,
    // «New», N) e, sotto, il riquadro. Restano spente le domande della doc
    // di prodotto (`product-docs`).
    "claude-chat",
    // Area 10, F7: la riga «Claude can help you…» e il suo «Not now», decisi dal server.
    "claude-suggestions",
    // Area 11, F1 (R11-1): lo spazio Product, l'editor, la cronologia e Segui.
    "product-space",
    // Area 11, F2 (R11-2): i fili ancorati, «Resolve», le risposte, le
    // menzioni «@» e la loro card nell'inbox.
    "product-comments",
    // Area 11, F3 (R11-3): «In Product» in ⌘K (lo spazio e la ricerca
    // globale) e l'esportazione in PDF e Word.
    "product-search",
    "product-export",
    // Area 11, F4 (R11-4): gli avatar, i cursori, «X is writing here», i
    // blocchi degli altri senza ricaricare (lo stream della pagina e il
    // battito); il 409 `section_busy` dice chi tiene la sezione.
    "product-live",
    // Area 11, F5 (R11-5): il segno di Claude, «Looks good», «Undo», «Undo
    // all», le domande con le loro scelte, Home «Decide», le domande da
    // chiudere nel riquadro e la riga «riprende quando…». «Open a request»
    // torna con F6.
    "product-docs",
    // Area 11, F6 (R11-6): i gesti di Claude sulla doc — la prima versione
    // col suo «Stop», dalla doc al backlog, le richieste nate dalla pagina, le
    // bozze di schermata, il gruppo di Claude nel «⋯» e nel menu del titolo,
    // «Screen sketch» in «/», le sei voci nel riquadro e nella chat.
    "product-claude-actions",
    // Fetta 3.0 della chat: «Elimina task», a mano dal menu «⋯» della task.
    "task-delete",
    // Sviluppo prodotti, fetta 1d: la pagina del traguardo (campi, task, storia) sulle rotte `/api/milestones/:id/…`.
    "milestone-page",
    // Fetta 2 della chat, il riquadro (⌘J, ⌘K «Ask Claude…») col chip del contesto.
    "claude-panel",
    // Fetta 3e: Claude fra gli assegnatari, solo nei progetti che la sua riga
    // di `/api/people` elenca (`claudeAssignableProjectIds`).
    "claude-assign",
    // «Link a person» nello standup (3e.2): sul web con la riconferma, dal
    // desktop il gesto apre il web.
    "commit-author-link",
    // Chat, fetta 3: le proposte e le azioni di Claude (A/B, «Undo»), la riga
    // di benvenuto del prototipo e i comandi «/» d'azione.
    "claude-chat-actions",
    // Chat, fetta 5: le conversazioni pubbliche («Public», «Make public»,
    // la riconferma del seguito privato) e la continuazione.
    "claude-public",
    // Area 4, fetta 1: la Chat fra persone (vedi CHAT_LATER_FEATURES per le fette dopo).
    "chat",
    // Area 4, fetta 2: DM, canali privati e generali, ricerca, domande e
    // «Da decidere», «anche nel canale», task e richieste da un messaggio
    // (le citazioni non hanno un flag: c'erano già, ora si risolvono).
    "chat-dm",
    "chat-private",
    "chat-general",
    "chat-search",
    "chat-questions",
    "chat-also-in-channel",
    "chat-from-message",
    // Fetta 3: @Claude nei canali.
    "chat-claude",
    // Fetta 4: gli eventi dei progetti nei canali e gli allegati.
    "chat-events",
    "chat-attachments",
    // Area 6, fetta 1: il cassetto Google (account e caselle, comune a Posta e
    // Calendario).
    "google-account",
    // Area 6, F5b: Google Drive nel Drive dei progetti (riferimenti, cartelle
    // collegate, Togli e Nascondi, i file non disponibili), la ricerca fuori
    // dai progetti, la voce «drive» del cassetto e gli allegati come link.
    "google",
    // Area 6, fetta 1: il Calendario in LETTURA (la destinazione e il blocco
    // «Prossimi appuntamenti» della Home), con le serie.
    "calendar",
    // Area 6, fetta 4: scrivere sul Calendario (nuova riunione, rispondi,
    // modifica, sposta, elimina, il progetto a mano, la disponibilità).
    "calendar-write",
    // Area 6, F5a: le riunioni registrate (l'email di Gemini sul messaggio, il
    // riassunto e le task di una riunione, la scheda di preparazione, «Open
    // the meeting» per nota). Il Drive Google (`google`) resta della F5b.
    "meeting-notes",
    // F1.2: «Aggiorna ora» di una casella (Posta e Calendario).
    "google-sync",
    // Area 6, fetta 1: la Posta TRATTATA per conversazione, la lettura, le
    // proposte della casella, letto/non letto con Gmail.
    "mail",
    // Area 6, fetta 3: scrivere (Rispondi, Rispondi a tutti, Inoltra, Nuova,
    // le bozze di Gmail, gli allegati, Invia coi 10 s del server).
    "mail-write",
    // F3: la bozza di Claude nel compositore (lo stream dal main sul desktop).
    "mail-claude-draft",
    // Area 6, fetta 2: la classificazione nuova, cioè importanza e scadenza delle
    // conversazioni, «Importanti» e il blocco Home «Posta importante».
    "mail-importance",
    // Area 8: «Clienti in attesa» della Home dalla posta delle mie caselle (72, W2–W3).
    "mail-waiting",
    // Area 6, fetta 2: la proposta condivisa coi campi modificabili, la
    // conferma parziale e gli incaricati fuori dal progetto come Contributor.
    "mail-proposal-edit",
    "mail-contributors",
    // Area 5, fetta 1: i Docs «come oggi» (spazi, albero, pagine, manuali,
    // generazione, ricerca, chat senza streaming, grafo).
    "docs",
    // Area 5, fetta 2: il Drive dei file CARICATI «come oggi» (elenco,
    // dettaglio, ricerca per nome, caricare, eliminare, aprire, «Save to
    // Drive», le citazioni F). Google (`google`, area 6) e il contenuto (F3)
    // restano fuori.
    "drive",
  ]),
};

/**
 * Area 4, la Chat fra persone: dalla fetta 1 sono accesi la destinazione, la
 * sezione di progetto e la feature `chat` (canali di progetto e il «general»,
 * messaggi, thread, reazioni, letti, menzioni); dalla fetta 2 anche
 * `chat-dm`, `chat-private`, `chat-general`, `chat-search`,
 * `chat-questions`, `chat-also-in-channel` e `chat-from-message`; dalla
 * fetta 3 `chat-claude` (@Claude nei canali); dalla fetta 4 `chat-events`
 * (gli eventi dei progetti nei canali) e `chat-attachments` (gli allegati).
 * Sono tutti accesi: l'elenco resta per i test che li spengono uno per uno.
 */
export const CHAT_LATER_FEATURES = [
  "chat-dm",
  "chat-private",
  "chat-general",
  "chat-search",
  "chat-questions",
  "chat-also-in-channel",
  "chat-from-message",
  "chat-claude",
  "chat-events",
  "chat-attachments",
] as const;

export function isIntegrated(target: IntegrationTarget): boolean {
  if (!isAppBuild()) return true;
  return INTEGRATED[target.kind].has(target.name);
}

/**
 * Sul server vero una richiesta nuova passa dall'intake (può essere fusa da
 * sola in una esistente) e «Fondi in…» riscrive la destinazione col modello
 * (decisioni del maintainer, fetta 4): l'app mostra l'attesa, «Unita a R12» e
 * «Riprova». Nel prototipo creare e fondere sono immediati: lì non si mostra.
 */
export function serverIntake(): boolean {
  return isAppBuild();
}

/**
 * Sul server vero eliminare una task porta via anche il lavoro di Claude su
 * di lei (sessioni, piano, domande; decisione del maintainer del 10 nov
 * 2026): il dialogo lo dice. Nel prototipo le sessioni restano.
 */
export function serverDeletesClaudeWork(): boolean {
  return isAppBuild();
}

/**
 * Sul server vero le conversazioni con Claude inattive da 14 giorni si potano
 * (come le altre sessioni): la casella lo dice. Nel prototipo non si potano.
 */
export function chatRetentionDays(): number | null {
  return isAppBuild() ? 14 : null;
}

/** Scorciatoia per una funzione trasversale (`feature`). */
export function featureIntegrated(name: string): boolean {
  return isIntegrated({ kind: "feature", name });
}

/**
 * Dove si atterra entrando (login, primo avvio, invito, indirizzo vuoto): la
 * Home, o La mia settimana dove la Home a blocchi non è ancora integrata.
 */
export function landingSearch(): { view?: "week" } {
  return isIntegrated({ kind: "destination", name: "home" }) ? {} : { view: "week" };
}

/**
 * Il bersaglio di un indirizzo dell'app (la pagina nell'area di lavoro), con
 * la chiave del suo titolo; `null` per un indirizzo che si risolve da solo
 * (l'indice di un progetto o dell'amministrazione, che reindirizzano). La
 * query conta per `/home`: `?view=week` è La mia settimana, non la Home.
 */
export function integrationTargetOf(
  pathname: string,
  search: { view?: unknown } = {},
): { target: IntegrationTarget; titleKey: string } | null {
  const parts = pathname.split("/").filter(Boolean);
  const [first, second, third] = parts;
  if (!first) return null;
  // «Altro» del formato compatto: solo collegamenti, ciascuno col suo cancello.
  if (first === "more") return null;
  if (first === "p") {
    if (!third) return null;
    if (third === "settings") {
      const name = parts[3];
      if (!name) return null;
      return { target: { kind: "projectSettings", name }, titleKey: `settings.sections.${name}` };
    }
    // Area 11 (D-7 = a): lo spazio della doc di prodotto sta nella sezione Docs,
    // con la sua funzione (`product-space`, accesa con F1).
    if (third === "docs" && parts[3] === "product")
      return { target: { kind: "feature", name: "product-space" }, titleKey: "productDocs.space.title" };
    // Sviluppo prodotti, fetta 1d: la pagina di un traguardo non è una sezione del progetto, ha la sua funzione.
    if (third === "milestones" && parts[3])
      return { target: { kind: "feature", name: "milestone-page" }, titleKey: "overview.milestones.page.kicker" };
    return { target: { kind: "projectSection", name: third }, titleKey: `project.sections.${third}` };
  }
  if (first === "admin") {
    if (!second) return null;
    return { target: { kind: "admin", name: second }, titleKey: `admin.sections.${second}` };
  }
  // La pagina di un archiviato vive con All projects, ma è dell'archivio (area 9c).
  if (first === "archived") return { target: { kind: "feature", name: "archive" }, titleKey: "nav.projects" };
  if (first === "projects") {
    // «Tutti i progetti» (il portafoglio) è della fetta 4; la colonna resta.
    return { target: { kind: "feature", name: "portfolio" }, titleKey: "nav.projects" };
  }
  // Preferenze → Notifiche (area 8, F2): la funzione `alerts`; le altre
  // sezioni delle Preferenze restano della loro area.
  if (first === "preferences" && (!second || second === "notifications")) {
    return { target: { kind: "feature", name: "alerts" }, titleKey: "prefs.sections.notifications" };
  }
  // Area 9, F1: ogni altra sezione delle Preferenze ha la sua funzione
  // (`prefs-account`, `prefs-security`, …), accesa quando è collegata.
  if (first === "preferences" && second) {
    return { target: { kind: "feature", name: `prefs-${second}` }, titleKey: `prefs.sections.${second}` };
  }
  if (first === "home" && search.view === "week") {
    return { target: { kind: "feature", name: "my-week" }, titleKey: "column.subviews.home.week" };
  }
  return { target: { kind: "destination", name: first }, titleKey: `nav.${first}` };
}

/**
 * Le generali, le sorgenti e la tabella cliente → progetto (area 7, F4): nel
 * prototipo sempre, nella build app con `automations-f4`.
 */
export function generalsAvailable(): boolean {
  return !isAppBuild() || featureIntegrated("automations-f4");
}

/**
 * Sviluppo prodotti, fetta 4.1 (review D11): i dettagli del «crea task» ricco nel costruttore
 * (nome dei dati, tipo, padre, bloccanti, date relative, valori): nel
 * prototipo sempre, nella build app con `automations-w41`.
 */
export function richTaskAvailable(isOn: (feature: string) => boolean = featureIntegrated): boolean {
  return !isAppBuild() || isOn("automations-w41");
}

/**
 * I passi e gli inizi delle Automations che questa build offre (area 7, per
 * fette): nella build app quelli della fetta 4 (funzione `automations-f4`;
 * senza, la 3 con `automations-f3`, la 2 con `automations-f2`, o la 1), nel
 * prototipo tutti (`undefined`). La leggono il costruttore («Coming soon») e
 * la validazione (`not_available`), così non possono dire due cose diverse.
 */
export function automationAvailability(): AutomationAvailability | undefined {
  if (!isAppBuild()) return undefined;
  if (featureIntegrated("automations-w5")) return AUTOMATION_W5_AVAILABILITY;
  if (featureIntegrated("automations-w42")) return AUTOMATION_W42_AVAILABILITY;
  if (featureIntegrated("automations-w41")) return AUTOMATION_W41_AVAILABILITY;
  if (featureIntegrated("automations-f4")) return AUTOMATION_F4_AVAILABILITY;
  if (featureIntegrated("automations-f3")) return AUTOMATION_F3_AVAILABILITY;
  return featureIntegrated("automations-f2") ? AUTOMATION_F2_AVAILABILITY : AUTOMATION_F1_AVAILABILITY;
}
