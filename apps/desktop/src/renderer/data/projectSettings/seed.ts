import { seedInstanceState } from "../instance/seed";
import type { CustomFieldGroupRecord, CustomFieldRecord, CustomFieldValueRecord, EnvFile, ProjectClientRecord, ProjectTaskTypeRecord } from "../model";
import { PROJECT_PLUGINS } from "../seed/commands";
import { daysFromToday } from "../seed/dates";
import { PROJECTS } from "../seed/projects";
import { hashOf } from "../seed/servers/metrics";
import type { ProjectSettings, ProjectSwitch } from "./state";

// Il seme delle impostazioni di progetto (area 9c, Task 1). Lo legge
// `freshState` di `store.ts`, quindi qui non si importa né lo store né il
// caveau dei segreti: lo store lo raggiungerebbe, e con lui le letture del
// registro (`architecture.secrets.test.ts`, ruling del controller
// (pre-flight), P6). La chiave d'ingestione e le variabili d'ambiente del
// seme non hanno un valore nel caveau (`secretId: null`): nessuno le ha mai
// viste in questa sessione, come i segreti del seme 9b.
//
// - Interruttori: i progetti `software` hanno Docs notturni e report del
//   giorno; tutti la discovery del backlog, il pulse ogni 7 giorni e il
//   brief. MKX ha il brief spento, CBV il pulse spento.
// - AUD lavora solo con «Backup Max» (vicino alla soglia della settimana:
//   l'effetto si vede); gli altri sono su «Automatic».
// - Plugin, per sottrazione (ruling del controller (pre-flight), P3): il
//   riferimento è il registro dell'istanza (superpowers, 9 skill). I progetti
//   che fino al 9b non avevano superpowers (i non software e ZNC) nascono con
//   tutte le sue skill e i suoi gruppi di hook spenti; AUD con
//   `test-driven-development` spenta. Così «/» non cambia per nessuno. Il
//   plugin base `stubwise` non sta fra le scelte: vale per tutti.

/** Le ultime 4 cifre esadecimali, sempre le stesse per la stessa chiave. */
const last4Of = (seed: string): string =>
  (hashOf(seed) >>> 0).toString(16).padStart(8, "0").slice(-4);

const at = (days: number, hm: string): string => `${daysFromToday(days)}T${hm}:00Z`;

function switchesOf(code: string, software: boolean): Record<ProjectSwitch, boolean> {
  return {
    docsNightly: software,
    dailyReport: software,
    backlogDiscovery: true,
    pulse: code !== "CBV",
    weeklyBrief: code !== "MKX",
  };
}

type SeedPlugin = ReturnType<typeof seedInstanceState>["plugins"][number];

/**
 * Le scelte dei plugin del seme, dal registro (P3). `superpowers` si legge
 * UNA volta per seme (`seedProjectSettings`): rifare lo stato d'istanza per
 * ogni progetto rigenerava anche i consumi di 90 giorni, ~170 ms a ogni
 * `resetApi`, cioè a ogni test.
 */
function pluginChoicesOf(projectId: string, superpowers: SeedPlugin): ProjectSettings["plugins"] {
  const chosen = (PROJECT_PLUGINS[projectId] ?? []).find((e) => e.pluginId === superpowers.id);
  // F5, opt-in: un progetto che il seme non nomina non ha superpowers acceso.
  if (!chosen) return { version: 1, enabled: [], disabled: [] };
  return {
    version: 1,
    enabled: [superpowers.slug],
    disabled:
      chosen.disabledSkills.length > 0
        ? [{ plugin: superpowers.slug, skills: [...chosen.disabledSkills], hookGroups: [] }]
        : [],
  };
}

/**
 * Le impostazioni di un progetto nato dall'app (`createProject`), che il seme
 * non conosce: gli interruttori di un progetto del seme dello stesso
 * modello, «Automatic», nessun plugin acceso (opt-in, F5). Le scrive
 * chi le legge per primo (`reads.ts`, `settingsOf`).
 */
export function defaultProjectSettings(p: { id: string; template: string }): ProjectSettings {
  return {
    projectId: p.id,
    aiProviderId: null,
    aiProviderExclusive: false,
    switches: switchesOf("", p.template === "software"),
    pulseEveryDays: 7,
    ingestion: {
      secretId: null,
      last4: last4Of(`ingestion|${p.id}`),
      createdAt: at(0, "00:00"),
      createdById: null,
    },
    plugins: { version: 1, enabled: [], disabled: [] },
  };
}

