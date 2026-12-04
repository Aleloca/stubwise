# Fetta 4 — L'accesso al portale: magic link e sessioni: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** sul dominio del portale il cliente scrive la sua email, riceve
un link valido 15 minuti e una volta sola, lo apre e ottiene una sessione di
30 giorni legata a quell'host; con più clienti sceglie la cartella. La pagina
dopo l'accesso è vuota («la tua cartella» arriva con la fetta 5).

**Architettura:** due tabelle proprie (`portal_login_tokens`,
`portal_sessions`), mai `sessions`; un `kind` nuovo di `config.access`,
`portal`, con elenco chiuso nel test del registro; le rotte sotto
`/portal-api`, che ricavano il progetto dall'HOST con `portalProjectForHost`
(fetta 3); un bundle a sé nel renderer, `portal`, sul modello della pagina
della cassaforte (`vite.vault.config.ts`, `vaultPage/`).

**Spec:** design §4 «Accesso con magic link», «Revoca», «Vincoli» (registro
delle rotte, porte, email transazionali, isolamento delle sessioni).
Indice: `docs/plans/2026-12-04-portale-clienti-piano.md`.

## Vincoli di questa fetta

- **Eccezione approvata a `second-factor.md`**: `POST /portal-api/auth/verify`
  è una porta (`credentialDoor: true`) che NON passa dal secondo fattore: il
  link via email È il fattore, e la sessione apre solo una cartella. Va
  scritta nell'invariante, nell'elenco chiuso delle porte e nel docblock della
  rotta.
- `RouteAccess` guadagna `{ kind: "portal"; session: "none" | "required" }`.
  Per entrambe, nell'hook globale e PRIMA di tutto: l'host deve essere un
  portale attivo (`portalProjectForHost`), altrimenti 404 `not_found`; un
  header `Authorization` → 401 `portal_only` (un PAT non entra mai nel
  portale); una scrittura cross-origin (`isCrossOriginWrite`) → 403
  `cross_origin`. Con `required`: cookie `stubwise_portal` valido, della
  stessa `project_id` dell'host, non scaduto, e l'email ANCORA autorizzata
  (vedi sotto), altrimenti 401 `portal_session_required` e il cookie si
  cancella. Le rotte interne non leggono mai `stubwise_portal` (`requireAuth`
  legge solo `stubwise_session`): un test lo fissa.
- L'esclusione MCP `portal` è IMPLICITA (`impliedMcpExclusion` con
  `accessKind === "portal"`), come `login`: una rotta del portale con
  un'`action` fa fallire `mcp-parity.test.ts`.
- **Autorizzazione in UN posto**: `authorizedClientsFor(db, projectId,
  email)` = i clienti VIVI del progetto con un accesso `email` uguale
  all'email normalizzata o un accesso `domain` uguale al suo dominio. La usano
  la richiesta del link, la verifica e OGNI richiesta con sessione (revoca a
  lettura: togliere un accesso, archiviare il cliente, togliere il dominio
  chiude subito, senza riscrivere righe).
- **Risposta sempre identica** alla richiesta del link: 202 `{ ok: true }`
  per email autorizzata, non autorizzata, malformata ma entro 320 caratteri,
  oltre il tetto per email, SMTP spento o in errore. L'invio della mail
  avviene DOPO aver risposto (`setImmediate`/coda in memoria), così anche i
  tempi non distinguono i casi; un errore SMTP va nel log senza l'email in
  chiaro (solo l'hash corto).
- Tetti: per IP, il limiter CONDIVISO delle credenziali (`credentialsRateLimit`,
  stesso handler di `/login`: un solo contenitore); per email, al più 5 link
  emessi l'ora per `(project_id, email)`, contati in `portal_login_tokens`.
- Il link: `https://<host>/#/verify?t=<token>` — il token nel FRAMMENTO, che
  non arriva al server né a un `Referer`, e si consuma SOLO con la POST della
  pagina: uno scanner di posta che apre il link non lo brucia. Token 32 byte
  casuali, base64url; si salva `sha256`. Vale 15 minuti, una volta
  (`UPDATE … SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL
  AND expires_at > now() AND project_id = <dell'host> RETURNING`), solo
  sull'host che l'ha emesso. Ogni fallimento è lo STESSO 400 `link_invalid`.
- Sessione: id casuale nel cookie firmato (`stubwise_portal`, `httpOnly`,
  `Secure`, `SameSite=Lax`, `path=/`, SENZA `domain` = host-only, `maxAge` 30
  giorni); in tabella solo `sha256` dell'id. Durata fissa 30 giorni dalla
  creazione (non scorrevole). `last_seen_at` aggiornato al più ogni 5 minuti.
- Testo della mail (soggetto e corpo) da template i18n in `en` e `it`, nella
  lingua `portal_language` del progetto; testo semplice; NON nomina il
  progetto né il team: «Ecco il link per entrare nella tua cartella su
  <host>. Vale 15 minuti e si usa una volta sola.» + il link + «Se non l'hai
  chiesto tu, ignora questa email.».
- Pulizia: il timer orario del server (`runStorageHygiene`, un try a sé)
  cancella token più vecchi di 24 ore e sessioni scadute.
- Il bundle del portale NON importa niente dell'app (router, `@backend/*`,
  `data/`, seme, `queries`): elenco chiuso di import in
  `portalPage/architecture.test.ts`, e `check-no-seed` + un controllo di
  marcatori (`check-vault-target.mjs` con target `portal`) sul `dist-portal`.

