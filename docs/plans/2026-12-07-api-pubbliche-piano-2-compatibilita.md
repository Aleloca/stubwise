# Fetta 2 — Compatibilità e documentazione dell'API pubblica: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** ogni rotta pubblica ha uno schema di risposta; gli errori
hanno sempre `{ code, message }`; la spec OpenAPI pubblica è congelata in
`docs/api/openapi-public.json` e la CI rifiuta un cambio non additivo senza
deprecazione scaduta; la guida ha una sezione «API» con riferimento ed elenco
delle modifiche generati da quella copia.

**Architettura:** il `transform` di `@fastify/swagger` in `apps/server/src/app.ts`
marca le operazioni pubbliche (`isPublicRoute`, fetta 1) e ne scrive
deprecazione e tag; `buildPublicOpenApi` taglia la spec intera alle sole
operazioni marcate. Uno script (`apps/server/scripts/api-contract.ts`)
confronta spec generata, copia committata e copia della base con un modulo
PURO di diff (`apps/server/src/api/contract-diff.ts`), aggiorna la copia e
appende l'elenco delle modifiche (`docs/api/changes.json`). La guida non
importa più il server: il prebuild copia i due file di `docs/api/`.

**Tech Stack:** Fastify 5, `@fastify/swagger` 9.7.0, `fastify-type-provider-zod`
6.1.0, Zod 4, Vitest, Starlight 0.40 + `starlight-openapi` 0.25.3, GitHub Actions.

**Spec:** `docs/plans/2026-12-07-api-pubbliche-design.md` («L'API pubblica e
la regola di compatibilità», «Documentazione»). Indice e nomi condivisi:
`docs/plans/2026-12-07-api-pubbliche-piano.md`.

## Global Constraints

- **Aspetta:** fetta 1 in `main`. Da lei si consumano, COSÌ COME SONO:
  `isPublicRoute(config): boolean` in `apps/server/src/api/public-surface.ts`,
  il marcatore `config.api = { internal: "<motivo>" }`, `403 { code:
  "api_key_not_allowed" }`, il prefisso `stw_key_`, il tetto per chiave
  (default 600/minuto, `429` con `Retry-After`). Nessuno di questi nomi si
  rinomina qui.
- Copia congelata: `docs/api/openapi-public.json`. Elenco delle modifiche:
  `docs/api/changes.json`. Invariante: `docs/invariants/public-api.md`.
  Guida: `apps/docs/src/content/docs/api/`.
- Regola: solo cambi **additivi**. Rompere (togliere o rinominare
  un'operazione, un parametro, un campo, un valore di enum; rendere
  obbligatorio un campo o parametro di richiesta; togliere un campo da
  `required` in una risposta; cambiare il tipo in modo non compatibile)
  passa SOLO se nella copia della BASE quel nodo (o un suo antenato) porta
  `x-sunset` con data **≤ oggi (UTC)**. Una deprecazione NUOVA vuole
  `x-sunset` ≥ oggi + 3 mesi (contati da oggi, non da `since`).
- Marcatori nella spec (unici nomi): operazione `deprecated: true` +
  `x-sunset` + `x-deprecated-since`; campo `deprecated: true` + `x-sunset` +
  `x-deprecated-since`; valore di enum `x-deprecated-values: { "<valore>":
  { since, sunset } }`; campo che diventerà obbligatorio `x-becomes-required:
  true` + `x-sunset` + `x-deprecated-since`; parte non descritta
  `x-stubwise-opaque: "<NomeTipo>"`; operazione pubblica
  `x-stubwise-public: true` (solo nella spec intera). Date `YYYY-MM-DD`.
- Header sulle risposte di una rotta con `config.deprecation`:
  `Deprecation: @<secondi epoch di since>` (RFC 9745) e `Sunset: <HTTP-date
  di sunset>` (RFC 8594).
- La guida è in **inglese** (`defaultLocale: "en"`); piano, invariante e
  deploy-log in italiano. Le etichette della UI delle chiavi si copiano dalla
  locale inglese del desktop (`apps/desktop/src/renderer/i18n`), non si
  inventano.
- Aggiungere uno schema di risposta FILTRA i campi non dichiarati (il
  serializzatore Zod): ogni schema nuovo si scrive dal tipo TS che il
  servizio già restituisce e si prova con la guardia `STUBWISE_STRICT_RESPONSES=1`
  (Task 2). Vale la regola additiva di CLAUDE.md verso l'app: nessun campo
  sparisce da una risposta.
- Commit solo con percorsi espliciti (mai `-a`: `graphify-out/` è sempre
  sporco). Prima del merge: `pnpm lint` e `pnpm -r typecheck`.

## Scelte del piano (con il perché)

1. **Errori di validazione: si documentano, non si cambiano.** Misurato su
   `main`: un body non valido risponde `400 {"statusCode":400,"code":
   "FST_ERR_VALIDATION","error":"Bad Request","message":"body/email …"}`. Il
   `code` c'è già (il docblock di `apiError` in `errors.ts`, «senza `code`», è
   stantio), e l'app lo legge per nome (`apps/desktop/src/renderer/data/backend/real/budget.ts:32`
   e i test di `webhooks`, `automation`, `serverAnalysis`): rinominarlo
   romperebbe l'app per un guadagno solo estetico. Restano SENZA `code` tre
   casi, e quelli si sistemano (additivo): rotta inesistente (`404`, handler di
   Fastify), `500` (`{ message: "Internal error" }`) e ogni errore `< 500` senza
   codice (il `429` di `@fastify/rate-limit`). Task 1.
2. **Riferimento dalla copia congelata, non dal codice.** Oggi
   `apps/docs/scripts/gen-openapi.ts` importa `buildApp` dai sorgenti e
   pubblica TUTTE le 708 operazioni, interne comprese. La guida deve mostrare
   il CONTRATTO: il prebuild copia `docs/api/openapi-public.json` (che la CI
   tiene uguale al generato). Si resta su `starlight-openapi` 0.25.3, che già
   builda dentro `Dockerfile.caddy` da un file locale, offline. Effetto
   collaterale voluto: `Dockerfile.caddy` e `docs.yml` non buildano più il
   server per la guida.
3. **Elenco delle modifiche GENERATO.** Lo scrive `--update` dallo stesso diff
   che la CI calcola (`docs/api/changes.json`, con un campo `note` libero),
   la pagina `changelog.mdx` lo rende al build, e la CI controlla che le voci
   nuove coprano ogni cambio fra base e PR. Una pagina a mano diverge alla
   prima PR dimenticata; così non può.