/** Le impostazioni di ogni progetto del seme, nuove a ogni chiamata. */
export function seedProjectSettings(): Map<string, ProjectSettings> {
  const superpowers = seedInstanceState().plugins.find((p) => p.name === "superpowers")!;
  return new Map(
    PROJECTS.map((p): [string, ProjectSettings] => {
      const aud = p.code === "AUD";
      return [
        p.id,
        {
          projectId: p.id,
          aiProviderId: aud ? "prv-backup-max" : null,
          aiProviderExclusive: aud,
          switches: switchesOf(p.code, p.template === "software"),
          pulseEveryDays: 7,
          ingestion: {
            secretId: null,
            last4: last4Of(`ingestion|${p.id}`),
            createdAt: at(-90, "10:00"),
            createdById: null,
          },
          plugins: pluginChoicesOf(p.id, superpowers),
        },
      ];
    }),
  );
}

const variable = (key: string, days: number): EnvFile["vars"][number] => ({
  key,
  secretId: null,
  setAt: at(-days, "15:00"),
});

/**
 * I file d'ambiente del seme: `stubwise` (STW) in `test` (3 variabili) e in
 * `production` (2); `shop-frontend` (RNC) in `production`. ACQ non ne ha.
 * Solo quello di `test` arriva a Claude.
 */
export function seedEnvFiles(): EnvFile[] {
  return [
    {
      id: "envf-stw-test",
      repositoryId: "repo-stw",
      environmentId: "env-stw-test",
      path: ".env",
      vars: [
        variable("DATABASE_URL", 30),
        variable("REDIS_URL", 30),
        variable("STUBWISE_TEST_TOKEN", 12),
      ],
    },
    {
      id: "envf-stw-prod",
      repositoryId: "repo-stw",
      environmentId: "env-stw-prod",
      path: ".env",
      vars: [variable("DATABASE_URL", 60), variable("SENTRY_DSN", 45)],
    },
    {
      id: "envf-rnc-prod",
      repositoryId: "repo-shop",
      environmentId: "env-rnc-prod",
      path: ".env",
      vars: [variable("PAYMENTS_SECRET_KEY", 70), variable("MAILER_API_KEY", 70)],
    },
  ];
}

/**
 * I clienti di progetto del seme (fetta 2 di clienti e cartelle del Drive,
 * 4 dic 2026): in AUD «Acme Srl» (un dominio e un'email) e «Borsa Spa»,
 * archiviato. Le loro cartelle stanno nel seme del Drive di AUD.
 */
export const PROJECT_CLIENTS: ProjectClientRecord[] = [
  {
    id: "pcl-aud-acme",
    projectId: "prj-aud",
    name: "Acme Srl",
    responsibleUserId: "p-giulia",
    rootFolderId: "dfo-aud-cl-acme",
    roles: ["client"],
    archivedAt: null,
    createdAt: "2026-11-16T10:00:00Z",
    createdById: "p-laura",
    contacts: [
      { id: "pcc-acme-1", kind: "domain", value: "acme.example" },
      { id: "pcc-acme-2", kind: "email", value: "mario.rossi@acme.example" },
    ],
  },
  {
    id: "pcl-aud-borsa",
    projectId: "prj-aud",
    name: "Borsa Spa",
    responsibleUserId: null,
    rootFolderId: "dfo-aud-cl-borsa",
    roles: ["client"],
    archivedAt: "2026-11-25T09:00:00Z",
    createdAt: "2026-11-17T11:00:00Z",
    createdById: "p-laura",
    contacts: [{ id: "pcc-borsa-1", kind: "domain", value: "borsa.example" }],
  },
  // Sviluppo prodotti, fetta 3: i fornitori di MKX (uno anche partner), sotto «Fornitori».
  {
    id: "pcl-mkx-vetreria",
    projectId: "prj-mkx",
    name: "Vetreria Nord",
    responsibleUserId: "p-giulia",
    rootFolderId: "dfo-mkx-co-vetreria",
    roles: ["supplier"],
    archivedAt: null,
    createdAt: "2026-12-09T09:00:00Z",
    createdById: "p-giulia",
    contacts: [{ id: "pcc-vetreria-1", kind: "domain", value: "vetrerianord.example" }],
  },
  {
    id: "pcl-mkx-lumen",
    projectId: "prj-mkx",
    name: "Studio Lumen",
    responsibleUserId: null,
    rootFolderId: "dfo-mkx-co-lumen",
    roles: ["supplier", "partner"],
    archivedAt: null,
    createdAt: "2026-12-10T10:00:00Z",
    createdById: "p-giulia",
    contacts: [],
  },
];