## Review Focus

1. Un link aperto due volte, o dopo 15 minuti, o su un altro portale: lo
   stesso 400 `link_invalid`, nessuna sessione. Test in Task 3.
2. Due POST di verifica concorrenti con lo stesso token: una sola sessione.
   Test in Task 3.
3. Un'email autorizzata solo per dominio (`mario@acme.it` con accesso
   `acme.it`), poi il dominio tolto: la richiesta successiva della sessione è
   401 e il cookie cancellato. Test in Task 3.
4. Un PAT (`Authorization: Bearer stw_pat_…`) o un cookie `stubwise_session`
   valido su `/portal-api/session`: 401, mai una risposta col contenuto.
   Il cookie `stubwise_portal` valido su `/api/auth/me`: 401. Test in Task 3.
5. La richiesta del link per un'email sconosciuta, per una autorizzata e per
   una oltre il tetto: stesso codice, stesso corpo, e nessuna mail nei due
   casi negativi. Test in Task 3.

---

### Task 1: Contratto

**Chi:** S. **Aspetta:** fetta 3 in `main`. **Sblocca:** R (Task 5).

**Files:** Create `packages/shared/src/schemas/portal.ts`, `packages/shared/src/schemas/portal.test.ts`, `packages/api-client/src/portal.ts`, `packages/api-client/src/portal.test.ts`; Modify `packages/shared/src/index.ts`, `packages/api-client/src/index.ts`.

**Interfaces — Produces:**
- `portalMetaSchema` = `{ language: "en"|"it" }`.
- `portalRequestLinkBodySchema` = `{ email: string (trim, max 320) }`; `portalRequestLinkResultSchema` = `{ ok: z.literal(true) }`.
- `portalVerifyBodySchema` = `{ token: string (max 100) }`.
- `portalSessionSchema` = `{ email, language, clients: { id, name }[], selectedClientId: uuid|null }`.
- `portalSelectClientBodySchema` = `{ clientId: uuid }`.
- `createPortalClient({ fetch?, baseUrl? = "" })` (`credentials: "same-origin"`, nessun bearer), con `meta()`, `requestLink(email)`, `verify(token)`, `session()`, `selectClient(clientId)`, `logout()`; errori come `PortalApiError { status, code }`. NON entra in `createEndpoints`: l'app interna non lo porta e il bundle del portale non porta il client interno.

