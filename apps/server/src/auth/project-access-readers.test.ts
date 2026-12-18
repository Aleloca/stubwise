import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * «Accedi con Stubwise» (fetta 6, task 9, condizione 3 di 46): lo scope di un
 * token d'app restringe la persona ALLA FONTE, nei quattro helper di
 * `packages/db/src/member-permissions.ts`. Chi legge la vista `project_access`
 * (o `userIsFullAdmin`) DIRETTAMENTE può scavalcarli: ognuno sta in questo
 * elenco CHIUSO, marcato
 *
 * - `restringe`: passa da un pezzo che legge lo scope (`projectAccessRowCounts`,
 *   `inOAuthScopeSql`, `userIsFullAdmin`, gli helper), verificato sul sorgente;
 * - `altre persone`: calcola l'accesso di QUALCUN ALTRO (destinatari, chi vede un
 *   progetto, chi gestisce), non i progetti di chi agisce col token;
 * - `fuori dal token`: una superficie che il token non raggiunge (interna,
 *   d'istanza, il worker), col perché.
 *
 * Un file nuovo che legge la vista direttamente fa fallire il test: lo si
 * aggiunge qui col motivo, e se legge le righe di CHI GUARDA usa
 * `inOAuthScopeSql` (come `people-known.ts` e `routes/users.ts`).
 */

type Mark = { kind: "restringe" | "altre persone" | "fuori dal token"; why: string };

const READERS: Record<string, Mark> = {
  "apps/server/src/automations/examples.ts": { kind: "restringe", why: "i ruoli delle persone dei progetti visibili, con projectAccessRowCounts" },
  "apps/server/src/routes/departments.ts": { kind: "altre persone", why: "i progetti di chi perde o riceve un reparto (amministrazione dei reparti)" },
  "apps/server/src/routes/projects.ts": { kind: "restringe", why: "i membri dei progetti già visibili, con projectAccessRowCounts" },
  "apps/server/src/routes/users.ts": { kind: "restringe", why: "«un progetto in comune» con inOAuthScopeSql sulle righe di chi guarda" },
  "apps/server/src/services/workspaces.ts": { kind: "altre persone", why: "chi vede un progetto (l'effetto di una workspace), con projectAccessRowCounts" },
  "apps/server/src/services/admin-roles.ts": { kind: "fuori dal token", why: "amministrazione dei ruoli: permessi d'istanza, che il token non ha" },
  "apps/server/src/services/department-access.ts": { kind: "altre persone", why: "le appartenenze di tutti per i permessi dei reparti, con projectAccessRowCounts" },
  "apps/server/src/services/inbox.ts": { kind: "fuori dal token", why: "l'inbox è interna (`notifications`): il token non la chiama" },
  "apps/server/src/services/access-query.ts": { kind: "restringe", why: "«Chi può farlo?»: le righe di chi guarda con projectAccessRowCounts; le altre sono di altre persone" },
  "apps/server/src/services/project-archive.ts": { kind: "altre persone", why: "chi era membro di un progetto (rotta di progetto, già nello scope)" },
  "apps/server/src/services/people-known.ts": { kind: "restringe", why: "«chi si conosce» con inOAuthScopeSql sui progetti di chi guarda" },
  "apps/server/src/services/user-deactivation.ts": { kind: "fuori dal token", why: "disattivare una persona: permesso d'istanza" },
  "apps/server/src/services/admin-people.ts": { kind: "altre persone", why: "i membri dei progetti delle task di una persona (amministrazione), con projectAccessRowCounts" },
  "apps/server/src/services/closures.ts": { kind: "restringe", why: "il Project Lead di chi guarda con inOAuthScopeSql; gli altri sono i destinatari" },
  "apps/server/src/services/roles.ts": { kind: "altre persone", why: "i progetti di chi riceve un ruolo e il conteggio dei gestori, con projectAccessRowCounts" },
  "apps/server/src/services/people-visibility.ts": { kind: "restringe", why: "le persone dei progetti visibili, con projectAccessRowCounts" },
  "apps/server/src/services/mail-recipients.ts": { kind: "restringe", why: "i destinatari suggeriti (posta, interna) con inOAuthScopeSql" },
  "apps/server/src/vault/readers.ts": { kind: "fuori dal token", why: "la cassaforte: interna e solo dal browser" },
  "apps/server/src/vault/sharing.ts": { kind: "fuori dal token", why: "la cassaforte: interna e solo dal browser" },
  "apps/server/src/vault/alerts.ts": { kind: "fuori dal token", why: "gli avvisi della cassaforte ai full admin" },
  "packages/notifications/src/automation-world.ts": { kind: "fuori dal token", why: "il mondo delle automazioni, letto dal worker (che non apre mai lo scope)" },
  "packages/notifications/src/drive-folder-link.ts": { kind: "altre persone", why: "chi ha collegato una cartella di Google" },
  "packages/notifications/src/custom-field-writes.ts": { kind: "altre persone", why: "una persona scelta in un campo «persona» è del progetto" },
  "packages/notifications/src/inbox-visibility.ts": { kind: "fuori dal token", why: "la visibilità delle card dell'inbox, interna" },
  // Sviluppo prodotti, fetta 4b: chi rivede un'analisi (worker; a ogni candidato i permessi effettivi).
  "packages/notifications/src/analysis-reviewer.ts": { kind: "fuori dal token", why: "chi rivede un'analisi di Claude: lo risolve il worker, che non apre mai lo scope" },
  "packages/notifications/src/project-access.ts": { kind: "altre persone", why: "chi ha un permesso in un progetto (destinatari), con projectAccessRowCounts" },
  "packages/db/src/closures.ts": { kind: "altre persone", why: "il proprietario di una chiusura o di un'automazione, nel worker" },
};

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

/** Legge la vista (come tabella Drizzle o in SQL) o chiama `userIsFullAdmin`. */
const READS = /\$\{projectAccess\}|\(projectAccess\)|\bprojectAccess\.(projectId|userId|source|roleId|workspaceId)|\buserIsFullAdmin\(/;
/** Le definizioni stesse, e lo schema. */
const SKIP = new Set(["packages/db/src/member-permissions.ts", "packages/db/src/schema.ts", "packages/db/src/index.ts"]);

describe("chi legge `project_access` direttamente (elenco chiuso)", () => {
  const found = [...sources(join(root, "apps/server/src")), ...sources(join(root, "packages/notifications/src")), ...sources(join(root, "packages/db/src"))]
    .map((path) => relative(root, path))
    .filter((path) => !SKIP.has(path))
    .filter((path) => READS.test(readFileSync(join(root, path), "utf8")))
    .sort();

  it("l'elenco è ESATTAMENTE questo, ognuno col suo motivo", () => {
    expect(found).toEqual(Object.keys(READERS).sort());
  });

  it("chi `restringe` passa davvero da un pezzo che legge lo scope", () => {
    const wrong = Object.entries(READERS)
      .filter(([, mark]) => mark.kind === "restringe")
      .filter(([path]) => !/projectAccessRowCounts|inOAuthScopeSql/.test(readFileSync(join(root, path), "utf8")))
      .map(([path]) => path);
    expect(wrong).toEqual([]);
  });
});
