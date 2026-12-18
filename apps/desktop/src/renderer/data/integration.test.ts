import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN_SECTIONS, APP_ROUTES, PROJECT_SECTIONS, PROJECT_SETTINGS_SECTIONS } from "./routes";
import { AUTOMATION_W42_AVAILABILITY, AUTOMATION_W5_AVAILABILITY } from "@stubwise/shared";
import {
  CHAT_LATER_FEATURES,
  automationAvailability,
  generalsAvailable,
  richTaskAvailable,
  integrationTargetOf,
  isIntegrated,
  landingSearch,
  type IntegrationTarget,
} from "./integration";

afterEach(() => vi.unstubAllEnvs());

const ALL: IntegrationTarget[] = [
  ...APP_ROUTES.map((name) => ({ kind: "destination", name }) as const),
  ...PROJECT_SECTIONS.map((s) => ({ kind: "projectSection", name: s.id }) as const),
  ...PROJECT_SETTINGS_SECTIONS.map((s) => ({ kind: "projectSettings", name: s.id }) as const),
  ...ADMIN_SECTIONS.map((s) => ({ kind: "admin", name: s.id }) as const),
  ...(["list", "board", "timeline"] as const).map((name) => ({ kind: "taskView", name }) as const),
  ...(
    [
      "notifications",
      "search",
      "task-detail",
      "claude-contexts",
      "new-task",
      "view-as",
      "claude-panel",
      "claude-assign",
      "commit-author-link",
      "planning-week",
      "my-week",
      "saved-filters",
      "department-home",
      "department-permissions",
      "department-reauth",
      "portfolio",
      "refine",
      "claude",
      "claude-chat",
      "claude-actions",
      "claude-decisions",
      "claude-public",
      "claude-suggestions",
      "claude-chat-actions",
      "product-docs",
      // Area 11, D-7: lo spazio Product (spento finché il server non c'è).
      "product-space",
      // Area 11, F2: i commenti e le menzioni della doc di prodotto.
      "product-comments",
      // Area 11, F3: la ricerca «In Product» e l'esportazione.
      "product-search",
      "product-export",
      // Area 11, F4: la scrittura dal vivo.
      "product-live",
      // Area 11, F6: i gesti di Claude sulla doc.
      "product-claude-actions",
      "task-delete",
      // Sviluppo prodotti, fetta 1d: la pagina del traguardo.
      "milestone-page",
      "chat",
      ...CHAT_LATER_FEATURES,
      "docs",
      "drive",
      "google",
      "google-account",
      "calendar",
      "calendar-write",
      "google-sync",
      "meeting-notes",
      "mail",
      "mail-write",
      "mail-importance",
      "mail-waiting",
      "mail-proposal-edit",
      "mail-contributors",
      "mail-claude-draft",
      "automations",
      "project-switches",
      "automations-f2",
      "automations-f3",
      "automations-f4",
      "automations-w41",
      "automations-w42",
      "automations-w5",
      "releases-prs",
      "releases",
      "releases-repo-settings",
      "releases-explain",
      "releases-search",
      "support",
      "support-widgets",
      "support-search",
      "support-identity",
      "prefs-account",
      "prefs-security",
      "prefs-tokens",
      "prefs-connected-apps",
      "prefs-claude-code",
      "prefs-look",
      "prefs-mailboxes",
      "instance",
      "notification-restore",
      "servers-monitor",
      "servers-write",
      "servers-ssh",
      "servers",
      "servers-analysis",
      "servers-search",
      "servers-create-in-env",
      "environments",
      "environment-containers",
      "servers-analysis-limits",
      // Area 9, F3: le schede della voce AI, una funzione ciascuna.
      "ai-providers",
      "ai-models",
      "ai-automation",
      "ai-budget",
      "ai-usage",
      "queue-pause",
    ] as const
  ).map((name) => ({ kind: "feature", name }) as const),
];

const key = (t: IntegrationTarget) => `${t.kind}:${t.name}`;