- [ ] **Step 1: test** `portal.test.ts` (shared): una sessione senza `selectedClientId` → errore (è obbligatorio, il server lo manda sempre); un'email di 321 caratteri rifiutata. `portal.test.ts` (api-client): ogni metodo chiama `/portal-api/…` col metodo giusto, senza header `Authorization`; un 401 diventa `PortalApiError` con `code`.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/schemas/portal.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** build di shared; `src/schemas/portal.test.ts`, `src/schemas/load-isolated.test.ts`, e `pnpm --filter @stubwise/api-client exec vitest run src/portal.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto dell'accesso al portale`.

### Task 2: Migrazione 0260

**Chi:** S. **Aspetta:** niente.

**Files:** Create `packages/db/drizzle/0260_portal_sessions.sql`, `packages/db/src/migration-0260.test.ts`; Modify `packages/db/src/schema.ts`, `packages/db/drizzle/meta/_journal.json`.

**Interfaces — Produces:**
- `portal_login_tokens`: `id`, `project_id` → projects cascade, `email` (normalizzata), `token_hash` UNIQUE, `created_at`, `expires_at`, `used_at`; indice `(project_id, email, created_at)`.
- `portal_sessions`: `id`, `session_hash` UNIQUE, `project_id` → projects cascade, `email`, `selected_client_id` → project_clients set null, `created_at`, `expires_at`, `last_seen_at`; indice `(expires_at)`.

- [ ] **Step 1: test:** hash doppio → violazione; cancellare il progetto porta via token e sessioni; archiviare (non cancellare) un cliente non tocca la sessione.
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0260.test.ts` → FAIL.
- [ ] **Step 3:** migrazione. **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(db): token e sessioni del portale (0260)`.

### Task 3: Il `kind` portal, le rotte di accesso, il magic link

**Chi:** S. **Aspetta:** Task 1, 2.

**Files:**
- Create: `apps/server/src/portal/authorization.ts`, `apps/server/src/portal/session.ts`, `apps/server/src/portal/links.ts`, `apps/server/src/routes/portal-auth.ts`, `apps/server/src/routes/portal-auth.test.ts`, `apps/server/src/portal/access.test.ts`
- Modify: `apps/server/src/auth/access.ts` (`RouteAccess`, `accessPreHandler` caso `portal`, `FastifyRequest.portal`), `apps/server/src/mcp/route-mcp.ts` (`ImpliedMcpExclusion` + `portal`), `apps/server/src/routes/auth.ts` e `apps/server/src/app.ts` (il limiter delle credenziali creato UNA volta da un plugin radice che registra sia `authRoutes` con prefisso `/api/auth` sia `portalAuthRoutes` con prefisso `/portal-api`, passando lo stesso handler; il commento di `credentialsRateLimit` resta vero), `apps/server/src/storage/hygiene.ts` (pulizia di token e sessioni), `apps/server/src/mail/transport.ts` (docblock: due usi), `packages/i18n/src/catalog.ts` (`portal.magicLink.subject`, `portal.magicLink.body` in `en` e `it`)
- Test: `apps/server/src/auth/route-access.test.ts` (nuovo `it`: «le rotte portal sono ESATTAMENTE queste», e la porta nuova nell'elenco delle porte), `apps/server/src/mcp-parity.test.ts`, `apps/server/src/routes/auth-rate-limit-guard.test.ts`

**Interfaces — Produces (consumate dalla fetta 5):**
- `authorizedClientsFor(db, projectId, email): Promise<{ id: string; name: string; rootFolderId: string }[]>`.
- `request.portal: { projectId; sessionId; email; clientId: string|null; rootFolderId: string|null; language }` valorizzato dall'hook per `session: "required"`. Se il cliente scelto non è più autorizzato ma un altro sì: `clientId` null (la UI richiede la scelta); se nessuno: 401.
- `issuePortalLink(db, mail, { projectId, host, email, language })`, `consumePortalLink(db, { projectId, token }): Promise<{ email } | null>`, `createPortalSession(db, reply, { projectId, email, selectedClientId })`, `PORTAL_SESSION_COOKIE = "stubwise_portal"`, `PORTAL_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000`, `PORTAL_LINK_TTL_MS = 15 * 60 * 1000`, `PORTAL_LINKS_PER_EMAIL_HOUR = 5`.
- Rotte (`/portal-api`, nessuna `mcp`: esclusione implicita):

| Rotta | access | Note |
|---|---|---|
| `GET /portal-api/meta` | `portal`, `none` | `{ language }` |
| `POST /portal-api/auth/request-link` | `portal`, `none` | `onRequest: credentialsRateLimit`; 202 sempre |
| `POST /portal-api/auth/verify` | `portal`, `none`, `credentialDoor: true` | `onRequest: credentialsRateLimit`; imposta il cookie; un solo cliente → già scelto |
| `GET /portal-api/session` | `portal`, `required` | `portalSessionSchema` |
| `POST /portal-api/session/client` | `portal`, `required` | 404 se il cliente non è fra gli autorizzati |
| `POST /portal-api/auth/logout` | `portal`, `required` | cancella riga e cookie |

- [ ] **Step 1: test** in `portal-auth.test.ts` (host simulato con `headers: { host: "drive.acme.example" }`, `mailTransport` finto che raccoglie i messaggi): i cinque casi del Review Focus; «il link manda UNA mail con l'host e il frammento `#/verify?t=`, nella lingua del progetto, senza il nome del progetto»; «la sesta richiesta in un'ora per la stessa email non manda mail e risponde 202»; «email in due clienti: `verify` dà `selectedClientId: null` e due clienti; `session/client` ne sceglie uno; un id di un cliente non autorizzato → 404»; «un host che non è un portale → 404 su `meta`»; «il progetto archiviato → 404 e la sessione esistente → 404»; «`logout` e poi `session` → 401». In `portal/access.test.ts`: una rotta finta `portal` + `required` registrata in un'app di test con un cookie di un ALTRO progetto → 401. In `route-access.test.ts`: l'elenco chiuso delle rotte `portal` (le sei sopra) e `POST /portal-api/auth/verify` fra le porte.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/portal-auth.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** `src/routes/portal-auth.test.ts src/portal/access.test.ts src/auth/route-access.test.ts src/mcp-parity.test.ts src/routes/auth-rate-limit-guard.test.ts src/routes/auth.test.ts src/auth/session.test.ts` → PASS (ribuilda `packages/i18n` prima).
- [ ] **Step 5: commit** `feat(server): accesso al portale con magic link`.