/**
 * I tipi di task del seme (Sviluppo prodotti, fetta 1a, 14 dic 2026): in MKX tre fasi di una
 * campagna e «Print», archiviato (lo porta ancora «Old autumn creatives»).
 * Le task che li portano sono nel seme delle task (`taskType`).
 */
export const PROJECT_TASK_TYPES: ProjectTaskTypeRecord[] = [
  { id: "ptt-mkx-brief", projectId: "prj-mkx", name: "Brief", position: 1, archivedAt: null, createdAt: "2026-10-01T09:00:00Z", createdById: "p-giulia" },
  { id: "ptt-mkx-creative", projectId: "prj-mkx", name: "Creative", position: 2, archivedAt: null, createdAt: "2026-10-01T09:01:00Z", createdById: "p-giulia" },
  { id: "ptt-mkx-media", projectId: "prj-mkx", name: "Media plan", position: 3, archivedAt: null, createdAt: "2026-10-01T09:02:00Z", createdById: "p-giulia" },
  { id: "ptt-mkx-print", projectId: "prj-mkx", name: "Print", position: 4, archivedAt: "2026-11-20T09:00:00Z", createdAt: "2026-10-01T09:03:00Z", createdById: "p-giulia" },
  // Sviluppo prodotti, fetta 4b (review C4): un tipo «analisi» in ACQ. Assegnare Claude a una
  // task di questo tipo fa scrivere le bozze dei campi, con fonti e stime, e la porta in revisione.
  {
    id: "ptt-acq-analysis",
    projectId: "prj-acq",
    name: "Market analysis",
    position: 1,
    archivedAt: null,
    createdAt: "2026-12-18T09:00:00Z",
    createdById: "p-laura",
    claudeWork: "analysis",
    claudeInstructions: "Find at least three competitors sold online, with prices. Monthly searches are an estimate.",
    reviewer: { role: "project_lead" },
  },
];

/**
 * I campi personalizzati del seme (Sviluppo prodotti, fetta 1b, 14 dic 2026): in MKX un gruppo
 * «Brief» sul tipo Brief e uno «Campaign» sui traguardi; un campo archiviato
 * e un'opzione archiviata, per vedere com'è.
 */
export const CUSTOM_FIELD_GROUPS: CustomFieldGroupRecord[] = [
  // Fetta 4b (C4): il gruppo del tipo «analisi» di ACQ.
  { id: "cfg-acq-analysis", projectId: "prj-acq", name: "Market", appliesTo: "task_type", taskTypeId: "ptt-acq-analysis", position: 1, archivedAt: null, createdAt: "2026-12-18T09:01:00Z", createdById: "p-laura" },
  { id: "cfg-mkx-campaign", projectId: "prj-mkx", name: "Campaign", appliesTo: "milestone", taskTypeId: null, position: 1, archivedAt: null, createdAt: "2026-10-02T09:00:00Z", createdById: "p-giulia" },
  { id: "cfg-mkx-brief", projectId: "prj-mkx", name: "Brief", appliesTo: "task_type", taskTypeId: "ptt-mkx-brief", position: 1, archivedAt: null, createdAt: "2026-10-02T09:01:00Z", createdById: "p-giulia" },
];

