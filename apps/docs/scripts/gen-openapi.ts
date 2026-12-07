/**
 * Copia la COPIA CONGELATA dell'API pubblica (`docs/api/`, fetta 2 di «API
 * pubbliche», 7 dic 2026) dove la guida la legge:
 *
 *  - `docs/api/openapi-public.json` → `src/generated/openapi-public.json`
 *    (starlight-openapi ne costruisce il riferimento) e `public/openapi.json`
 *    (scaricabile su `/guide/openapi.json`, per generare un client);
 *  - `docs/api/changes.json` → `src/generated/api-changes.json` (la pagina
 *    «Changelog»).
 *
 * La guida documenta il CONTRATTO, non il codice: non importa più il server.
 * La copia la aggiorna solo `pnpm api:snapshot` (invariante
 * `docs/invariants/public-api.md`), e il passo di CI controlla che sia uguale
 * alla spec generata. Eseguito come prebuild di `astro build`.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const docs = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(docs, "..", "..");
const copies: [string, string][] = [
  ["docs/api/openapi-public.json", "src/generated/openapi-public.json"],
  ["docs/api/openapi-public.json", "public/openapi.json"],
  ["docs/api/changes.json", "src/generated/api-changes.json"],
];

for (const [from, to] of copies) {
  const source = join(repo, from);
  if (!existsSync(source)) {
    console.error(`[docs] ${from} is missing: run \`pnpm api:snapshot\` at the repo root.`);
    process.exit(1);
  }
  const target = join(docs, to);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  console.log(`[docs] ${from} → apps/docs/${to}`);
}