### Task 4: Caddy e immagine — servire il bundle del portale

**Chi:** S. **Aspetta:** Task 5 (gli script di build del bundle).

**Files:** Modify `caddy.d/portal.caddy.example` (al posto di `handle { respond 404 }`: `handle /assets/* { root * /srv/portal; file_server }`, `handle / { root * /srv/portal; rewrite * /portal.html; file_server }` con la CSP `PORTAL_PAGE_CSP` e `Cache-Control: no-store` sul documento, `handle { respond 404 }` in fondo), `scripts/caddy-csp.mjs` (`PORTAL_PAGE_CSP`, opzione `--portal <dir>` che rifiuta script inline), `scripts/caddy-csp.test.mjs`, `scripts/caddy-portal.test.mjs`, `Dockerfile.caddy` (dopo `check:seed:web`: `pnpm --filter @stubwise/desktop check:portal`; runtime `COPY --from=static-build /repo/apps/desktop/dist-portal /srv/portal`).

`PORTAL_PAGE_CSP` = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`.

- [ ] **Step 1: test** `caddy-portal.test.mjs`: il sito del portale serve SOLO `/portal-api/*`, `/assets/*` e `/`; tutto il resto è `respond 404`; la CSP è `PORTAL_PAGE_CSP`. `caddy-csp.test.mjs`: la stringa del Caddyfile coincide con la costante.
- [ ] **Step 2:** `node --test scripts/caddy-portal.test.mjs scripts/caddy-csp.test.mjs` → FAIL.
- [ ] **Step 3:** implementa; `caddy validate` come nella fetta 3 (con e senza `portal.caddy`); un build locale dell'immagine `docker build -f Dockerfile.caddy .` deve passare. Ferma i container.
- [ ] **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(caddy): il bundle del portale sui domini dei portali`.

### Task 5: Il bundle del portale e le pagine di accesso

**Chi:** R. **Aspetta:** Task 1 (contratto).

**Files:**
- Create: `apps/desktop/vite.portal.config.ts` (`root: src/renderer`, `base: "/"`, `input: src/renderer/portal.html`, `outDir: dist-portal`, nessun alias `@backend/*`), `apps/desktop/src/renderer/portal.html`, `src/renderer/portalPage/main.tsx`, `portalPage/App.tsx` (router a hash: `#/`, `#/verify`, `#/choose`, `#/home`), `portalPage/i18n.ts` (solo il ramo `portal` delle locali, lingua da `meta()`), `portalPage/api.ts` (un'istanza di `createPortalClient`), `portalPage/LoginPage.tsx`, `portalPage/VerifyPage.tsx`, `portalPage/ChooseClientPage.tsx`, `portalPage/HomePage.tsx` (per ora: email, cliente scelto, «Esci», «Cambia cartella» se più clienti), `portalPage/architecture.test.ts`, `portalPage/LoginPage.test.tsx`, `portalPage/VerifyPage.test.tsx`, `portalPage/ChooseClientPage.test.tsx`
- Modify: `apps/desktop/package.json` (`build:portal`; `check:portal` = `build:portal` + `node scripts/check-no-seed.mjs dist-portal` + `node scripts/check-vault-target.mjs dist-portal portal`), `apps/desktop/scripts/check-vault-target.mjs` e `check-vault-target.test.mjs` (target `portal`: vietati i marcatori dell'app, es. `stubwise_session`, `/api/`, `#/p/`), `src/renderer/i18n/locales/en.json`/`it.json` (ramo `portal`), `src/renderer/i18n/parity.test.ts` (radice `portal`), `apps/desktop/.impeccable/shape/portal.md`

**Comportamento:** pagina minima e sobria, senza logo né nome del progetto: titolo «Entra nella tua cartella», campo email, «Mandami il link», poi SEMPRE «Se l'indirizzo è autorizzato riceverai un link. Controlla la posta.» (anche su errore di rete diverso da 429: su 429 «Troppi tentativi, riprova fra un minuto»). `#/verify?t=` fa la POST appena montata, poi `#/choose` o `#/home`; su `link_invalid`: «Il link non è più valido» con «Chiedine un altro». Un 401 in qualunque pagina riporta a `#/`.

- [ ] **Step 1: test:** `architecture.test.ts` — gli import dei file di `portalPage/` sono SOLO: `react`, `react-dom`, `@stubwise/shared`, `@stubwise/api-client` (solo `createPortalClient`/`PortalApiError`), `i18next`, `react-i18next`, file di `portalPage/`, `../styles/*`, `../i18n/locales/*.json`. `LoginPage.test.tsx`: stessa frase per 202 e per errore 500; 429 col suo messaggio. `VerifyPage.test.tsx`: un cliente → `#/home`; due → `#/choose`; `link_invalid` → messaggio. `ChooseClientPage.test.tsx`: scelta → `selectClient` e `#/home`.
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/portalPage/architecture.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i quattro file, `scripts/check-vault-target.test.mjs` (`node --test`), `src/renderer/i18n/parity.test.ts`, e `pnpm --filter @stubwise/desktop check:portal` → PASS.
- [ ] **Step 5: commit** `feat(portal): bundle del portale e pagine di accesso`.

### Task 6: Invarianti e deploy-log

**Chi:** S. **Aspetta:** Task 3, 4, 5.

**Files:** Modify `docs/invariants/second-factor.md` (nella voce delle porte: la porta del portale e l'eccezione approvata il 4 dic 2026 con il perché; nella voce delle email: il magic link è il secondo tipo di email transazionale), `docs/invariants/portal.md` (sezione «L'accesso»: i vincoli di questa fetta), `docs/invariants/permissions.md` (il `kind` `portal` nel registro), `CLAUDE.md` (indice delle invarianti: titoli nuovi di `portal.md`, voce del deploy-log), `docs/operations/deploy-log.md`.

- [ ] **Step 1:** voce **«Accesso al portale» (fetta 4)**: migrazione 0260. **Env**: nessuna nuova; il portale vuole `SMTP_URL` e `MAIL_FROM` sul server (senza, la sezione lo dice e nessun link parte). **Ordine**: backup; `server`; `caddy` (porta `/srv/portal` e il blocco aggiornato: ricopiare `caddy.d/portal.caddy.example` su `caddy.d/portal.caddy`). Non dare il link ai clienti prima della fetta 5: dopo l'accesso la pagina è vuota. **Controllo**: `curl -s -X POST https://<dominio>/portal-api/auth/request-link -H 'content-type: application/json' -d '{"email":"nessuno@example.com"}'` → 202 `{"ok":true}` e nessuna mail; con un'email autorizzata arriva la mail. **Rollback**: `caddy` e `server` insieme; le tabelle restano; le sessioni aperte smettono di funzionare (nessun codice le legge).
- [ ] **Step 2: commit** `docs: accesso al portale (invarianti, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/schemas/portal.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/portal.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0260.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/portal-auth.test.ts src/portal/access.test.ts src/auth/route-access.test.ts src/mcp-parity.test.ts src/routes/auth-rate-limit-guard.test.ts src/routes/auth.test.ts src/auth/session.test.ts`
- `node --test scripts/caddy-portal.test.mjs scripts/caddy-csp.test.mjs apps/desktop/scripts/check-vault-target.test.mjs`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/portalPage/architecture.test.ts src/renderer/portalPage/LoginPage.test.tsx src/renderer/portalPage/VerifyPage.test.tsx src/renderer/portalPage/ChooseClientPage.test.tsx src/renderer/i18n/parity.test.ts`
- `pnpm --filter @stubwise/desktop check:portal`
- `pnpm lint`
