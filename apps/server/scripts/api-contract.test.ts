import { describe, expect, it } from "vitest";
import type { ChangelogEntry } from "../src/api/contract-diff.js";
import type { OpenApiDoc } from "../src/api/public-openapi.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitShow, runContract, SNAPSHOT_PATH } from "./api-contract.js";

// Il contratto dell'API pubblica (fetta 2 di «API pubbliche», Task 11): la
// copia congelata, l'elenco delle modifiche e il controllo sulla base.

type Json = Record<string, unknown>;
const TODAY = "2026-12-07";
const spec = (properties: Record<string, Json>): OpenApiDoc => ({
  openapi: "3.1.0",
  info: { title: "Stubwise public API", version: "1" },
  paths: { "/x": { get: { responses: { "200": { content: { "application/json": { schema: { type: "object", properties, required: Object.keys(properties) } } } } } } } },
});
const A = spec({ a: { type: "string" } });
const AB = spec({ a: { type: "string" }, b: { type: "string" } });
const FIRST: ChangelogEntry[] = [{ date: "2026-12-01", changes: [], note: "First public API contract." }];
const base = { mode: "check" as const, repo: "/repo", today: TODAY };

describe("runContract --update", () => {
  it("un campo aggiunto: scrive la copia e una voce con added", () => {
    const r = runContract({ ...base, mode: "update", generated: AB, committed: { snapshot: A, changes: FIRST } });
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.write!.snapshot)).toEqual(AB);
    const changes = JSON.parse(r.write!.changes) as ChangelogEntry[];
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({ date: TODAY, changes: [{ kind: "added", where: "GET /x 200:b" }], note: "" });
  });

  it("un campo tolto senza marcatore: rifiutato, non scrive nulla", () => {
    const r = runContract({ ...base, mode: "update", generated: A, committed: { snapshot: AB, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.write).toBeUndefined();
    expect(r.messages.join("\n")).toContain("GET /x 200:b");
  });

  it("la copia assente: la crea con la prima voce", () => {
    const r = runContract({ ...base, mode: "update", generated: A, committed: { snapshot: null, changes: [] } });
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.write!.changes)).toEqual([{ date: TODAY, changes: [], note: "First public API contract." }]);
  });
});

describe("runContract --check", () => {
  it("copia uguale alla generata: ok", () => {
    expect(runContract({ ...base, generated: A, committed: { snapshot: A, changes: FIRST } }).ok).toBe(true);
  });

  it("diversa ma additiva: ko con l'istruzione api:snapshot", () => {
    const r = runContract({ ...base, generated: AB, committed: { snapshot: A, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toContain("pnpm api:snapshot");
  });

  it("una differenza solo nelle descrizioni: ko, dice lo stesso", () => {
    const described = structuredClone(A);
    (described.paths["/x"]!.get as Json).description = "now described";
    const r = runContract({ ...base, generated: described, committed: { snapshot: A, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toContain("pnpm api:snapshot");
  });

  it("con base: una copia ritoccata a mano che toglie un campo (generata = committata) è ko", () => {
    const r = runContract({ ...base, generated: A, committed: { snapshot: A, changes: FIRST }, base: { snapshot: AB, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toContain("GET /x 200:b");
  });

  it("con base: marcatore aggiunto e campo tolto nella stessa PR è ko", () => {
    const marked = spec({ a: { type: "string", deprecated: true, "x-sunset": "2027-03-07" } });
    const changes: ChangelogEntry[] = [...FIRST, { date: TODAY, changes: [{ kind: "removed", where: "GET /x 200:b" }, { kind: "deprecated", where: "GET /x 200:a", sunset: "2027-03-07" }] }];
    const r = runContract({ ...base, generated: marked, committed: { snapshot: marked, changes }, base: { snapshot: AB, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toMatch(/removed \(breaking\): GET \/x 200:b/);
  });

  it("con base: un cambio additivo senza voce nuova nell'elenco è ko col where scoperto", () => {
    const r = runContract({ ...base, generated: AB, committed: { snapshot: AB, changes: FIRST }, base: { snapshot: A, changes: FIRST } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toContain("  GET /x 200:b");
    const listed: ChangelogEntry[] = [...FIRST, { date: TODAY, changes: [{ kind: "added", where: "GET /x 200:b" }], note: "" }];
    expect(runContract({ ...base, generated: AB, committed: { snapshot: AB, changes: listed }, base: { snapshot: A, changes: FIRST } }).ok).toBe(true);
  });

  it("con base: una voce VECCHIA che nomina lo stesso where non copre il cambio nuovo", () => {
    // `b` c'era, è uscito dopo il sunset, e ora torna: ci vuole una voce nuova.
    const history: ChangelogEntry[] = [...FIRST, { date: "2026-12-02", changes: [{ kind: "added", where: "GET /x 200:b" }] }];
    const r = runContract({ ...base, generated: AB, committed: { snapshot: AB, changes: history }, base: { snapshot: A, changes: history } });
    expect(r.ok).toBe(false);
    expect(r.messages.join("\n")).toContain("  GET /x 200:b");
  });

  it("con base: una deprecazione accettata il 7/12 con sunset 7/3 resta buona il giorno dopo (3 mesi dalla data della voce)", () => {
    const marked = spec({ a: { type: "string", deprecated: true, "x-sunset": "2027-03-07" } });
    const changes: ChangelogEntry[] = [...FIRST, { date: "2026-12-07", changes: [{ kind: "deprecated", where: "GET /x 200:a", sunset: "2027-03-07" }] }];
    const r = runContract({ ...base, today: "2026-12-08", generated: marked, committed: { snapshot: marked, changes }, base: { snapshot: A, changes: FIRST } });
    expect(r.messages).toEqual(["Public API contract: ok."]);
    expect(r.ok).toBe(true);
  });

  it("una base senza copia: i controlli sulla base si saltano", () => {
    const r = runContract({ ...base, generated: A, committed: { snapshot: A, changes: FIRST }, base: { snapshot: null, changes: [] } });
    expect(r.ok).toBe(true);
    expect(r.messages.join("\n")).toContain("base checks skipped");
  });
});

describe("gitShow", () => {
  it("legge la copia congelata di HEAD, più grande del maxBuffer di default di execFileSync (1 MB)", () => {
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const text = gitShow(repo, "HEAD", SNAPSHOT_PATH);
    expect(text).not.toBeNull();
    expect(text!.length).toBeGreaterThan(1024 * 1024);
    expect(gitShow(repo, "HEAD", "docs/api/does-not-exist.json")).toBeNull();
  });

  it("un ref che non si risolve non è «file assente»: lancia, e il controllo fallisce invece di saltare", () => {
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    expect(() => gitShow(repo, "0000000000000000000000000000000000000000", SNAPSHOT_PATH)).toThrow(/base ref/);
    expect(() => gitShow(repo, "", SNAPSHOT_PATH)).toThrow(/base ref/);
  });
});
