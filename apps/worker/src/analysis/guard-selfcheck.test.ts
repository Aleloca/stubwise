import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guardSelfCheck } from "./guard-selfcheck.js";
import { GUARD_DENIED_PREFIX } from "./webfetch-guard.js";

/**
 * La guardia come PROCESSO (verifica della review della 4b, A3(c)(d)): l'entry
 * vero, compilato come nel `dist`, eseguito da Node come lo esegue il CLI. Le
 * copie stanno in una cartella temporanea DENTRO `apps/worker`, così Node
 * risolve `@stubwise/notifications` come nel `dist`; i test girano dai
 * sorgenti, e il `dist` del worker nei job di test della CI non c'è.
 */
const here = fileURLToPath(new URL(".", import.meta.url));
const workerRoot = join(here, "..", "..");
let root: string;

function compile(name: string, to: string): void {
  const source = readFileSync(join(here, `${name}.ts`), "utf8");
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  writeFileSync(join(to, `${name}.js`), out.outputText);
}

/** Una copia dell'entry; `withGuard: false` toglie il modulo della guardia (un `dist` incompleto). */
function copy(label: string, withGuard: boolean): string {
  const dir = join(root, label);
  mkdirSync(dir, { recursive: true });
  compile("webfetch-guard-main", dir);
  if (withGuard) compile("webfetch-guard", dir);
  return join(dir, "webfetch-guard-main.js");
}

function run(entry: string, url: string): { code: number | null; stderr: string } {
  const r = spawnSync(process.execPath, [entry], { input: JSON.stringify({ tool_name: "WebFetch", tool_input: { url, prompt: "x" } }), encoding: "utf8", timeout: 15_000 });
  return { code: r.status, stderr: r.stderr };
}

beforeAll(() => {
  root = mkdtempSync(join(workerRoot, ".guard-test-"));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("la guardia come processo (A3)", () => {
  it("l'entry intero: un indirizzo interno esce 2 col prefisso su stderr, uno pubblico (letterale) esce 0", () => {
    const entry = copy("full", true);
    const internal = run(entry, "http://127.0.0.1/");
    expect(internal.code).toBe(2);
    expect(internal.stderr.startsWith(GUARD_DENIED_PREFIX)).toBe(true);
    expect(run(entry, "https://93.184.215.14/").code).toBe(0);
  });

  it("(d) un `dist` senza il modulo della guardia: l'entry NEGA (uscita 2), non esce 1 lasciando passare", () => {
    const entry = copy("missing", false);
    const r = run(entry, "https://93.184.215.14/");
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`${GUARD_DENIED_PREFIX} errore della guardia`);
  });

  it("(c) l'autocontrollo: sì con l'entry che nega, no con un entry che non c'è o che non nega", async () => {
    expect(await guardSelfCheck(copy("check", true))).toBe(true);
    expect(await guardSelfCheck(join(root, "nessuno", "webfetch-guard-main.js"))).toBe(false);
    const open = join(root, "open.js");
    writeFileSync(open, "process.exit(0);\n");
    expect(await guardSelfCheck(open)).toBe(false);
    const wrongCode = join(root, "one.js");
    writeFileSync(wrongCode, `process.stderr.write(${JSON.stringify(GUARD_DENIED_PREFIX)}); process.exit(1);\n`);
    expect(await guardSelfCheck(wrongCode)).toBe(false);
  });
});
