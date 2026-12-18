import { lookup } from "node:dns/promises";
import { decideWebFetch, hookOutput } from "./webfetch-guard.js";

/**
 * L'entry dell'hook `PreToolUse` su WebFetch (`node dist/analysis/webfetch-guard-main.js`):
 * legge l'evento dallo stdin, decide col resolver di SISTEMA e risponde. Esce
 * sempre 0: il diniego sta nel JSON, e un errore qui dentro è anch'esso un
 * diniego (`decideWebFetch` non lancia).
 */
let raw = "";
for await (const chunk of process.stdin) raw += String(chunk);
let input: unknown = null;
try {
  input = JSON.parse(raw);
} catch {
  input = null;
}
const decision = await decideWebFetch(input, (host) => lookup(host, { all: true, verbatim: true }));
process.stdout.write(hookOutput(decision));
process.exit(0);