export const CUSTOM_FIELDS: CustomFieldRecord[] = [
  { id: "cf-mkx-owner", projectId: "prj-mkx", groupId: "cfg-mkx-campaign", key: "owner", label: "Owner", type: "text", required: true, config: {}, position: 1, archivedAt: null, createdAt: "2026-10-02T09:02:00Z", createdById: "p-giulia" },
  { id: "cf-mkx-launch", projectId: "prj-mkx", groupId: "cfg-mkx-campaign", key: "launch_date", label: "Launch date", type: "date", required: false, config: {}, position: 2, archivedAt: null, createdAt: "2026-10-02T09:03:00Z", createdById: "p-giulia" },
  { id: "cf-mkx-audience", projectId: "prj-mkx", groupId: "cfg-mkx-brief", key: "audience", label: "Target audience", type: "long_text", required: false, config: {}, position: 1, archivedAt: null, createdAt: "2026-10-02T09:04:00Z", createdById: "p-giulia" },
  { id: "cf-mkx-budget", projectId: "prj-mkx", groupId: "cfg-mkx-brief", key: "budget", label: "Budget", type: "currency", required: false, config: { currency: "EUR" }, position: 2, archivedAt: null, createdAt: "2026-10-02T09:05:00Z", createdById: "p-giulia" },
  {
    id: "cf-mkx-channel",
    projectId: "prj-mkx",
    groupId: "cfg-mkx-brief",
    key: "channel",
    label: "Main channel",
    type: "choice",
    required: false,
    config: {
      options: [
        { id: "cfo-mkx-social", label: "Social", archived: false },
        { id: "cfo-mkx-print", label: "Print", archived: false },
        { id: "cfo-mkx-tv", label: "TV", archived: true },
      ],
    },
    position: 3,
    archivedAt: null,
    createdAt: "2026-10-02T09:06:00Z",
    createdById: "p-giulia",
  },
  { id: "cf-mkx-notes", projectId: "prj-mkx", groupId: "cfg-mkx-brief", key: "notes", label: "Notes", type: "long_text", required: false, config: {}, position: 4, archivedAt: "2026-11-20T09:00:00Z", createdAt: "2026-10-02T09:07:00Z", createdById: "p-giulia" },
  // Sviluppo prodotti, fetta 3: il fornitore della campagna (un'azienda, solo fornitori) sul traguardo.
  { id: "cf-mkx-supplier", projectId: "prj-mkx", groupId: "cfg-mkx-campaign", key: "print_supplier", label: "Print supplier", type: "company", required: false, config: { role: "supplier" }, position: 4, archivedAt: null, createdAt: "2026-12-15T10:00:00Z", createdById: "p-giulia" },
  // Sviluppo prodotti, fetta 1e: una persona sul traguardo e una tabella sul Brief (colonne tipizzate).
  { id: "cf-mkx-approver", projectId: "prj-mkx", groupId: "cfg-mkx-campaign", key: "approver", label: "Approver", type: "person", required: false, config: {}, position: 3, archivedAt: null, createdAt: "2026-12-15T09:00:00Z", createdById: "p-giulia" },
  {
    id: "cf-mkx-competitors",
    projectId: "prj-mkx",
    groupId: "cfg-mkx-brief",
    key: "competitors",
    label: "Competitors",
    type: "table",
    required: false,
    config: {
      columns: [
        { id: "cfc-mkx-name", key: "name", label: "Name", type: "text", config: {}, archived: false },
        { id: "cfc-mkx-price", key: "price", label: "Price", type: "currency", config: { currency: "EUR" }, archived: false },
        { id: "cfc-mkx-link", key: "link", label: "Link", type: "link", config: {}, archived: false },
        { id: "cfc-mkx-rating", key: "rating", label: "Rating", type: "number", config: { decimals: 1 }, archived: false },
      ],
    },
    position: 5,
    archivedAt: null,
    createdAt: "2026-12-15T09:01:00Z",
    createdById: "p-giulia",
  },
];

/**
 * I valori del seme (Sviluppo prodotti, fetta 1c, 14 dic 2026): MKX-1 («Spring campaign brief»,
 * tipo Brief) ha budget e canale confermati, e una BOZZA di Claude sul
 * pubblico con le sue fonti, da confermare o scartare. Sviluppo prodotti, fetta 1d: il traguardo
 * «Spring campaign» (`ms-mkx-1`) ha i suoi.
 */
