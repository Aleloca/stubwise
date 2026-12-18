import { lookup } from "node:dns/promises";
import { guardMain } from "./webfetch-guard.js";

/**
 * L'entry dell'hook `PreToolUse` su WebFetch (`node dist/analysis/webfetch-guard-main.js`):
 * legge l'evento dallo stdin e decide col resolver di SISTEMA (`lookup` di
 * `node:dns`, col tetto di `LOOKUP_TIMEOUT_MS`). Fallisce CHIUSA anche come
 * processo (review della 4b, A3): qualunque errore è un diniego con uscita 2,
 * che il CLI tratta come un errore bloccante (la chiamata non parte).
 */
try {
  let raw = "";
  for await (const chunk of process.stdin) raw += String(chunk);
  const out = await guardMain(raw, (host) => lookup(host, { all: true, verbatim: true }));
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(out.stderr);
  process.exit(out.code);
} catch {
  process.stderr.write("Stubwise: indirizzo non ammesso: errore della guardia");
  process.exit(2);
}
