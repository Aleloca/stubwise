import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ⚠️ INVARIANTE DEL BLOCCO VERO, VERIFICATA SUL SORGENTE (Sviluppo prodotti, fetta 2, D4,
 * `docs/invariants/task-blocks.md`): il trigger `tickets_open_blocker` si
 * spegne per una transazione SOLO dagli scrittori di FATTI dell'elenco
 * chiuso, ognuno col suo motivo. Chi aggiunge una chiamata a
 * `allowBlockedTransitions` (o scrive la GUC `stubwise.block_check` a mano)
 * sta facendo passare un cambio di stato di una task bloccata: la riga da
 * cambiare di solito è la sua, non questo elenco.
 *
 * In più (C2): un effetto delle automazioni che cambia lo stato di una task
 * deve trattare il blocco (`isBlockedByOpen` → un fallimento del passo con la
 * ragione `blocked_by_open`, senza ritentativi). Oggi nessun effetto lo fa.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

const ALLOWED: Readonly<Record<string, string>> = {
  "packages/db/src/ticket-blocks.ts": "la definizione",
  "packages/db/src/index.ts": "la riesporta",
  "packages/db/src/closures.ts": "«Riapri» annulla una chiusura e rimette lo stato che la task aveva già (C5)",
  "apps/server/src/routes/webhooks.ts": "il merge o la chiusura di una PR: un fatto già avvenuto su GitHub",
  "apps/server/src/routes/project-statuses.ts": "la rimappatura di uno stato cancellato: il flusso, non il progresso",
  "apps/worker/src/pipeline/fix.ts": "i passi di un lavoro di Claude già partito (il claim ha guardato il blocco)",
  "apps/worker/src/analysis/finish.ts": "i passi di un'analisi di Claude già partita (il claim ha guardato il blocco; sviluppo prodotti, fetta 4b)",
};
const USES = /\ballowBlockedTransitions\b|stubwise\.block_check/;

const ROOTS = ["apps/server/src", "apps/worker/src", ...readdirSync(join(repoRoot, "packages")).map((p) => `packages/${p}/src`)];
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

describe("il blocco vero si spegne solo per i fatti dell'elenco chiuso", () => {
  const all = ROOTS.flatMap(sources);

  it("le radici esistono", () => {
    expect(all.length).toBeGreaterThan(500);
  });

  it("nessun altro scrittore spegne il blocco", () => {
    expect(all.filter((f) => !(f in ALLOWED) && USES.test(read(f)))).toEqual([]);
  });

  it("l'elenco non ha voci stantie", () => {
    expect(Object.keys(ALLOWED).filter((f) => !all.includes(f) || !USES.test(read(f)))).toEqual([]);
  });

  it("C2: un effetto delle automazioni che cambia lo stato tratta il blocco", () => {
    const effects = read("apps/worker/src/automations/effects.ts");
    const changesStatus = /\broleUpdate\(|\bstatusId\s*:/.test(effects);
    expect(!changesStatus || /\bisBlockedByOpen\b/.test(effects), "Un effetto che cambia lo stato: SW409 → passo fallito con `blocked_by_open`, senza ritentativi").toBe(true);
  });
});