describe("isIntegrated", () => {
  it("nel prototipo è tutto integrato", () => {
    expect(ALL.filter((t) => !isIntegrated(t))).toEqual([]);
  });

  it("nella build app l'ossatura, le Tasks (fetta 1), Planning e La mia settimana (fetta 2), Home e filtri (fetta 3), Overview, Requests e Tutti i progetti (fetta 4), le sessioni di lavoro di Claude in lettura (area 3, 3a)", () => {
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    expect(ALL.filter(isIntegrated).map(key).sort()).toEqual(
      [
        // Area 7, fetta 1: le Automations.
        "destination:automations",
        "projectSection:automations",
        "feature:automations",
        "feature:project-switches",
        // Area 7, fetta 2: email e attese.
        "feature:automations-f2",
        // Area 7, fetta 3: i passi di Claude.
        "feature:automations-f3",
        // Area 7, fetta 4: generali, sorgenti webhook, «avvia un'altra».
        "feature:automations-f4",
        // Sviluppo prodotti, fetta 4.1: «traguardo creato» e «crea task» ricco.
        "feature:automations-w41",
        // Sviluppo prodotti, fetta 4.2: trova task, decisioni, aggiorna task.
        "feature:automations-w42",
        // Sviluppo prodotti, fetta 5: «crea cartella Google».
        "feature:automations-w5",
        // Area 8, fetta 1: le PR aperte (la sezione Releases, senza rilasci né ambienti).
        "projectSection:releases",
        "feature:releases-prs",
        "feature:releases",
        "feature:releases-repo-settings",
        "feature:releases-explain",
        "feature:releases-search",
        // Area 8, fetta 3: Support (letture e scritture) e i widget; bozza e
        // ricerca senza rotta, «Clienti in attesa» spento (fonte da definire).
        "projectSection:support",
        "feature:support",
        "feature:support-widgets",
        "feature:support-search",
        // API per i siti (S6): l'identità dei clienti del widget.
        "feature:support-identity",
        // Area 9, F1, R4a: Preferenze → Account.
        "feature:prefs-account",
        // Registro, A9 r.1200: le caselle Google in Account (decisione del 23 nov 2026).
        "feature:prefs-mailboxes",
        // Area 9, F1, R4b: Preferenze → Security.
        "feature:prefs-security",
        // Area 9, F1, R4c e R4d: Tokens, Claude Code, Language & theme.
        "feature:prefs-tokens",
        "feature:prefs-connected-apps",
        "feature:prefs-claude-code",
        "feature:prefs-look",
        // Area 9, F1, R10: «Restore» e «Move to New» dell'Inbox.
        "feature:notification-restore",
        // Area 8, F4a: i Server in sola lettura; scritture, SSH, analisi e ricerca spente.
        "projectSection:servers",
        "admin:servers",
        "feature:servers-monitor",
        "feature:servers-search",
        "feature:servers-write",
        "feature:servers-create-in-env",
        "feature:environments",
        // Area 8, F4b: le analisi lette sul server e i container degli ambienti;
        // la ricerca no. I tetti dell'analisi dal registro (A8 r.964).
        "feature:servers-analysis",
        "feature:servers-analysis-limits",
        "feature:servers-ssh",
        "feature:servers",
        "feature:environment-containers",
        // Area 10, cassaforte: la sezione Credentials e la pagina Vault.
        "projectSection:credentials",
        "destination:vault",
        "destination:projects",
        "projectSection:tasks",
        "projectSettings:statuses",
        // Area 9, F1, R8: Members.
        "projectSettings:members",
        // Clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026).
        "projectSettings:clients",
        // Sviluppo prodotti, fetta 1a: i tipi di task del progetto.
        "projectSettings:task-types",
        // Sviluppo prodotti, fetta 1b: i campi personalizzati.
        "projectSettings:fields",
        // Sviluppo prodotti, fetta 5: la cartella madre del Drive e il modello delle sottocartelle.
        "projectSettings:drive",
        // API pubbliche, fetta 1: le chiavi API (progetto e Amministrazione).
        "projectSettings:api-keys",
        "admin:api-keys",
        "admin:oauth-apps",
        // Area 9, F2: il registro delle modifiche.
        "projectSettings:changelog",
        // Area 8, fetta 1: «Repositories» ridotta al blocco «Releases».
        "projectSettings:repositories",
        // Area 9, F5: Integration.
        "projectSettings:integration",
        "projectSettings:plugins",
        // Area 9, F6: Archive, con Amministrazione → Repositories.
        "projectSettings:archive",
        // Registro, area 9 r.1121: Automations, con le frasi «spento» (`project-switches`).
        "projectSettings:automations",
        // Ritiro del web vecchio (inventario 1.3): General e AI sulla PATCH del progetto.
        "projectSettings:general",
        "projectSettings:ai",
        "projectSettings:usage",
        "admin:departments",
        // Area 9, F1, R9: «Chi può farlo?».
        "admin:who-can",
        // Area 9, F1, R7: People e Roles.
        "admin:people",
        "admin:roles",
        // Area 9, F2: il registro delle modifiche.
        "admin:changelog",
        // Area 9, F3: i webhook in uscita.
        "admin:webhooks",
        // Area 9, F3: la voce AI, scheda per scheda (le schede in \`feature\`).
        "admin:ai",
        "admin:google",
        "admin:git-accounts",
        "admin:plugins",
        "admin:storage",
        "admin:status",
        "admin:repositories",
        "feature:ai-automation",
        "feature:ai-providers",
        "feature:ai-models",
        "feature:ai-budget",
        "feature:ai-usage",
        "feature:queue-pause",
        // Registro: i blocchi dell'istanza fuori dalla pausa (caricamenti compresi).
        "feature:instance",
        "taskView:list",
        "taskView:board",
        "feature:notifications",
        "feature:search",
        "feature:task-detail",
        // Lotto 8, §1: i contesti di Claude che si accumulano.
        "feature:claude-contexts",
        "feature:new-task",
        "destination:planning",
        "projectSection:planning",
        "taskView:timeline",
        "feature:planning-week",
        "feature:my-week",
        "destination:home",
        "destination:filters",
        "feature:saved-filters",
        "feature:department-home",
        // Area 9, F8: i permessi di progetto dei reparti, e la riconferma quando si danno accessi (F8-3).
        "feature:department-permissions",
        "feature:department-reauth",
        "projectSection:overview",
        "projectSection:requests",
        "feature:calendar-write",
        // Area 6, F5b: Google Drive nel Drive dei progetti.
        "feature:google",
        // Area 6, F5a: le riunioni registrate.
        "feature:meeting-notes",
        "feature:portfolio",
        // Area 3, fetta 3a: la chat libera, le azioni e «Da decidere» restano fuori.
        "destination:claude",
        "feature:claude",
        // Fetta 3b: azioni e «Da decidere».
        "feature:claude-actions",
        "feature:claude-decisions",
        // Fetta 3c: il refinement.
        "feature:refine",
        // Chat con Claude, fetta 2: le conversazioni private; pubbliche,
        // suggerimenti, azioni in chat e riquadro restano fuori.
        "feature:claude-chat",
        "feature:claude-panel",
        // Fetta 3e: Claude assegnabile.
        "feature:claude-assign",
        "feature:commit-author-link",
        "feature:claude-chat-actions",
        // Fetta 5 della chat: le pubbliche e la continuazione.
        "feature:claude-public",
        // Area 10, F7: «Claude can help you…».
        "feature:claude-suggestions",
        // Area 11, F1: lo spazio Product.
        "feature:product-space",
        // Area 11, F2: i commenti e le menzioni.
        "feature:product-comments",
        // Area 11, F3: la ricerca «In Product» e l'esportazione.
        "feature:product-search",
        "feature:product-export",
        // Area 11, F4: la scrittura dal vivo.
        "feature:product-live",
        // Area 11, F5: Claude sulla doc (segni, domande, attese).
        "feature:product-docs",
        // Area 11, F6: i gesti di Claude sulla doc (prima versione, «Stop»,
        // bozze di schermata, dalla doc al backlog, le voci nel riquadro).
        "feature:product-claude-actions",
        // Fetta 3.0 della chat: «Elimina task».
        "feature:task-delete",
        // Sviluppo prodotti, fetta 1d: la pagina del traguardo.
        "feature:milestone-page",
        // Area 4, fetta 1: la Chat fra persone (le fette dopo restano spente).
        "destination:chat",
        "projectSection:chat",
        // Area 5, fetta 1: i Docs.
        "projectSection:docs",
        "feature:docs",
        // Area 5, fetta 2: il Drive dei caricati (Google e contenuto restano fuori).
        "destination:drive",
        "projectSection:drive",
        "feature:drive",
        "feature:chat",
        // Area 4, fetta 2: DM, privati, generali, ricerca, domande, «anche nel canale», da un messaggio.
        "feature:chat-dm",
        "feature:chat-private",
        "feature:chat-general",
        "feature:chat-search",
        "feature:chat-questions",
        "feature:chat-also-in-channel",
        "feature:chat-from-message",
        // Area 4, fetta 3: @Claude nei canali.
        "feature:chat-claude",
        // Area 4, fetta 4: gli eventi dei progetti e gli allegati.
        "feature:chat-events",
        "feature:chat-attachments",
        // Area 6, fetta 1: il cassetto Google (account e caselle), separato dal Drive Google (`google`, F5).
        "feature:google-account",
        // Area 6, fetta 1: il Calendario in lettura (scrivere e le note di riunione restano spenti), «Aggiorna ora» (F1.2).
        "destination:calendar",
        "feature:calendar",
        "feature:google-sync",
        // Area 6, fetta 1: la Posta in lettura (scrivere, importanza e campi delle proposte restano spenti).
        "destination:mail",
        "feature:mail",
        // Area 6, fetta 2: importanza, «Importanti» e «Posta importante».
        "feature:mail-importance",
        "feature:mail-waiting",
        "feature:mail-proposal-edit",
        "feature:mail-contributors",
        "feature:mail-write",
        "feature:mail-claude-draft",
      ].sort(),
    );
  });

  it("Sviluppo prodotti, fetta 1d: la pagina di un traguardo ha la sua funzione, accesa nella build app (review della #218, K1)", () => {
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    const of = integrationTargetOf("/p/MKX/milestones/ms-mkx-1");
    expect(of).toEqual({ target: { kind: "feature", name: "milestone-page" }, titleKey: "overview.milestones.page.kicker" });
    expect(isIntegrated(of!.target)).toBe(true);
  });

  it("/home?view=week è La mia settimana, /home la Home", () => {
    expect(integrationTargetOf("/home", { view: "week" })?.target).toEqual({
      kind: "feature",
      name: "my-week",
    });
    expect(integrationTargetOf("/home")?.target).toEqual({ kind: "destination", name: "home" });
  });

  it("/more («Altro» del compatto) non ha cancello: sono solo collegamenti", () => {
    expect(integrationTargetOf("/more")).toBeNull();
  });

  it("dalla fetta 3 si atterra sulla Home anche nella build app", () => {
    expect(landingSearch()).toEqual({});
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    expect(landingSearch()).toEqual({});
  });

  it("le Automations della build app hanno il perimetro della fetta 4.1 dello sviluppo prodotti (`automations-w41` accesa, sopra la F4)", () => {
    expect(automationAvailability()).toBeUndefined();
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    expect(isIntegrated({ kind: "feature", name: "automations-f2" })).toBe(true);
    expect(isIntegrated({ kind: "feature", name: "automations-f3" })).toBe(true);
    expect(isIntegrated({ kind: "feature", name: "automations-f4" })).toBe(true);
    expect(isIntegrated({ kind: "feature", name: "automations-w41" })).toBe(true);
    expect(isIntegrated({ kind: "feature", name: "automations-w42" })).toBe(true);
    expect(isIntegrated({ kind: "feature", name: "automations-w5" })).toBe(true);
    // Sviluppo prodotti, fetta 5: sopra la 4.2, «crea cartella Google».
    expect(automationAvailability()).toBe(AUTOMATION_W5_AVAILABILITY);
    expect(AUTOMATION_W5_AVAILABILITY.steps).toEqual([...AUTOMATION_W42_AVAILABILITY.steps, "createDriveFolder"]);
  });

  it("review D11: i dettagli del «crea task» ricco nel prototipo e nella build app con `automations-w41`", () => {
    expect(richTaskAvailable()).toBe(true);
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    expect(isIntegrated({ kind: "feature", name: "automations-w41" })).toBe(true);
    expect(richTaskAvailable()).toBe(true);
    // Spenta (una build app senza la funzione): la sezione non c'è.
    expect(richTaskAvailable((f) => f !== "automations-w41")).toBe(false);
  });

  it("le generali e le sorgenti: nel prototipo e nella build app (`automations-f4` accesa)", () => {
    expect(generalsAvailable()).toBe(true);
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    expect(generalsAvailable()).toBe(true);
  });
});
