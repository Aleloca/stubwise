/**
 * L'entry dell'hook `PreToolUse` su WebFetch (`node dist/analysis/webfetch-guard-main.js`):
 * legge l'evento dallo stdin e decide col resolver di SISTEMA (`lookup` di
 * `node:dns`, col tetto di `LOOKUP_TIMEOUT_MS`).
 *
 * Fallisce CHIUSA anche come processo (review della 4b, A3, e la sua verifica):
 * TUTTO, anche il caricamento dei moduli, sta dentro il `try` con `import()`
 * dinamici. Un import statico che fallisce (un file mancante nel `dist`) fa
 * uscire Node con 1 PRIMA del `try`, e per il CLI un'uscita 1 non blocca: la
 * chiamata partirebbe. Qui ogni errore è un diniego con uscita 2. Il testo del
 * `catch` è scritto qui, non importato: deve funzionare anche senza moduli
 * (è `GUARD_DENIED_PREFIX`, e il test sul sorgente li tiene uguali).
 */
try {
  const { lookup } = await import("node:dns/promises");
  const { guardMain } = await import("./webfetch-guard.js");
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

export {};