export const CUSTOM_FIELD_VALUES: CustomFieldValueRecord[] = [
  { taskId: "t-mkx-1", fieldId: "cf-mkx-budget", value: 12000, updatedAt: "2026-10-05T10:00:00Z", updatedById: "p-giulia", draft: null },
  { taskId: "t-mkx-1", fieldId: "cf-mkx-channel", value: "cfo-mkx-social", updatedAt: "2026-10-05T10:01:00Z", updatedById: "p-giulia", draft: null },
  {
    taskId: "t-mkx-1",
    fieldId: "cf-mkx-audience",
    value: null,
    updatedAt: null,
    updatedById: null,
    draft: {
      value: "Families renovating a kitchen, 35–55, in northern Italy.",
      meta: { sources: [{ url: "https://example.com/kitchen-market-report", title: "Kitchen market report" }], estimate: true, note: "From two market reports; the age range is an estimate.", provider: "web" },
      byId: "p-claude",
      at: "2026-10-04T09:00:00Z",
    },
  },
  // Sviluppo prodotti, fetta 1e: due concorrenti confermati, e una bozza di Claude che ne aggiunge un terzo.
  {
    taskId: "t-mkx-1",
    fieldId: "cf-mkx-competitors",
    value: [
      { id: "cfr-mkx-1", cells: { name: "Cucine Nord", price: 8900, link: "https://example.com/cucine-nord", rating: 4.2 } },
      { id: "cfr-mkx-2", cells: { name: "Casa Legno", price: 7600, rating: 3.8 } },
    ],
    updatedAt: "2026-10-06T10:00:00Z",
    updatedById: "p-giulia",
    draft: {
      value: [
        { id: "cfr-mkx-1", cells: { name: "Cucine Nord", price: 8900, link: "https://example.com/cucine-nord", rating: 4.2 } },
        { id: "cfr-mkx-2", cells: { name: "Casa Legno", price: 7600, rating: 3.8 } },
        { id: "cfr-mkx-3", cells: { name: "Linea Sud", price: 9400, link: "https://example.com/linea-sud", rating: 4.5 } },
      ],
      meta: { sources: [{ url: "https://example.com/linea-sud", title: "Linea Sud catalogue" }], estimate: false, note: "A third competitor from the 2026 catalogue.", provider: "web" },
      byId: "p-claude",
      at: "2026-10-07T09:00:00Z",
    },
  },
  // Sviluppo prodotti, fetta 1d: il traguardo «Spring campaign» ha l'owner confermato e una bozza di Claude sulla data di lancio.
  { milestoneId: "ms-mkx-1", fieldId: "cf-mkx-owner", value: "Giulia", updatedAt: "2026-10-05T11:00:00Z", updatedById: "p-giulia", draft: null },
  // Sviluppo prodotti, fetta 1e: chi approva il traguardo, una persona del progetto.
  { milestoneId: "ms-mkx-1", fieldId: "cf-mkx-approver", value: "p-elena", updatedAt: "2026-10-05T11:05:00Z", updatedById: "p-giulia", draft: null },
  {
    milestoneId: "ms-mkx-1",
    fieldId: "cf-mkx-launch",
    value: null,
    updatedAt: null,
    updatedById: null,
    draft: {
      value: "2027-03-15",
      meta: { sources: [{ url: "https://example.com/trade-fair-calendar", title: "Trade fair calendar" }], estimate: true, note: "Two weeks before the spring trade fair.", provider: "web" },
      byId: "p-claude",
      at: "2026-10-04T09:30:00Z",
    },
  },
];

/** Fetta 4b (C4): i campi del gruppo «Market» del tipo «analisi» di ACQ (in coda ai campi del seme). */
const ANALYSIS_SEED_FIELDS: CustomFieldRecord[] = [
  { id: "cf-acq-price", projectId: "prj-acq", groupId: "cfg-acq-analysis", key: "avg_price", label: "Average price", type: "currency", required: false, config: { currency: "EUR" }, position: 1, archivedAt: null, createdAt: "2026-12-18T09:02:00Z", createdById: "p-laura" },
  { id: "cf-acq-searches", projectId: "prj-acq", groupId: "cfg-acq-analysis", key: "monthly_searches", label: "Monthly searches", type: "number", required: false, config: { decimals: 0 }, position: 2, archivedAt: null, createdAt: "2026-12-18T09:03:00Z", createdById: "p-laura" },
  {
    id: "cf-acq-competitors",
    projectId: "prj-acq",
    groupId: "cfg-acq-analysis",
    key: "competitors",
    label: "Competitors",
    type: "table",
    required: false,
    config: {
      columns: [
        { id: "cfc-acq-name", key: "name", label: "Name", type: "text", config: {}, archived: false },
        { id: "cfc-acq-price", key: "price", label: "Price", type: "currency", config: { currency: "EUR" }, archived: false },
      ],
    },
    position: 3,
    archivedAt: null,
    createdAt: "2026-12-18T09:04:00Z",
    createdById: "p-laura",
  },
];
CUSTOM_FIELDS.push(...ANALYSIS_SEED_FIELDS);