4. **Parti opache.** Il flusso di un'automazione (`AutomationFlow`) entra già
   come `z.custom` nelle richieste (`flowSchema` in `routes/automations.ts`):
   nelle risposte resta opaco (`opaque<AutomationFlow>("AutomationFlow")`),
   e la guida dice che la forma interna di un campo opaco non è coperta dalla
   regola. Descriverlo per intero (484 righe di tipi) è un progetto a sé:
   va nel registro dei rimandi.
5. **Deprecazione di un campo:** gli header valgono per la ROTTA che lo
   porta. Chi depreca un campo dichiara anche `config.deprecation` con
   `scope: "fields"` sulle rotte interessate; il test del registro lo pretende
   (una rotta il cui schema porta `x-sunset` senza la dichiarazione fallisce).
6. **Rotte di file:** un download risponde `302` (`z.null()`, come già
   `GET /api/attachments/:attachmentId/download`) o un corpo binario/testo
   dichiarato con `produces` e `z.string().meta({ format: "binary" })`
   (verificato: `@fastify/swagger` lo mette sotto il MIME giusto e il Buffer
   passa senza serializzazione).
7. **Taglia della copia:** la spec intera è 7,3 MB indentata (708
   operazioni, nessun `$ref`); la pubblica sarà ~5 MB. Si accetta: serve un
   diff leggibile in review, git comprime i delta. `.gitattributes` la marca
   `linguist-generated=true` (GitHub la richiude nelle PR; il riassunto lo
   stampa lo script).

## Review Focus

1. Uno schema di risposta nuovo che lascia fuori un campo che l'app legge:
   la risposta perde il campo in silenzio. Guardia `STUBWISE_STRICT_RESPONSES`
   (Task 2) e test di parità dei tipi in ogni task 3–8.
2. Un handler che restituisce un valore fuori schema (un `null` non
   dichiarato, uno stato nuovo): con lo schema diventa un `500` in
   produzione. Parità `z.output` ≡ tipo TS del servizio, e i test esistenti
   delle rotte girano con la guardia (Task 3–8).
3. Una deprecazione retrodatata (`since` nel passato) per accorciare i tre
   mesi: il controllo sulla base misura `x-sunset` da OGGI. Test in Task 10.
4. Togliere un campo nella stessa PR che lo depreca, o ritoccare a mano la
   copia: il controllo base→PR lo ferma (il marcatore deve esistere già nella
   base). Test in Task 10 e Task 11.
5. Rinominare un parametro di percorso (`:id` → `:ticketId`) sembra
   «operazione tolta + aggiunta»: l'identità di un'operazione usa il percorso
   coi parametri anonimi (`/api/tasks/{}`). Test in Task 10.

---

### Task 1: Ogni errore ha `code` e `message`

**Chi:** S. **Aspetta:** nulla. **Sblocca:** Task 12 (pagina «Errors»).

**Files:**
- Modify: `apps/server/src/app.ts:509-519` (error handler), `apps/server/src/errors.ts` (docblock)
- Create: `apps/server/src/api/error-codes.ts`
- Test: `apps/server/src/app.test.ts`

**Interfaces — Produces:**
- `fallbackErrorCode(status: number): string` — `400 bad_request`, `401 unauthorized`, `403 forbidden`, `404 not_found`, `405 method_not_allowed`, `413 payload_too_large`, `415 unsupported_media_type`, `429 rate_limited`, altrimenti `http_<status>`.
- Codici nuovi: `route_not_found` (rotta inesistente), `internal_error` (500).

