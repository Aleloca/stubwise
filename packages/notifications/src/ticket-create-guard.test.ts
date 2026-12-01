import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// L'avviso di assegnazione nasce con la task (1 dic 2026,
// `docs/invariants/tasks.md`): la sola porta per creare un ticket è
// `createTicket` di questo package, che chiede `actorId` nel TIPO. Il
// compilatore copre chi la chiama; questa guardia copre chi la SCAVALCA
// chiamando lo scrittore grezzo `insertTicketRow` di `@stubwise/db`, che non
// avvisa nessuno.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Gli unici file che possono nominare lo scrittore grezzo. */
const ALLOWED = new Set([
  "packages/db/src/ticket-create.ts",
  "packages/db/src/index.ts",
  "packages/notifications/src/ticket-create.ts",
]);

function sources(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return ["node_modules", "dist", "build"].includes(e.name) ? [] : sources(p);
    return /\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith(".d.ts") && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("guardia: un ticket si crea solo da `createTicket` di @stubwise/notifications", () => {
  it("lo scrittore grezzo non si rinomina da nessuna parte, e il db lo esporta col suo nome e basta (revisione della #175)", () => {
    // Un `insertTicketRow as altroNome` scavalcherebbe il controllo per nome qui sotto.
    const files = ["apps", "packages"].flatMap((top) =>
      readdirSync(join(ROOT, top), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .flatMap((e) => ["src", "scripts"].flatMap((sub) => sources(join(ROOT, top, e.name, sub)))),
    );
    const aliased = files.map((f) => relative(ROOT, f)).filter((rel) => /\binsertTicketRow\s+as\b/.test(readFileSync(join(ROOT, rel), "utf8")));
    expect(aliased).toEqual([]);
    const index = readFileSync(join(ROOT, "packages/db/src/index.ts"), "utf8");
    expect(index).toContain('export { insertTicketRow, ProjectNotFoundError, type TicketRowInput, type Ticket } from "./ticket-create.js";');
    expect(index.match(/\binsertTicketRow\b/g)).toHaveLength(1);
  });

  it("nessun sorgente di app o package chiama lo scrittore grezzo `insertTicketRow`", () => {
    const roots = ["apps", "packages"].flatMap((top) =>
      readdirSync(join(ROOT, top), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .flatMap((e) => ["src", "scripts"].map((sub) => join(ROOT, top, e.name, sub))),
    );
    const files = roots.flatMap(sources);
    // Il giro deve vedere davvero i sorgenti (un ROOT sbagliato darebbe un verde vuoto).
    expect(files.some((f) => relative(ROOT, f) === "packages/notifications/src/ticket-create.ts")).toBe(true);
    const offenders = files
      .map((f) => relative(ROOT, f))
      .filter((rel) => !ALLOWED.has(rel) && /\binsertTicketRow\b/.test(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("nessun insert GREZZO nella tabella dei ticket fuori dall'allowlist (revisione della #175)", () => {
    // Gli unici che scrivono la riga a mano: lo scrittore stesso, il seme dei
    // test del db e lo smoke del worker (dati di prova, mai una task vera).
    const RAW_ALLOWED = new Set(["packages/db/src/ticket-create.ts", "packages/db/src/testing.ts", "apps/worker/scripts/smoke.ts"]);
    const files = ["apps", "packages"].flatMap((top) =>
      readdirSync(join(ROOT, top), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .flatMap((e) => ["src", "scripts"].flatMap((sub) => sources(join(ROOT, top, e.name, sub)))),
    );
    expect(files.some((f) => relative(ROOT, f) === "apps/worker/scripts/smoke.ts")).toBe(true);
    const offenders = files
      .map((f) => relative(ROOT, f))
      .filter((rel) => !RAW_ALLOWED.has(rel) && /\.insert\(\s*tickets\s*\)/.test(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });
});
