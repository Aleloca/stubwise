import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ⚠️ INVARIANTE DELLE CHIAVI API, VERIFICATA SUL SORGENTE (fetta 1 di «API
 * pubbliche», 7 dic 2026, `docs/invariants/api-keys.md`): l'utente di
 * servizio di una chiave (`users.is_api_key`) non è una PERSONA. Non fa
 * login, non riceve notifiche, non si assegna, non è un membro né un gestore.
 *
 * Due regole, sulle stesse radici di `workspace-readers-registry.test.ts`:
 * (a) ogni file che esclude Claude dalle persone (`eq(users.isAgent, false)`,
 *     `isAgent, false`, `not <alias>.is_agent`, o un controllo sulla
 *     proprietà, `row.isAgent`) nomina anche
 *     `isApiKey`/`is_api_key`, o sta in {@link ALLOWED_AGENT} col motivo;
 * (b) ogni file che legge la vista `project_access` nomina
 *     `projectAccessRowCounts` o `api_key` (le righe delle chiavi sono una
 *     fonte a sé), o sta in {@link ALLOWED_VIEW} col motivo.
 * Chi aggiunge una lettura di persone si chiede se una chiave ci deve stare:
 * di solito no, e la riga da cambiare è la query, non questo test.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

const ALLOWED_AGENT: Readonly<Record<string, string>> = {
  // Nominano Claude come autore: una chiave si nomina col suo nome (\`display_name\`), che è giusto.
  "apps/server/src/chat/claude.ts": "il nome dell'autore: «Claude» per Claude, il nome della chiave per una chiave",
  "apps/server/src/claude-actions/labels.ts": "l'etichetta di un'azione di Claude: nomina una persona già scelta, non la sceglie",
  "apps/server/src/services/product-question-origin.ts": "il nome dell'autore di una domanda sui documenti",
  "apps/server/src/services/product-first-version.ts": "riconosce le risposte di Claude fra gli autori, non sceglie persone",
  "apps/server/src/services/project-clients.ts": "l'attore del registro: \`recordChange\` ricava \`api_key\` dall'utente",
  "apps/server/src/services/project-task-types.ts": "l'attore del registro: \`recordChange\` ricava \`api_key\` dall'utente",
  "apps/server/src/services/custom-fields.ts": "l'attore del registro: \`recordChange\` ricava \`api_key\` dall'utente",
  // Trovano Claude, non escludono persone.
  "apps/server/src/services/people-known.ts": "Claude lo conoscono tutti (un'inclusione, non un'esclusione)",
  "apps/server/src/services/claude-assign.ts": "trova l'utente di Claude",
  "packages/notifications/src/product-docs-write.ts": "trova l'utente di Claude",
  "packages/notifications/src/ticket-create.ts": "riconosce Claude come assegnatario (lancia il lavoro); una chiave non si assegna (\`assigneeState\`)",
  "packages/notifications/src/automation-world.ts": "le persone vengono già da \`projectAccessRowCounts\`; il flag dice chi è Claude",
  "packages/shared/src/tasks/planning.ts": "un parametro \`isAgent\` della pianificazione, non la colonna",
};
const ALLOWED_VIEW: Readonly<Record<string, string>> = {
  "apps/server/src/drive/folders.ts": "una funzione locale che si chiama `projectAccess`, non la vista",
  "packages/notifications/src/inbox-visibility.ts": "la visibilità delle card per il DESTINATARIO: un utente di servizio non ne riceve mai (`agentUserIds` in publish.ts)",
};

const ROOTS = ["apps/server/src", "apps/worker/src", ...readdirSync(join(repoRoot, "packages")).map((p) => `packages/${p}/src`)];
// Anche i controlli in forma di proprietà (`row.isAgent`, `{ isAgent: users.isAgent }`): review della #194.
const AGENT = /eq\(users\.isAgent, false\)|isAgent, false|\bnot\s+\w+\.is_agent\b|\.isAgent\b|\bisAgent:/;
const API_KEY = /\bisApiKey\b|\bis_api_key\b/;
const VIEW = /\bprojectAccess\b|\bproject_access\b/;
const VIEW_OK = /\bprojectAccessRowCounts\b|api_key|\bisApiKey\b/;

function sources(dir: string): string[] {
  const abs = join(repoRoot, dir);
  let entries: string[];
  try {
    entries = readdirSync(abs);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const full = join(abs, name);
    if (statSync(full).isDirectory()) return name === "test" || name === "node_modules" || name === "dist" ? [] : sources(relative(repoRoot, full));
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [relative(repoRoot, full)] : [];
  });
}
const read = (file: string) => readFileSync(join(repoRoot, file), "utf8");

describe("l'utente di servizio di una chiave API non è una persona", () => {
  const all = ROOTS.flatMap(sources);

  it("le radici esistono (il test non passa a vuoto)", () => {
    expect(all.length).toBeGreaterThan(500);
    expect(all).toContain("apps/server/src/auth/session.ts");
  });

  it("(a) chi esclude Claude dalle persone esclude anche le chiavi", () => {
    const offenders = all.filter((f) => !(f in ALLOWED_AGENT) && AGENT.test(read(f)) && !API_KEY.test(read(f)));
    expect(offenders, "Aggiungi `eq(users.isApiKey, false)` (o `not <alias>.is_api_key`) accanto a quello di Claude").toEqual([]);
  });

  it("(b) chi legge la vista project_access decide sulle righe delle chiavi", () => {
    const offenders = all.filter((f) => !(f in ALLOWED_VIEW) && VIEW.test(read(f)) && !VIEW_OK.test(read(f)));
    expect(offenders, "Per le PERSONE usa `projectAccessRowCounts`; per i permessi le funzioni di member-permissions").toEqual([]);
  });

  it("gli elenchi chiusi non hanno voci stantie", () => {
    const stale = [
      ...Object.keys(ALLOWED_AGENT).filter((f) => !all.includes(f) || !AGENT.test(read(f)) || API_KEY.test(read(f))),
      ...Object.keys(ALLOWED_VIEW).filter((f) => !all.includes(f) || !VIEW.test(read(f)) || VIEW_OK.test(read(f))),
    ];
    expect(stale).toEqual([]);
  });
});