- [ ] **Step 1: test che falliscono** in `app.test.ts`, describe `buildApp`:
  - «un errore non gestito risponde 500 con code internal_error»: cambia
    l'esistente in `expect(res.json()).toEqual({ code: "internal_error", message: "Internal error" })`.
  - «una rotta inesistente risponde 404 route_not_found»: `GET /api/nope` →
    `404`, `json()` = `{ code: "route_not_found", message: "Route GET /api/nope not found" }`.
  - «un errore < 500 senza code riceve il code dello stato»: rotta `/limited`
    che lancia un `Error` con `statusCode = 429` → `json().code === "rate_limited"`,
    `message` invariato.
  - «un errore di validazione resta FST_ERR_VALIDATION»: `POST /api/auth/login`
    con `{}` → `400`, `code === "FST_ERR_VALIDATION"`, `message` contiene `body/email`.
  - «un errore con il suo code lo tiene»: `statusCode 418`, `code: "teapot"` → `code === "teapot"`.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/app.test.ts` → FAIL sui primi tre.
- [ ] **Step 3: implementa.** Nell'error handler: `if (!error.code) (error as { code?: string }).code = fallbackErrorCode(statusCode)` prima del `send` per `< 500`; il 500 manda `{ code: "internal_error", message: "Internal error" }`. `app.setNotFoundHandler((request, reply) => reply.code(404).send({ code: "route_not_found", message: \`Route ${request.method} ${request.url.split("?")[0]} not found\` }))`, con `config: { access: { kind: "public" } }` se l'hook d'accesso lo pretende (verifica con `src/auth/route-access.test.ts`). Riscrivi il docblock di `apiError`: «gli errori di validazione hanno `code: "FST_ERR_VALIDATION"`».
- [ ] **Step 4:** stesso comando → PASS; poi `pnpm --filter @stubwise/server exec vitest run src/auth/route-access.test.ts src/routes/ingest.test.ts src/routes/widget.test.ts` → PASS (i 429 esistenti).
- [ ] **Step 5: commit** `feat(server): ogni errore ha un code` con i tre file.

### Task 2: Guardia contro i campi tolti, helper e test del registro

**Chi:** S. **Aspetta:** fetta 1. **Sblocca:** Task 3–8.

**Files:**
- Create: `apps/server/src/api/strict-serializer.ts`, `apps/server/src/api/strict-serializer.test.ts`
- Create: `apps/server/src/api/file-response.ts`
- Create: `packages/shared/src/schemas/opaque.ts` (export in `packages/shared/src/index.ts`)
- Create: `apps/server/src/api/public-contract.test.ts`
- Modify: `apps/server/src/app.ts:506-507` (`setSerializerCompiler`), `BuildAppOptions` (`strictResponses?: boolean`)

**Interfaces — Produces:**
- `droppedPaths(original: unknown, serialized: unknown): string[]` — confronta dopo `JSON.parse(JSON.stringify(…))`; percorsi come `items[].client.id`.
- `createStrictSerializerCompiler()`: come `serializerCompiler` di `fastify-type-provider-zod`, ma lancia `Error("response drops fields: <percorsi>")` se `droppedPaths` non è vuoto.
- `buildApp({ strictResponses })`: default `process.env.STUBWISE_STRICT_RESPONSES === "1"`. Mai in produzione: solo test e verifiche.
- `FILE_BODY = z.string().meta({ format: "binary" })`; le rotte lo usano con `schema.produces: ["<mime>"]`.
- `opaque<T>(name: string): z.ZodType<T>` = `z.custom<T>(() => true).meta({ "x-stubwise-opaque": name })`.
- Test del registro (riusa l'helper di raccolta rotte della fetta 1 se c'è in `src/api/`, altrimenti copia `registered()` da `src/mcp-parity.test.ts`):
  - `PENDING_RESPONSE_SCHEMA: Set<string>` (chiavi `METHOD /url`), elenco chiuso che i Task 3–8 svuotano e il Task 8 elimina.

- [ ] **Step 1: test** `strict-serializer.test.ts`:
  - `droppedPaths({ a: 1, b: { c: 2, d: 3 } }, { a: 1, b: { c: 2 } })` → `["b.d"]`;
  - `droppedPaths({ items: [{ x: 1, y: 2 }] }, { items: [{ x: 1 }] })` → `["items[].y"]`;
  - `droppedPaths({ a: undefined, d: new Date(0) }, { d: "1970-01-01T00:00:00.000Z" })` → `[]`;
  - un'app Fastify con rotta `response: { 200: z.object({ a: z.string() }) }` che restituisce `{ a: "x", b: 1 }`: con `buildApp({ strictResponses: true })`-equivalente → `500`; senza → `200` `{ a: "x" }`.
- [ ] **Step 2: test** `public-contract.test.ts`:
  - «ogni rotta pubblica ha uno schema di risposta: JSON 2xx, 204, 3xx o un file»: per ogni rotta con `isPublicRoute(route.config)`, l'operazione nella spec ha `204`, o una risposta `3xx`, o `200|201|202` con `content["application/json"].schema`, o un `content` non JSON con `schema.format === "binary"`; la chiave mancante non in `PENDING_RESPONSE_SCHEMA` → elenco atteso `[]`.
  - «nessuna voce di PENDING_RESPONSE_SCHEMA ha già uno schema» (l'elenco si accorcia per forza).
  - «nessuno schema 2xx pubblico è vuoto, salvo un campo opaco»: uno schema (o un sotto-schema in `properties`/`items`/`anyOf`) senza chiavi oltre `description` e senza `x-stubwise-opaque` → elenco atteso `[]`.
  - «opaque() arriva nella spec»: una rotta di prova con `opaque<{ q: 1 }>("Flow")` produce `{ "x-stubwise-opaque": "Flow" }`.
- [ ] **Step 3:** `pnpm --filter @stubwise/server exec vitest run src/api/strict-serializer.test.ts src/api/public-contract.test.ts` → FAIL (moduli assenti).
- [ ] **Step 4: implementa**, poi inizializza `PENDING_RESPONSE_SCHEMA` con ciò che il primo test riporta. Atteso: le 62 rotte elencate nei Task 3–8 (misurate sul `main` del 7 dic 2026: 74 azioni senza schema 2xx, meno le 12 personali). ⚠️ Se riporta una rotta che non sta in quegli elenchi, o se ne manca una (la fetta 1 ha classificato diversamente, per esempio `/api/me/alert-subscriptions` o `/api/me/automation-*` come pubbliche), fermati e segnalalo: va assegnata a un task prima di andare avanti.
- [ ] **Step 5:** stesso comando → PASS; `pnpm --filter @stubwise/shared exec vitest run src/schemas/load-isolated.test.ts` (dopo `pnpm --filter @stubwise/shared build`) → PASS.
- [ ] **Step 6: commit** `test(server): registro degli schemi di risposta pubblici` coi file sopra.

### Regola comune ai Task 3–8 (schemi di risposta)

Ogni task, per ogni rotta del suo elenco:
1. scrive lo schema Zod in `packages/shared/src/schemas/<file del task>` a
   partire dal tipo TS che il servizio restituisce (quello che l'api-client
   già importa), riusando gli schemi esistenti (`personRefSchema`,
   `clientRefSchema`, …);
2. aggiunge un test di parità dei tipi nel `.test.ts` accanto:
   `expectTypeOf<z.output<typeof xSchema>>().toEqualTypeOf<X>()` per ogni
   schema di primo livello (lo verifica `pnpm --filter @stubwise/shared typecheck`);
3. dichiara la risposta nella rotta (`200`/`201` col suo schema, più gli
   errori che già restituisce con `errorSchema` e `...authErrorResponses`);
4. toglie le sue chiavi da `PENDING_RESPONSE_SCHEMA` e dal
   `NO_RESPONSE_SCHEMA` di `src/mcp-parity.test.ts`;
5. verifica: `pnpm --filter @stubwise/shared build && pnpm --filter
   @stubwise/shared typecheck` → OK; `STUBWISE_STRICT_RESPONSES=1 pnpm
   --filter @stubwise/server exec vitest run <test delle rotte del task>
   src/api/public-contract.test.ts src/mcp-parity.test.ts` → PASS. Il test
   «in RISPOSTA: un campo dall'aria segreta…» di `mcp-parity` ora guarda
   anche queste risposte: un campo segnalato si aggiunge a `redact` della
   voce MCP, non a `INNOCENT_*`, salvo che sia davvero innocuo.
6. commit `feat(server): schemi di risposta di <area>`.

Uno schema nuovo NON tocca `packages/api-client` (i tipi restano quelli).

### Task 3: Rilasci e PR (`routes/release.ts`)

**Files:** Create `packages/shared/src/schemas/release-views.ts` (+ `.test.ts`); Modify `apps/server/src/routes/release.ts`. Test rotte: `src/routes/release.test.ts`, `src/routes/releases.test.ts`.

**Interfaces — Produces:** `releaseRowSchema` (≡ `ReleaseRow`), `releaseDetailSchema` (≡ `ReleaseDetail`), `releaseFixResultSchema` (≡ `ReleaseFixResult`), `openPullSchema` (≡ `OpenPull`), `prReleaseNotesSchema` (≡ `PrReleaseNotes`), tipi da `packages/shared/src/releases/views.ts`; per `analysis-only` lo schema del valore di `setPrAnalysisOnly`.

Rotte (8): `GET /api/projects/:projectId/releases` (`{ items: ReleaseRow[] }`), `GET /api/projects/:projectId/pulls` (`{ items: OpenPull[] }`), `POST|DELETE /api/repositories/:repositoryId/pulls/:prNumber/analysis-only`, `GET|PUT /api/repositories/:repositoryId/pulls/:prNumber/release-notes`, `GET /api/releases/:code`, `POST /api/releases/:code/fix` (`200` e `201`, stesso schema).

- [ ] Passi 1–6 della regola comune. In più, nel test delle rotte: `POST /api/releases/:code/fix` su una task già aperta → `200` con `existing: true` e il body intero uguale a quello di prima dello schema (stesso oggetto atteso del test esistente).

### Task 4: Support (`routes/support.ts`)

**Files:** Modify `apps/server/src/routes/support.ts`, `packages/shared/src/schemas/support.ts` (aggiunge `supportSearchListSchema = z.object({ items: z.array(supportSearchResultSchema) })`), `packages/api-client/src/endpoints/support.ts` (usa `supportSearchListSchema` al posto del suo `searchListSchema` locale). Test rotte: `src/routes/support.test.ts`, `src/routes/support-writes.test.ts`.

Schemi già esistenti, usati così come sono (sono quelli con cui l'app PARSA): `supportConversationListSchema`, `supportConversationSchema`, `supportCustomerPreviewSchema`, `supportOpenRequestResultSchema`.

Rotte (7): `GET /api/projects/:projectId/support/conversations`, `GET /api/support/search`, `GET /api/support/conversations/by-code/:code`, `…/:code/preview`, `POST …/:code/replies`, `POST …/:code/request`, `POST …/:code/not-concluded`.

- [ ] Passi 1, 3–6 della regola comune (la parità c'è già: l'app parsa con gli stessi schemi). Verifica anche `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/support.test.ts` se esiste, altrimenti `pnpm --filter @stubwise/api-client typecheck`.

### Task 5: Automazioni, definizioni (`routes/automations.ts`)

**Files:** Create `packages/shared/src/schemas/automation-views.ts` (+ `.test.ts`); Modify `apps/server/src/routes/automations.ts`. Test rotte: `src/routes/automations.test.ts`, `src/routes/automations-general.test.ts`, `src/routes/automations-test-claude.test.ts`.

**Interfaces — Produces:** schemi ≡ `AutomationRow`, `AutomationDetail`, `Automation`, `FlowIssue[]` (risposta di `check`), `SimulationExamplesView`, `AutomationTestEstimate`, `AutomationTestClaudeResult`, `SimulationClientProject`, `ProjectAutomationsView`, `AutomationOrigin` (tipi in `packages/shared/src/automations/views.ts` e `types.ts`). Il flusso e le altre strutture del motore (`AutomationFlow`, stato e traccia di un'esecuzione, `SimulationView`) con `opaque<T>("<Nome>")`: la parità dei tipi regge (l'output di `z.custom<T>` è `T`).

Rotte (18): `GET|POST /api/automations`, `GET|PATCH /api/automations/:code`, `PUT|DELETE /api/automations/:code/draft`, `POST …/:code/publish`, `…/activate`, `…/pause`, `…/duplicate`, `…/check`, `GET …/:code/examples`, `POST …/:code/test/estimate`, `POST …/:code/test/claude`, `GET …/:code/test/client-project`, `POST …/:code/tested`, `GET /api/projects/:projectId/automations`, `GET /api/automation-origin`.

- [ ] Passi 1–6 della regola comune. In più, in `automation-views.test.ts`: «il flusso è opaco nella spec» — `z.toJSONSchema(automationDetailSchema)` ha in `properties.flow` (o dove sta) `x-stubwise-opaque: "AutomationFlow"`.

### Task 6: Automazioni, esecuzioni (`routes/automations.ts`)

**Files:** Modify `packages/shared/src/schemas/automation-views.ts` (+ test), `apps/server/src/routes/automations.ts`. Test rotte: `src/routes/automations.test.ts`.

**Interfaces — Produces:** schemi ≡ `AutomationRunRow`, `AutomationRunDetail`, `AutomationDecision` (stato e traccia opachi come nel Task 5).

Rotte (9): `GET /api/automation-runs`, `POST /api/automations/:code/runs`, `GET /api/automations/:code/runs/:n`, `POST …/runs/:n/approve`, `…/reject`, `…/project`, `…/cancel`, `…/retry`, `…/skip`.

- [ ] Passi 1–6 della regola comune.

### Task 7: Sorgenti delle automazioni e collegamenti dei clienti (`routes/automation-sources.ts`)

**Files:** Create `packages/shared/src/schemas/automation-sources.ts` (+ `.test.ts`); Modify `apps/server/src/routes/automation-sources.ts`. Test rotte: `src/routes/automation-sources.test.ts`.

**Interfaces — Produces:** schemi ≡ `AutomationSourceView`, `AutomationSourceEvent`, `WebhookExamplePreview`, `ClientLinkView`, `ClientSuggestion`.

Rotte (10): `GET /api/automation-sources`, `PATCH /api/automation-sources/:id`, `POST …/:id/example/preview`, `PUT …/:id/example`, `PATCH …/:id/fields/:key`, `GET …/:id/events`, `GET /api/client-links`, `GET /api/client-links/suggestions`, `PUT|DELETE /api/client-links/:key`.

- [ ] Passi 1–6 della regola comune. Attenzione al passo 5: una sorgente webhook porta un segreto o un URL d'ingresso; se `mcp-parity` lo segnala, va in `redact` della voce.

### Task 8: File e rimandi, e chiusura dell'elenco

**Files:** Modify `apps/server/src/routes/drive-google.ts`, `apps/server/src/routes/repo-graph.ts`, `apps/server/src/routes/attachments.ts`, `apps/server/src/routes/avatars.ts`, e i file delle rotte sotto (trovali con `grep -rn "<url>" apps/server/src/routes`); `apps/server/src/api/public-contract.test.ts` (toglie `PENDING_RESPONSE_SCHEMA`).

Rotte (10): `GET /api/drive/files/:id/open` (`302: z.null()`), `GET /api/repositories/:id/graph/report` (`produces: ["text/markdown"]`, `FILE_BODY`), e quelle col tool `download_file` che `mcp-parity` non guardava: `GET /api/drive/files/:id/download`, `…/preview`, `GET /api/product-pages/:id/images/:imageId`, `GET /api/repositories/:id/graph/html`, `…/graph/json`, `GET /api/repositories/:repositoryId/docs/export`, `GET /api/users/:id/avatar`, `GET /api/attachments/:attachmentId/download`. Per ognuna: un `302` se fa `reply.redirect`, altrimenti `produces` coi MIME che manda e `200: FILE_BODY`. (`GET /api/attachments/:attachmentId/download` ha già `302: z.null()`: basta toglierla dall'elenco.)

- [ ] **Step 1:** dichiara le risposte; `STUBWISE_STRICT_RESPONSES=1 pnpm --filter @stubwise/server exec vitest run src/routes/drive-google.test.ts src/routes/repo-graph.test.ts src/routes/attachments.test.ts src/routes/drive.test.ts src/api/public-contract.test.ts` → PASS (i byte scaricati identici: i test esistenti li confrontano).
- [ ] **Step 2:** con l'elenco vuoto, elimina `PENDING_RESPONSE_SCHEMA` e la sua eccezione dal test; il test ora pretende lo schema da ogni rotta pubblica senza eccezioni → PASS.
- [ ] **Step 3: commit** `feat(server): risposte dichiarate per file e rimandi`.

### Task 9: Spec pubblica e deprecazioni

**Chi:** S. **Aspetta:** fetta 1 (può correre accanto ai Task 3–8).

**Files:**
- Create: `apps/server/src/api/deprecation.ts`, `apps/server/src/api/deprecation.test.ts`
- Create: `apps/server/src/api/public-openapi.ts`, `apps/server/src/api/public-openapi.test.ts`
- Modify: `apps/server/src/app.ts:734-743` (`transform` di swagger; `addHook("onSend", deprecationHeaders)`)
- Modify: `apps/server/src/api/public-contract.test.ts`

**Interfaces — Produces:**
- `interface DeprecationDates { since: string; sunset: string }`; `interface RouteDeprecation extends DeprecationDates { scope: "route" | "fields" }`; augmentation `FastifyContextConfig.deprecation?: RouteDeprecation` (in `deprecation.ts`, `declare module "fastify"`).
- `addMonthsUtc(date: string, months: number): string`.
- `routeDeprecation(d: RouteDeprecation): RouteDeprecation` — lancia `Error("deprecation: sunset <sunset> is less than 3 months after <since>")` se `sunset < addMonthsUtc(since, 3)` o se una data non è `YYYY-MM-DD`.
- `deprecatedField<T extends z.ZodType>(schema: T, d: DeprecationDates): T` → meta `{ deprecated: true, "x-deprecated-since", "x-sunset" }`.
- `deprecatedEnumValues<T extends z.ZodType>(schema: T, values: Record<string, DeprecationDates>): T` → meta `{ "x-deprecated-values": values }`.
- `becomesRequired<T extends z.ZodType>(schema: T, d: DeprecationDates): T` → meta `{ "x-becomes-required": true, "x-deprecated-since", "x-sunset" }`.
- `deprecationHeaders(request, reply, payload)`: hook `onSend`, scrive `Deprecation`/`Sunset` se `request.routeOptions.config.deprecation`.
- `type OpenApiDoc = { openapi: string; info: { title: string; version: string }; paths: Record<string, Record<string, unknown>>; components?: Record<string, unknown>; security?: unknown[]; tags?: unknown[] }`.
- `buildPublicOpenApi(full: OpenApiDoc): OpenApiDoc` — tiene solo le operazioni con `x-stubwise-public`, toglie il marcatore, toglie i path vuoti, `info = { title: "Stubwise public API", version: "1" }`, `components.securitySchemes.bearer = { type: "http", scheme: "bearer", description: "API key (stw_key_…) or personal access token (stw_pat_…)" }`, `security: [{ bearer: [] }]`.
- `canonicalJson(value: unknown): string` — chiavi ordinate ricorsivamente, rientro di 2, `\n` finale (gli array restano nel loro ordine).
- Nel `transform` di `app.ts`: se `isPublicRoute(route.config)` → `schema["x-stubwise-public"] = true` e `schema.tags = [<prefisso di config.mcp.action prima del punto>]`; se `route.config.deprecation?.scope === "route"` → `deprecated: true`, `x-deprecated-since`, `x-sunset`.

- [ ] **Step 1: test** `deprecation.test.ts`:
  - `addMonthsUtc("2026-11-30", 3)` → `"2027-02-28"`; `addMonthsUtc("2026-12-07", 3)` → `"2027-03-07"`;
  - `routeDeprecation({ since: "2026-12-07", sunset: "2027-03-06", scope: "route" })` lancia; con `"2027-03-07"` no;
  - una rotta con `config.deprecation = { since: "2026-12-07", sunset: "2027-03-07", scope: "route" }` risponde con `deprecation: "@1796601600"` e `sunset: "Sun, 07 Mar 2027 00:00:00 GMT"`, e la sua operazione nella spec ha `deprecated: true`, `x-sunset: "2027-03-07"`; una rotta senza → nessuno dei due header;
  - `deprecatedField`, `deprecatedEnumValues`, `becomesRequired`: `z.toJSONSchema` riporta le chiavi della meta.
- [ ] **Step 2: test** `public-openapi.test.ts`:
  - su un documento di prova con due operazioni (una marcata), `buildPublicOpenApi` tiene solo quella, senza `x-stubwise-public`, e aggiunge `securitySchemes.bearer` e `security`;
  - sull'app vera: `paths["/api/tasks"].get` c'è con `tags: ["tasks"]`, `paths["/api/me/follows"]` no, nessuna operazione contiene `x-stubwise-public`;
  - `canonicalJson({ b: 1, a: [2, 1] })` === `'{\n  "a": [\n    2,\n    1\n  ],\n  "b": 1\n}\n'`.
- [ ] **Step 3: test** in `public-contract.test.ts`: «una rotta pubblica il cui schema porta x-sunset dichiara config.deprecation con il sunset più vicino» — per ogni operazione pubblica, il minimo fra gli `x-sunset` dei suoi schemi (parametri, body, risposte, `x-deprecated-values`) deve uguagliare `config.deprecation.sunset`; elenco atteso `[]`. E: «ogni config.deprecation passa routeDeprecation».
- [ ] **Step 4:** `pnpm --filter @stubwise/server exec vitest run src/api/deprecation.test.ts src/api/public-openapi.test.ts src/api/public-contract.test.ts src/openapi.test.ts src/mcp-parity.test.ts` → FAIL, poi implementa → PASS.
- [ ] **Step 5: commit** `feat(server): spec pubblica e deprecazioni`.

### Task 10: Diff del contratto (modulo puro)

**Chi:** S. **Aspetta:** Task 9 (tipi e marcatori).

**Files:** Create `apps/server/src/api/contract-diff.ts`, `apps/server/src/api/contract-diff.test.ts`.

**Interfaces — Produces:**
- `type ChangeKind = "added" | "deprecated" | "removed" | "now_required" | "no_longer_required" | "type_changed"`.
- `interface ContractChange { kind: ChangeKind; breaking: boolean; where: string; sunset?: string }` — `where` canonico: `GET /api/tasks/{}` · `GET /api/tasks/{} param:query:projectIds` · `PATCH /api/tasks/{} request:priority` · `GET /api/tasks 200:items[].client.id` · `GET /api/tasks 200:items[].status=enum:"done"`. Per una rottura, `sunset` è quello del marcatore nella spec PRIMA (sul nodo o su un antenato); per una deprecazione nuova, quello nuovo.
- `diffContracts(before: OpenApiDoc, after: OpenApiDoc): ContractChange[]` — ordinato per `where`; ignora `description`, `summary`, `tags`, `example(s)`.
- `breakingViolations(changes: ContractChange[], today: string): ContractChange[]` — le `breaking` senza `sunset` o con `sunset > today`.
- `deprecationViolations(changes: ContractChange[], today: string): ContractChange[]` — le `deprecated` con `sunset < addMonthsUtc(today, 3)`.
- `interface ChangelogEntry { date: string; changes: { kind: ChangeKind; where: string; sunset?: string }[]; note?: string }`.
- `changelogEntry(changes: ContractChange[], today: string): ChangelogEntry | null` (null se vuoto).
- `uncoveredChanges(entries: ChangelogEntry[], changes: ContractChange[]): string[]` — i `where` non presenti in nessuna voce.

Regole del diff (quelle che il test fissa):
- identità di un'operazione: metodo + percorso con i parametri resi `{}`;
- rottura: operazione, parametro, campo (richiesta o risposta), valore di enum tolti; campo o parametro di richiesta che entra in `required` (anche se nuovo); campo di risposta che esce da `required`; tipo cambiato in modo stretto (richiesta: il nuovo insieme di `type` non contiene il vecchio; risposta: il nuovo non è contenuto nel vecchio);
- un'unione (`anyOf`/`oneOf`) si confronta sull'unione dei rami: proprietà e valori di enum/`const` di tutti i rami insieme (limite dichiarato nell'invariante);
- un nodo con `x-stubwise-opaque` non si apre;
- si riporta solo la rottura più in alto (operazione tolta: non i suoi campi);
- additivo: operazione, parametro o campo opzionale nuovo, campo di risposta nuovo, valore di enum nuovo; un marcatore `x-sunset` nuovo → `deprecated`.

- [ ] **Step 1: test** `contract-diff.test.ts`, ognuno con due mini-documenti:
  - «campo di risposta tolto senza marcatore → breaking, violazione»;
  - «campo tolto con x-sunset 2027-03-07 nella base: violazione il 2027-03-06, nessuna il 2027-03-07»;
  - «operazione deprecata: togliere un suo campo prima del sunset è violazione, dopo no» (marcatore sull'antenato);
  - «valore di enum tolto in una risposta → removed breaking; aggiunto → added non breaking»;
  - «valore deprecato con x-deprecated-values scaduto → nessuna violazione»;
  - «campo di richiesta nuovo obbligatorio → now_required breaking»; «campo opzionale nuovo → added»;
  - «parametro query che diventa obbligatorio → now_required»;
  - «rinomina di un parametro di percorso (/x/{id} → /x/{ticketId}) → nessun cambio»;
  - «tipo di risposta da string a [string,null] → type_changed breaking; in richiesta → nessuna violazione»;
  - «un campo dentro un nodo opaco non produce cambi»;
  - «deprecazione nuova con sunset a oggi + 2 mesi → deprecationViolations ne riporta una; a oggi + 3 mesi nessuna» (Review Focus 3);
  - «changelogEntry su nessun cambio → null; uncoveredChanges trova il where mancante».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/api/contract-diff.test.ts` → FAIL.
- [ ] **Step 3: implementa** le funzioni sopra in `contract-diff.ts` (nessun import da Fastify né dal DB).
- [ ] **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(server): diff del contratto dell'API pubblica`.

### Task 11: Copia congelata, script e passo di CI

**Chi:** S. **Aspetta:** Task 8, 9, 10.

**Files:**
- Create: `apps/server/scripts/api-contract.ts`, `apps/server/scripts/api-contract.test.ts`
- Create: `docs/api/openapi-public.json`, `docs/api/changes.json` (generati)
- Modify: `apps/server/package.json` (script), `package.json` (radice, alias), `apps/server/tsconfig.scripts-build.json` (`exclude` += `scripts/api-contract.ts`, stesso motivo di `route-callers.ts`: importa `../src/app.js`), `.github/workflows/ci.yml` (job `check`), `.gitattributes` (`docs/api/openapi-public.json linguist-generated=true`)

**Interfaces — Produces:**
- `runContract(opts: { mode: "check" | "update"; repo: string; generated: OpenApiDoc; base?: { snapshot: OpenApiDoc | null; changes: ChangelogEntry[] }; today: string }): { ok: boolean; messages: string[]; write?: { snapshot: string; changes: string } }` — puro sui suoi input (i file li legge e scrive la CLI).
- CLI: `tsx scripts/api-contract.ts --check [--base <git-ref>] [--today YYYY-MM-DD]` e `--update [--today …]`. `generated` = `buildPublicOpenApi(app.swagger())` di `buildApp()` senza db. La base si legge con `git show <ref>:docs/api/openapi-public.json` (e `changes.json`); file assente nella base → i controlli sulla base si saltano con una riga nel log.
- Script: `apps/server/package.json` `"api:check": "tsx scripts/api-contract.ts --check"`, `"api:snapshot": "tsx scripts/api-contract.ts --update"`; radice `"api:snapshot": "pnpm --filter @stubwise/server api:snapshot"`.

Comportamento:
- `--update`: diff(copia committata → generata); se `breakingViolations` o `deprecationViolations` non sono vuote → esce 1 con l'elenco e non scrive; altrimenti scrive la copia (`canonicalJson`) e, se ci sono cambi, appende `changelogEntry` a `changes.json` (con `note` vuota da riempire a mano). Copia assente → la crea, con la voce `{ date, changes: [], note: "First public API contract." }`.
- `--check`: (a) copia committata ≠ generata → esce 1: se il diff ha violazioni le elenca, altrimenti «run `pnpm api:snapshot` and commit docs/api»; un cambio solo testuale (descrizioni) dice lo stesso; (b) con `--base`: `breakingViolations(diff(base → committata), today)` e `deprecationViolations` vuote, e `uncoveredChanges(voci nuove rispetto alla base, diff)` vuoto.

- [ ] **Step 1: test** `api-contract.test.ts` su `runContract` con documenti di prova:
  - «update aggiunge un campo: scrive la copia e una voce con added»;
  - «update rifiuta un campo tolto senza marcatore, non scrive nulla»;
  - «check: copia uguale alla generata → ok»; «diversa ma additiva → ko con l'istruzione api:snapshot»;
  - «check con base: copia ritoccata a mano che toglie un campo (generata = committata) → ko» (Review Focus 4);
  - «check con base: marcatore aggiunto e campo tolto nella stessa PR → ko»;
  - «check con base: cambio additivo senza voce nuova in changes.json → ko con il where scoperto»;
  - «base senza copia → i controlli sulla base si saltano».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run scripts/api-contract.test.ts` → FAIL; implementa → PASS (la `vitest.config` del server prende anche `scripts/*.test.ts`, come `scripts/route-callers.test.ts`).
- [ ] **Step 3: genera la copia:** `pnpm --filter "@stubwise/server^..." --filter "!@stubwise/agent" build` (le dipendenze: il server gira dai sorgenti con tsx), poi `pnpm api:snapshot --today 2026-12-07` (la data del giorno) → crea i due file; `pnpm --filter @stubwise/server api:check` → esce 0. Controlla a mano: nessun path `/api/me/`, `/api/inbox`, `/api/chat`; presenti `/api/tasks`, `/api/projects/{projectId}/releases`.
- [ ] **Step 4: CI**, job `check`, subito dopo «Typecheck»:
  ```yaml
  # Il contratto dell'API pubblica (docs/invariants/public-api.md): la copia
  # congelata è uguale alla spec generata, e base → PR è solo additivo o
  # rompe ciò che era deprecato con sunset passato.
  - name: Contratto dell'API pubblica
    env:
      EVENT: ${{ github.event_name }}
      BASE_SHA: ${{ github.event.pull_request.base.sha }}
    run: |
      if [ "$EVENT" = "pull_request" ]; then BASE="$BASE_SHA"; else BASE="HEAD^"; fi
      pnpm --filter @stubwise/server exec tsx scripts/api-contract.ts --check --base "$BASE"
  ```
  (`fetch-depth: 0` c'è già nel job; il build completo pure.)
- [ ] **Step 5:** prova la CI in locale: `pnpm --filter @stubwise/server exec tsx scripts/api-contract.ts --check --base HEAD` → exit 0; togli a mano un campo dalla copia → exit 1; ripristina.
- [ ] **Step 6: commit** `feat(ci): copia congelata dell'API pubblica e controllo di compatibilità` coi file sopra.

### Task 12: La sezione «API» della guida

**Chi:** S. **Aspetta:** Task 1, 11.

**Files:**
- Modify: `apps/docs/scripts/gen-openapi.ts` (non importa più il server: copia `docs/api/openapi-public.json` → `apps/docs/src/generated/openapi-public.json` e `apps/docs/public/openapi.json`, `docs/api/changes.json` → `apps/docs/src/generated/api-changes.json`; fallisce con un messaggio se mancano), `apps/docs/package.json` (via la devDependency `@stubwise/server`; `pnpm install` aggiorna il lockfile), `.gitignore` (via `apps/docs/src/openapi.json`, dentro `apps/docs/src/generated/` e `apps/docs/public/openapi.json`)
- Modify: `apps/docs/astro.config.mjs` (`starlightOpenAPI([{ base: "api/reference", label: "Reference", schema: "./src/generated/openapi-public.json" }])`; `exclude` del links validator `"/docs/api/reference/**"`; gruppo di sidebar «API» con le pagine sotto e `...openAPISidebarGroups`, tolto da «Reference»)
- Modify: `Dockerfile.caddy` (via `COPY apps/server apps/server` e `RUN pnpm --filter "@stubwise/server^..." --filter "!@stubwise/agent" build`, con i loro commenti; `COPY docs/api docs/api` prima di `RUN pnpm --filter @stubwise/docs build`; il manifest `apps/server/package.json` del layer d'install RESTA). Commento accanto: la guida documenta la copia congelata, non il codice.
- Delete: `apps/docs/src/content/docs/reference/api.md` (il contenuto ancora vero passa in `api/index.md`); Modify i link a `/docs/reference/api/` in `app/preferences.md:94` e `sdk/api-tickets.md:60` → `/docs/api/`.
- Create in `apps/docs/src/content/docs/api/`: `index.md`, `keys.md`, `compatibility.md`, `errors.md`, `examples.md`, `changelog.mdx`.

Contenuto (inglese; ogni percorso, campo e codice copiato dalla copia congelata o dal codice, non a memoria):
- `index.md` «Stubwise API»: cosa è pubblico (le rotte su dati di progetto e istanza; quelle personali — `/api/me/*`, posta e calendario, inbox, preferenze, chat, conversazioni con Claude — no); base URL = l'istanza; `Authorization: Bearer stw_key_…` (o `stw_pat_…`, che agisce come la persona); solo da server, niente CORS; la spec scaricabile su `/guide/openapi.json` per generare un client; una chiave su una rotta non pubblica → `403 api_key_not_allowed`.
- `keys.md`: dove si crea (Impostazioni → API keys dell'istanza; impostazioni del progetto → API keys), perimetro (progetti scelti o tutti, ruolo di progetto, ruolo d'istanza separato), segreto mostrato una volta, scadenza, rigenera, revoca, storia «key <nome>»; tetto 600 richieste/minuto per chiave, modificabile, `429` `rate_limited` con `Retry-After`.
- `compatibility.md`: la regola additiva (campi nuovi opzionali in richiesta, campi e valori di enum nuovi in risposta: **tollerarli**); deprecazione: `deprecated` nella spec, header `Deprecation`/`Sunset` (con un esempio reale di valori), annuncio nel changelog, rimozione non prima di 3 mesi; i campi opachi (`x-stubwise-opaque`) fuori dalla promessa; il controllo in CI.
- `errors.md`: ogni errore `{ code, message }` (`message` in inglese, NON stabile; `code` stabile); possono esserci campi in più (`statusCode`, `error`, e per alcune rotte altri); validazione `400 FST_ERR_VALIDATION` col `message` `body/<campo> …`; i codici generici di Task 1 (`route_not_found`, `internal_error`, `rate_limited`, …); `404 not_found` anche per ciò che esiste ma non si vede.
- `examples.md` (curl + forma della risposta presa dalla copia): elencare le task di un progetto (`GET /api/tasks?projectIds=<id>`), aggiornarne una (`PATCH /api/tasks/{ticketId}` con `statusId`, `plannedWeek`); leggere la documentazione (`GET /api/projects/{projectId}/docs/spaces`, `GET /api/repositories/{repositoryId}/docs/tree`, `GET /api/repositories/{repositoryId}/docs/pages/{slug}`, e le pagine di prodotto con `GET /api/projects/{projectId}/product`); leggere i rilasci (`GET /api/projects/{projectId}/releases`, `GET /api/releases/{code}`).
- `changelog.mdx`: `import changes from "../../../generated/api-changes.json"`; voci dalla più recente, per ognuna la data, la `note` se c'è, e i cambi raggruppati in Added / Deprecated (con la data di sunset) / Removed.

- [ ] **Step 1:** `pnpm --filter "@stubwise/docs..." build` → la build passa (links validator compreso) e `apps/docs/dist/api/reference/` esiste; `grep -rl "/api/me/follows" apps/docs/dist` → nessun risultato; `apps/docs/dist/openapi.json` esiste.
- [ ] **Step 2:** `node --test scripts/dockerfiles.test.mjs` e `node --test scripts/caddy-csp.test.mjs` → PASS. Se Docker è disponibile: `docker build -f Dockerfile.caddy .` → OK, poi ferma ciò che hai acceso.
- [ ] **Step 3: commit** `docs(guide): sezione API, riferimento dalla copia congelata` coi file sopra (lockfile compreso).

### Task 13: Invariante, indice in CLAUDE.md, deploy-log, rimandi

**Chi:** S. **Aspetta:** Task 1–12.

**Files:**
- Create: `docs/invariants/public-api.md`
- Modify: `CLAUDE.md` (sezione «Invarianti e trappole», una voce nell'elenco puntato dei file d'area; sezione «Deploy (prod)», una riga nell'indice delle voci)
- Modify: `docs/operations/deploy-log.md` (voce nuova in fondo)
- Modify: `docs/plans/integrazione-registro-rimandi.md` (il flusso delle automazioni opaco)

- [ ] **Step 1: invariante** `docs/invariants/public-api.md`, intestazione come `project-clients.md` (design, piano, file). Sezioni (i titoli sono le righe dell'indice):
  - «La superficie pubblica la decide `isPublicRoute`, e ogni sua rotta ha uno schema di risposta» (`public-contract.test.ts`; file con `produces` + `FILE_BODY`, rimandi `302`; parti opache solo con `opaque()`).
  - «Solo cambi additivi; si rompe solo ciò che era deprecato con sunset passato» (marcatori, 3 mesi contati da oggi, il controllo sulla base, i limiti: unioni confrontate sui rami insieme, l'interno degli opachi).
  - «La copia congelata si aggiorna SOLO con `pnpm api:snapshot`, e l'elenco delle modifiche nasce con lei» (mai a mano: il controllo sulla base la confronta con `main`; la `note` è l'unica parte scritta a mano).
  - «Uno schema di risposta nuovo filtra: si scrive dal tipo del servizio e si prova con `STUBWISE_STRICT_RESPONSES=1`».
  - «Ogni errore ha `code` e `message`; `FST_ERR_VALIDATION` non si rinomina» (l'app lo legge).
  - «Deprecare un campo vuol dire dichiarare `config.deprecation` sulle rotte che lo portano».
- [ ] **Step 2: CLAUDE.md**, nell'elenco delle invarianti d'area:
  ```markdown
  - **API pubblica: compatibilità → `docs/invariants/public-api.md`** (<data del merge>):
    - La superficie pubblica la decide `isPublicRoute`, e ogni sua rotta ha uno schema di risposta.
    - Solo cambi additivi; si rompe solo ciò che era deprecato con sunset passato.
    - La copia congelata si aggiorna SOLO con `pnpm api:snapshot`, e l'elenco delle modifiche nasce con lei.
    - Uno schema di risposta nuovo filtra: si scrive dal tipo del servizio e si prova con `STUBWISE_STRICT_RESPONSES=1`.
    - Ogni errore ha `code` e `message`; `FST_ERR_VALIDATION` non si rinomina.
    - Deprecare un campo vuol dire dichiarare `config.deprecation` sulle rotte che lo portano.
  ```
  e nell'indice del deploy-log: `- «API pubbliche, fetta 2: compatibilità e guida» (<data>)`.
- [ ] **Step 3: deploy-log**, voce «API pubbliche, fetta 2: compatibilità e guida»: ramo; DOPO la fetta 1. Nessuna migrazione, nessuna env (`STUBWISE_STRICT_RESPONSES` è solo dei test: MAI in `.env`). Nessun changeset (l'MCP non cambia). **Ordine**: `server` (gli schemi di risposta, i codici d'errore), poi `caddy` (la guida). Controllo: `curl -s <istanza>/api/nope` → `{"code":"route_not_found",…}`; `docker exec stubwise-caddy-1 sh -c 'grep -rl "api_key_not_allowed" /srv/docs'` → trova la pagina. Nessun annuncio ai colleghi prima della fetta 3. **Rollback**: `server` e `caddy` scendono ognuno da solo, senza pulizie: il server di prima risponde senza i codici nuovi e senza filtrare le risposte; la guida di prima torna al riferimento intero.
- [ ] **Step 4: rimando** nel registro: «descrivere `AutomationFlow` e lo stato di un'esecuzione nella spec pubblica (oggi `x-stubwise-opaque`)».
- [ ] **Step 5: verifica finale**, in catena con l'output su file: `pnpm lint && pnpm -r typecheck && pnpm --filter @stubwise/server exec tsx scripts/api-contract.ts --check --base origin/main` → tutto verde.
- [ ] **Step 6: commit** `docs: invariante dell'API pubblica, deploy-log e indice` coi quattro file.
