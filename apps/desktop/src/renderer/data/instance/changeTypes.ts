import { registerChangeTypes } from "../changelog/registry";
import type { ChangeType } from "../changelog/types";

// I tipi di voce del registro dell'area 9b, TUTTI qui (Task 1): ogni task
// dopo scrive solo tipi già registrati. Il `readPermission` è il permesso che
// gestisce l'oggetto, sempre un `.manage`: Claude non ne ha nessuno, quindi
// non legge nessuna di queste voci (test in `instance.test.ts`). La frase sta
// in `changelog.kinds.<kind>`, il gruppo del filtro «Type» in
// `changelog.groups.<group>` (il test di `Audit.test.tsx` controlla le due
// lingue).
//
// - `ai`: provider (`ai_providers.manage`), modelli, automazione, budget e
//   lingua dei contenuti (`settings.manage`);
// - `integrations`: account git, plugin, app Google, archiviazione e webhook
//   (l'URL del webhook entra nel prima/dopo: non è un segreto);
// - `servers`: i server d'istanza (`monitor.manage`). Scelta del controller:
//   le voci SSH le legge chi gestisce il monitor, che vede tutti i server;
//   chi ha solo `servers.ssh.manage` non le legge senza `changelog.view`;
// - `queue`: di PROGETTO, la coda e il Retry (`settings.manage`).

const instance =
  (group: string, readPermission: string) =>
  (kind: string): ChangeType => ({
    kind,
    templateKey: `changelog.kinds.${kind}`,
    readPermission,
    scope: "instance",
    group,
  });
const project =
  (group: string, readPermission: string) =>
  (kind: string): ChangeType => ({
    kind,
    templateKey: `changelog.kinds.${kind}`,
    readPermission,
    scope: "project",
    group,
  });

const providers = instance("ai", "ai_providers.manage");
const aiSettings = instance("ai", "settings.manage");
const git = instance("integrations", "git_accounts.manage");
const plugins = instance("integrations", "plugins.manage");
const google = instance("integrations", "integrations.manage");
const settings = instance("integrations", "settings.manage");
const servers = instance("servers", "monitor.manage");
// F4: come il server, la coda la legge chi gestisce il progetto.
const queue = project("queue", "project.settings.manage");

export const INSTANCE_CHANGE_TYPES: readonly ChangeType[] = [
  providers("provider.created"),
  providers("provider.updated"),
  providers("provider.reordered"),
  providers("provider.credential_replaced"),
  providers("provider.deleted"),
  aiSettings("model.changed"),
  aiSettings("automation.changed"),
  aiSettings("budget.changed"),
  aiSettings("content_language.changed"),
  aiSettings("server_analysis.changed"),
  git("git_account.created"),
  git("git_account.updated"),
  git("git_account.token_replaced"),
  git("git_account.deleted"),
  git("git_account.default_reviewer_changed"),
  plugins("plugin.registered"),
  plugins("plugin.ref_updated"),
  plugins("plugin.smoke_rerun"),
  plugins("plugin.removed"),
  google("google_app.created"),
  google("google_app.updated"),
  google("google_app.secret_replaced"),
  google("google_app.deleted"),
  google("google_service_account.configured"),
  google("google_service_account.removed"),
  settings("storage.changed"),
  settings("storage.secret_replaced"),
  // Integrazione area 9, F3 (H-3): una voce per azione su UN webhook, con
  // `integrations.manage` (H-1), come il catalogo del server.
  google("webhook.created"),
  google("webhook.updated"),
  google("webhook.secret_replaced"),
  google("webhook.deleted"),
  servers("server.created"),
  servers("server.updated"),
  servers("server.deleted"),
  servers("server.agent_key_regenerated"),
  servers("server.thresholds_changed"),
  servers("server.check_changed"),
  servers("server.ssh_access_changed"),
  queue("queue.paused"),
  queue("queue.resumed"),
  queue("job.retried"),
];

/**
 * I parametri che le scritture dei Task 3–7 DEVONO mettere in `params`
 * per questi tipi: le frasi degli shape li leggono (`ChangeEntry` passa
 * `params` al template). Sono valori stabili, mai parole tradotte: la
 * traduzione la fa il template (`changelog.params.*`).
 * - `provider.created`: `kind`, il tipo dell'account → «(subscription)» /
 *   «(abbonamento)», «(API key)» / «(chiave API)».
 * - `git_account.created`: `provider`, il nome della piattaforma come si
 *   scrive («GitHub», «Bitbucket») → «(GitHub)».
 * - `plugin.registered`: `ref`, il ref registrato → «at v4.0.3».
 * - `server.created`: `scope`, `"orphan"` per un server nato senza progetto
 *   (da Amministrazione) → «(not in any project)» / «(in nessun progetto)»,
 *   `"project"` per uno nato dagli ambienti di un progetto → niente.
 * - `server.check_changed`: `check`, il nome del controllo → «“HTTP /health”».
 * Gli altri tipi del 9b non hanno parametri: dicono il resto nel prima/dopo.
 *
 * Il prima/dopo (Ruling T3): una voce salva VALORI STABILI, mai parole di
 * una lingua. «On», «Default (Sonnet)», «No budget», «English» non si
 * scrivono: si scrivono `on`/`off`, `default:sonnet`, l'importo come numero
 * (o `null`), il locale, e la pagina li traduce a lettura. Le forme e i loro
 * `encode*` stanno in `changelog/settingValues.ts`, insieme al decoder che
 * `changelog/reads.ts` usa per `diff.kind === "setting"`; un tipo nuovo con
 * valori di Stubwise si aggiunge lì (`SETTING_KINDS`) e in `ChangeEntry`.
 * Un nome dato da una persona (un account, un server, un URL) si salva
 * com'è. Lo stesso vale per `object.label`: l'operazione di `model.changed`
 * si salva come id (`fix_plan`) e si traduce con `usage.operations.<op>`.
 */
export interface InstanceChangeParams {
  "provider.created": { kind: "subscription" | "api_key" };
  "git_account.created": { provider: "GitHub" | "Bitbucket" };
  "plugin.registered": { ref: string };
  "server.created": { scope: "orphan" | "project" };
  "server.check_changed": { check: string };
}

registerChangeTypes(INSTANCE_CHANGE_TYPES);
