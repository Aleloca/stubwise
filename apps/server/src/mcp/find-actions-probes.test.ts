import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { catalogEntries, createRouteCollector, type CatalogEntry } from "./catalog.js";

/**
 * La controprova del lotto 7 con l'inventario dell'app
 * (`docs/plans/2026-11-26-mcp-parita-inventario.md`): frasi come le scrive chi
 * chiede, in italiano e in inglese, contro il catalogo VERO e la ricerca VERA
 * di `find_actions` (`rankActions` del pacchetto, importato per percorso come
 * in `lotto-fixtures.test.ts`). La voce attesa deve stare fra quelle che il
 * tool mostra. Una frase che non la trova si corregge nel sommario della
 * rotta, non qui.
 */
const ACTIONS = join(import.meta.dirname, "../../../../packages/mcp/src/tools/actions.ts");

interface Ranker {
  rankActions(catalog: readonly CatalogEntry[], query: string[]): { action: string }[];
  words(text: string): string[];
}

const PROBES: readonly [phrase: string, action: string][] = [
  ["eventi del calendario", "calendar.range"],
  ["crea una cartella nel drive", "drive.createFolder"],
  ["aggiungi un cliente al progetto", "clients.create"],
  // Sviluppo prodotti, fetta 3: le aziende con i ruoli.
  ["aggiungi un fornitore al progetto", "clients.create"],
  ["cambia i ruoli di un'azienda del progetto", "clients.update"],
  ["aggiungi un tipo di task al progetto", "taskTypes.create"],
  ["i tipi di task di un progetto", "taskTypes.list"],
  // Sviluppo prodotti, fetta 4b (review B5).
  ["fai fare a Claude l'analisi dal web sulle task di un tipo", "taskTypes.update"],
  ["chi rivede il lavoro di Claude su un tipo di task", "taskTypes.update"],
  ["i campi personalizzati di un progetto", "fields.list"],
  ["aggiungi un gruppo di campi personalizzati", "fieldGroups.create"],
  ["scrivi i valori dei campi personalizzati di una task", "tasks.fields.set"],
  ["conferma le bozze dei campi personalizzati di una task", "tasks.fields.confirm"],
  ["scrivi i valori dei campi personalizzati di un traguardo", "milestones.fields.set"],
  ["la storia di un traguardo", "milestones.activity"],
  // Sviluppo prodotti, fetta 7: la lettura in blocco e le GET di resa.
  ["leggi tutto il progetto in blocco", "projects.bulk"],
  ["read the whole project in bulk", "projects.bulk"],
  ["una richiesta di decisione per id", "decisions.get"],
  ["elenca le chiavi API", "apiKeys.list"],
  ["revoca una chiave API", "apiKeys.revoke"],
  ["webhook di una chiave API", "apiKeys.webhooks"],
  ["calendar events", "calendar.range"],
  ["prossimi appuntamenti", "calendar.range"],
  ["sincronizza la posta", "google.syncNow"],
  ["sincronizza il calendario", "google.syncNow"],
  ["sync mailbox", "google.syncNow"],
  ["cerca nella posta", "mail.threads"],
  ["search mail", "mail.threads"],
  ["progetti fissati", "me.follows"],
  ["fissa un progetto", "me.setFollows"],
  // «pin project» no: ogni voce `projects.*` vale già 3 su «project» (limite noto).
  ["segui un progetto", "me.setFollows"],
  ["soglie di allarme del server", "servers.update"],
  ["server thresholds", "servers.update"],
  ["rilancia con istruzioni", "tickets.runAi"],
  ["riprendi la correzione", "tickets.runAi"],
  ["notifiche", "inbox.list"],
  ["inbox", "inbox.list"],
  ["task nate da una mail", "calendar.meetingTasks"],
  ["modifica reparto", "departments.update"],
  ["pipeline di rilascio del repository", "repositories.update"],
  ["modalità PR del repository", "repositories.update"],
  ["cronologia del progetto", "projects.chronology"],
  ["attività della task", "tasks.activity"],
  ["automazioni del progetto", "automations.ofProject"],
  ["webhook", "settings.webhooks"],
  ["list webhooks", "settings.webhooks"],
  ["modelli AI", "settings.models"],
  ["app Google", "settings.googleWorkspaces"],
  ["sposta la task a giovedì", "tasks.update"],
  ["approva il piano", "tickets.approvePlan"],
  ["manda la bozza", "mail.send"],
  // Sviluppo prodotti, fetta 5.
  ["crea la cartella Google del traguardo", "drive.createMilestoneFolder"],
  ["cartella madre del Drive del progetto", "drive.settings"],
];

describe("find_actions trova le azioni dell'app con le parole di chi chiede", async () => {
  const { rankActions, words } = (await import(pathToFileURL(ACTIONS).href)) as Ranker;
  const collector = createRouteCollector();
  const app = buildApp({ onRoute: collector.hook });
  await app.ready();
  await app.close();
  const catalog = catalogEntries(collector.routes());

  it("ogni voce attesa esiste nel catalogo", () => {
    const names = new Set(catalog.map((e) => e.action));
    expect(PROBES.map(([, a]) => a).filter((a) => !names.has(a))).toEqual([]);
  });

  it.each(PROBES)("«%s» trova %s", (phrase, action) => {
    const shown = rankActions(catalog, words(phrase)).map((e) => e.action);
    expect(shown).toContain(action);
  });
});
