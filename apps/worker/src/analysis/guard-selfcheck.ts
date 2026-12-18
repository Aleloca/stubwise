import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GUARD_DENIED_PREFIX } from "./webfetch-guard.js";

/** L'entry compilato della guardia (`node dist/analysis/webfetch-guard-main.js`). */
export const GUARD_ENTRY = fileURLToPath(new URL("./webfetch-guard-main.js", import.meta.url));

/** L'URL interno dell'autocontrollo: un letterale, nessun DNS. */
export const SELFCHECK_URL = "http://127.0.0.1/";
const SELFCHECK_TIMEOUT_MS = 15_000;

/**
 * L'autocontrollo della guardia (verifica della review della 4b, A3): ESEGUE
 * l'entry, come lo eseguirebbe il CLI, su un URL interno e pretende il diniego
 * (uscita 2 e il prefisso su stderr). Vedere che il file c'è non basta: un
 * modulo mancante o un errore di caricamento farebbero uscire con un codice che
 * per il CLI non blocca. Qualunque altro esito, anche un timeout, è un no.
 */
export function guardSelfCheck(entry: string = GUARD_ENTRY, nodePath: string = process.execPath): Promise<boolean> {
  return new Promise((resolve) => {
    let stderr = "";
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const child = spawn(nodePath, [entry], { stdio: ["pipe", "ignore", "pipe"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(false);
    }, SELFCHECK_TIMEOUT_MS);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += String(chunk);
    });
    child.on("error", () => done(false));
    child.on("close", (code) => done(code === 2 && stderr.startsWith(GUARD_DENIED_PREFIX)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify({ tool_name: "WebFetch", tool_input: { url: SELFCHECK_URL, prompt: "selfcheck" } }));
  });
}

let passed = false;

/**
 * La guardia è pronta: l'autocontrollo è passato. Si ricorda solo il sì, così un
 * no (il worker avviato a metà di un rilascio) si riprova all'analisi dopo.
 */
export async function guardReady(): Promise<boolean> {
  if (passed) return true;
  passed = await guardSelfCheck();
  return passed;
}
