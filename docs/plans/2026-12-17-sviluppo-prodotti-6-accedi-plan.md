# Sviluppo prodotti, fetta 6 · «Accedi con Stubwise» (OAuth 2.0, codice + PKCE) — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`. Toccando il renderer del desktop, nel giro
> filtrato vanno anche `src/renderer/i18n`, `seed.test`, `architecture*.test`
> e, se si accende una schermata, `ComingSoon.test.tsx` e
> `integration.test.ts`.

**Obiettivo.**

- Un'**app esterna registrata dall'admin d'istanza** (nome, URL di ritorno,
  progetti ammessi, segreto) fa entrare una persona con **«Accedi con
  Stubwise»**: OAuth 2.0 *authorization code* + PKCE (S256), solo client
  **confidenziali** (segreto + PKCE).
- Il token **agisce come la persona**, con i suoi permessi, **solo nei
  progetti ammessi** dall'app, e **senza alcun permesso d'istanza**.
- La storia, il registro delle modifiche, i commenti, le richieste di
  decisione e il registro decisioni scrivono la persona e **«via <app>»**.
- Il login passa dalle porte di sempre, **secondo fattore compreso**; il
  **primo consenso** chiede anche la riconferma.
- **Durate:** token di accesso 1 ora; refresh a rotazione a ogni uso, scade
  dopo **30 giorni senza uso** (poi la persona rientra).
- **Revoca:** la persona scollega un'app dalle sue preferenze; l'admin
  disattiva un'app o ne revoca i token per tutti.

**Fuori dalla 6:**

- i client **pubblici** (senza segreto: SPA, app native) — v1 solo
  confidenziali (risposta (d) di 46);
- i **webhook per app** (fetta 7, risposta (f));
- i permessi d'**istanza** per il token (nessuno in v1, decisione di 46);
- la scoperta automatica (`/.well-known/oauth-authorization-server`), OpenID
  Connect, gli *scope* OAuth a grana fine (il «perimetro» è l'insieme dei
  progetti ammessi, non uno scope);
- l'app mobile (un utente solo, verrà rifatta).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §H, decisione
12 del maintainer, «Anti-obiettivi» («Un token dell'app esterna che può più
della persona che l'ha autorizzato») e «Correzioni dalla revisione»
(`via_client`). Decisioni del maintainer del 17 dic 2026 e risposte
dell'orchestratrice (a)–(f), più le tre condizioni sul meccanismo
dell'intersezione, riportate qui sotto. Regole di partenza:
`docs/invariants/second-factor.md`, `api-keys.md`, `public-api.md`,
`permissions.md`. Nel registro dei rimandi non c'è una voce su OAuth per app
esterne (le tre voci «OAuth» riguardano la casella Google e Slack): nessuna
voce entra o si chiude qui.

## Decisioni già prese (17 dic 2026)

- **Consenso una volta sola** per persona e app; si richiede solo dopo una
  revoca o se l'app ha un progetto ammesso che la persona non ha ancora
  consentito *(maintainer)*.
- **Permessi:** tutto ciò che può la persona, solo nei progetti ammessi;
  esclusioni del PAT (cassaforte, riconferme, segreti mostrati una volta)
  *(maintainer)*. **Nessun permesso d'istanza** *(46)*.
- **Durate** 1 h / refresh a rotazione, 30 giorni senza uso *(maintainer)*.
- **Revoca** dalla persona e dall'admin *(maintainer)*.
- (a) **Superficie = quella pubblica** (`isPublicRoute`), come le chiavi.
- (b) **Intersezione alla fonte**: AsyncLocalStorage `oauthScope` letto dai
  quattro helper di `packages/db/src/member-permissions.ts`; `findOAuthUser`
  toglie `instance.full_admin` come `findApiKeyUser`. Tre condizioni: lo
  scope si apre con `run`, mai con `enterWith`; **fail-closed** se lo scope
  manca; test di rete (elenco chiuso dei lettori diretti di `project_access`,
  registro delle rotte pubbliche con A ammesso e B invisibile, anche per il
  full admin).
- (c) **Primo consenso con la riconferma**; un consenso già dato salta la
  schermata e non la chiede.
- (d) **Solo client confidenziali.**
- (e) Permesso d'istanza nuovo **`oauth_apps.manage`**, solo al preset Admin.
- (f) Webhook per app nella fetta 7.

## Cosa c'è oggi, letto nel codice

- **Login del desktop** (`apps/server/src/routes/desktop-handoff.ts`,
  `apps/desktop/src/main/browserLogin.ts`): codice monouso di 2′, solo lo
  SHA-256 nel DB (`desktop_handoffs`), legato a un `code_challenge` S256;
  emesso da `POST /desktop-handoff` con sessione completa **e** riconferma
  (`config.reauth`), consumato da `POST /desktop-exchange` (pubblica,
  `credentialDoor`, bucket `credentialsRateLimit`) con un UPDATE guardato
  PRIMA del confronto del verifier (un verifier sbagliato brucia il codice).
  La pagina `/#/desktop-login` (`pages/entry/DesktopLoginPage.tsx`) fa fare il
  login web prima, poi chiede «Allow» esplicito. È lo stampo del flusso.
- **PAT** (`personal_access_tokens`, `findPatUser` in
  `apps/server/src/auth/session.ts`): `kind` `manual|mobile|desktop`;
  `revokeMobilePats` (`routes/pat.ts`) al reset e al cambio della password.
- **Chiave API** (`findApiKeyUser`, session.ts riga ~426): l'utente di
  servizio perde `instance.full_admin` dai permessi; un Bearer col suo
  prefisso non ricade mai sul cookie; le rotte non pubbliche → 403
  `api_key_not_allowed` (`accessPreHandler`, access.ts riga ~534); tetto per
  chiave in memoria (`api-key-rate-limit.ts`).
- **«via Claude Code»** (0237, `apps/server/src/mcp/via-client.ts`):
  AsyncLocalStorage aperto con `run` in `onRequest` e RIEMPITO dopo
  l'autenticazione (`markViaClient`); ogni transazione di `app.db` inizia con
  `set_config('stubwise.via_client', …, true)` e cinque tabelle (`comments`,
  `ticket_events`, `decision_requests`, `project_decisions`, `change_log`)
  hanno `via_client` di DEFAULT dalla GUC, con CHECK `= 'claude_code'`;
  `ViaClient = "claude_code"` (`packages/db/src/schema.ts:320`).
  `change_log_append_only` elenca le colonne nella tupla immutabile.
- **Visibilità e permessi**: tutto risale a quattro helper SQL di
  `packages/db/src/member-permissions.ts` — `projectAccessSql`,
  `projectAccessPermissionsSql`, `projectAccessRowCounts`, `userIsFullAdmin`
  — e, in JS, alle scorciatoie «full admin = tutti i progetti»
  (`instancePermissions.has("instance.full_admin")`, ~24 file). Le funzioni di
  `access.ts` (`projectPermissionsFor`, `visibleProjectIds`,
  `projectIdsWithPermission`, `projectPermissionsMap`) e
  `projectPermissionsOfUser` di `@stubwise/notifications` passano dagli helper.
  Una ventina di file legge la vista `project_access` direttamente.
- **Registro di sicurezza**: `security_events.kind` è testo, letto con lo
  `z.enum` `securityEventKindSchema` (`packages/shared/src/schemas/second-factor.ts:144`).
- **Esclusioni MCP**: elenco chiuso `DeclaredMcpExclusion`
  (`apps/server/src/mcp/route-mcp.ts:83`); le rotte con `config.reauth` sono
  fuori dal registro e non dichiarano nulla.
- **Motivi interni dell'API**: `API_INTERNAL_REASONS`
  (`apps/server/src/api/public-surface.ts:21`); le rotte delle chiavi sono
  `apiInternal("credentials", …)` in `app.ts`.
- **Corpo form-urlencoded**: nessun parser globale; ci sono parser per plugin
  (`automation-sources.ts`, `webhooks.ts`, `avatars.ts`).

## Scelte da decidere (D1…D9), con la mia raccomandazione

**D1 — «via <app>» in una colonna nuova, non allargando il CHECK di
`via_client`.** *Raccomando:* `via_oauth_app_id uuid` sulle cinque tabelle,
DEFAULT `nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid`,
nessuna FK (le app non si eliminano mai, si disattivano: D4), e la colonna
nella tupla di `change_log_append_only`. `via_client` resta `claude_code`.
Perché: con `via_client = 'oauth:<id>'` un server vecchio in rollback
leggerebbe un valore fuori dal suo enum (500 sulla storia), e il registro
delle modifiche è append-only (nessuna pulizia possibile senza toccare il
trigger). Una colonna in più il server vecchio la ignora: **rollback sicuro**.
Il nome dell'app si **deriva a lettura** (`viaApp: { id, name } | null`
accanto a `viaClient`), così una rinomina vale anche per le righe vecchie.
Il design diceva «va allargato»: questa è la forma che non rompe il rollback.

**D2 — Il perimetro: lista esplicita, niente «tutti i progetti».** *(approvata)*
*Raccomando:* `oauth_app_projects` (almeno uno). Il consenso ricorda i
progetti consentiti (`oauth_grants.project_ids uuid[]`); lo **scope
effettivo** di una richiesta è `progetti dell'app ∩ progetti consentiti`, letto
a OGNI richiesta: togliere un progetto all'app vale subito; aggiungerne uno
non vale finché la persona non riconsente (alla prossima autorizzazione la
schermata ricompare, con il progetto nuovo evidenziato). Nessuna scelta per
progetto in v1: la persona acconsente all'elenco intero, e vede solo i
progetti che vede davvero (46, 17 dic 2026). Un progetto
archiviato esce da solo (gli helper lo escludono già).

**D3 — Il formato dei segreti.** *Raccomando:* `client_id` =
`stw_oci_<22 caratteri>` (pubblico), segreto `stw_ocs_…`, accesso
`stw_oat_…`, refresh `stw_ort_…`; nel DB solo `hashServerKey(…)`. Prefissi
distinti perché `requireAuth` decide la via d'autenticazione dal prefisso, e
il refresh non deve MAI essere accettato come Bearer. Il segreto si
autentica con HTTP Basic o `client_secret_post` (RFC 6749 §2.3.1), confronto
sull'hash.

**D4 — Le app non si eliminano.** *Raccomando:* «Disattiva» (i token sono
rifiutati finché è disattivata, riattivabile), «Revoca per tutti» (consensi e
token revocati: tutti rientrano e riconsentono), «Rigenera il segreto» (il
vecchio smette subito). Niente DELETE: la storia (`via_oauth_app_id`) deve
poter dire il nome.

**D5 — URL di ritorno.** *Raccomando:* confronto **esatto** (RFC 9700), al
più 5 per app, `https` obbligatorio salvo `http://localhost`/`127.0.0.1`/`[::1]`
(sviluppo), niente frammento, niente credenziali nell'URL. Un `client_id` o
un `redirect_uri` sbagliati **non rimandano mai** all'URL: la pagina mostra
l'errore (RFC 6749 §4.1.2.1). Gli altri errori (consenso negato, `state`)
tornano all'URL registrato con `error=` e lo `state`.

**D6 — La rotazione del refresh e il riuso.** *Raccomando:* ogni consenso
genera una **famiglia** (`oauth_tokens.family_id`); un refresh usato si marca
`used_at` ed emette accesso + refresh nuovi (refresh con `expires_at = now()
+ 30 giorni`); **il riuso di un refresh già usato revoca tutta la famiglia**
(RFC 9700 §4.14.2) e scrive `oauth_refresh_reuse` nel registro di sicurezza.
Un refresh scaduto è `invalid_grant`. Il consenso (grant) resta: la persona
rientra senza rivedere la schermata.

**D7 — L'avviso alla persona.** *Raccomando:* al **primo consenso** un
`security.alert` («<app> può ora agire per te nei progetti …»), come per una
passkey aggiunta: dà un accesso lungo a un terzo. Un sottotipo dell'evento,
nessun `notification_kind` nuovo. Al riuso di un refresh, un secondo
`security.alert`.

**D8 — Il tetto delle richieste.** *Raccomando:* per **app**, finestra fissa
di 60 s, default 600 (colonna `rate_limit_per_minute`), riusando
`api-key-rate-limit.ts`; stesso limite accettato delle chiavi (in memoria,
per processo).

**D9 — Gli errori dell'endpoint dei token.** L'RFC vuole
`{ error, error_description }`; l'invariante dell'API vuole `code` e
`message`. *Raccomando:* entrambe le coppie nella stessa risposta, con
`Cache-Control: no-store`. Le rotte OAuth non sono pubbliche (non sono azioni
MCP), quindi niente copia congelata.

## Il meccanismo dell'intersezione (approvato da 46)

1. **Lo store.** `packages/db/src/oauth-scope.ts`:
   `oauthScopeStorage = new AsyncLocalStorage<{ scope: OAuthScope | null }>()`,
   `OAuthScope = { actorId, appId, projectIds: readonly string[] }`,
   `currentOAuthScope()`, `runOutsideOAuthScope(fn)` (per i singleton pigri,
   come `outsideRequest`). Sta in `db` perché gli helper che lo leggono sono
   lì e `db` non importa dal server.
2. **Si apre con `run`, mai con `enterWith`.** Un hook `onRequest` del server
   fa `oauthScopeStorage.run({ scope: null }, done)` — la stessa forma di
   `registerViaClientStore`, che oggi funziona fino all'handler — e
   `findOAuthUser` **riempie** lo store già aperto (`store.scope = …`). Un
   test sul sorgente vieta `enterWith` in `apps/server/src` e `packages/db/src`.
3. **I quattro helper.** Con uno scope presente, e SOLO per le righe della
   persona che agisce (`k.uid = actorId`; i calcoli su altre persone —
   destinatari, assegnabili, chi vede — restano invariati):
   - `projectAccessSql`: `… and (k.uid <> actorId or k.pid = any(projectIds))`,
     e per l'attore full admin (nel DB) una membership **implicita** sui
     progetti ammessi (che ha già, per il full admin, da `access.ts`: qui la
     si rende esplicita, perché la scorciatoia JS non scatta più);
   - `projectAccessPermissionsSql`: lo stesso filtro; per l'attore full admin
     tutti i permessi di progetto sui soli progetti ammessi;
   - `projectAccessRowCounts`: le righe dell'attore fuori dai progetti ammessi
     non contano;
   - `userIsFullAdmin(actor)`: **falso** (una card o un elenco che si apre al
     full admin non si apre al suo token).
4. **Il SessionUser.** `findOAuthUser` restituisce la persona con
   `instancePermissions = ∅` (quindi niente `instance.full_admin`: le ~24
   scorciatoie JS non scattano), `role` derivato invariato per la UI,
   `oauthAppId`, nessun `sessionId` né `patId`.
5. **Fail-closed, in un punto.** `assertOAuthScope(user)` in `access.ts`: se
   `user.oauthAppId` c'è e `currentOAuthScope()` non è lo scope di quel
   token (assente, o con un altro `actorId`/`appId`), lancia
   `OAuthScopeLostError` → 500 `oauth_scope_missing` (gestore d'errori di
   `app.ts`, mai il messaggio interno). La chiamano `accessPreHandler` (dopo
   l'autenticazione, prima di tutto il resto) e le quattro funzioni JS di
   `access.ts` che calcolano visibilità e permessi: una sola funzione, cinque
   chiamate, e un test che simula il contesto perso (handler che esegue
   dentro `runOutsideOAuthScope`).
6. **Il worker non apre mai lo scope**, ed è voluto: lavora per conto di
   persone e automazioni, non di un token d'app; i suoi helper restano
   identici. Un test sul sorgente fissa che `apps/worker/src` non importa
   `oauth-scope`.

## Modello dei dati (migrazione 0274)

`packages/db/drizzle/0274_oauth_apps.sql` (+ `schema.ts`), `when` nel journal
**maggiore di quello della 0273** della 4.2 (`1808006400000` su
`feat/sviluppo-prodotti-4-2-decisioni`): la 0274 usa `1808092800000`, e al
merge di main lo si ricontrolla.

- `oauth_apps`: `id`, `name` (1–80, unico fra le attive), `client_id`
  (unico), `secret_hash`, `redirect_uris text[]` (1–5), `rate_limit_per_minute`
  (default 600), `disabled_at`, `created_by_user_id` (`ON DELETE SET NULL`),
  `created_at`, `updated_at`, `secret_rotated_at`.
- `oauth_app_projects`: `(app_id, project_id)` PK, FK `ON DELETE CASCADE` su
  entrambi.
- `oauth_grants`: `id`, `app_id`, `user_id` (`CASCADE`), `project_ids uuid[]`
  (i consentiti), `created_at`, `updated_at`, `revoked_at`; UNIQUE parziale
  `(app_id, user_id) where revoked_at is null`.
- `oauth_codes`: `id`, `app_id`, `user_id`, `grant_id`, `code_hash` (unico),
  `code_challenge` (S256, 43 caratteri), `redirect_uri`, `expires_at` (2′),
  `used_at`. Pulizia come `desktop_handoffs` (allo scambio, righe scadute da
  più di un giorno).
- `oauth_tokens`: `id`, `grant_id`, `family_id`, `kind` (`access|refresh`,
  testo + CHECK), `token_hash` (unico), `expires_at`, `used_at` (solo
  refresh), `revoked_at`, `last_used_at` (debounce come i PAT), `created_at`.
  Indici su `(grant_id)`, `(family_id)`.
- `via_oauth_app_id uuid` sulle cinque tabelle della 0237 (D1) +
  `change_log_append_only` ridefinita con la colonna nella tupla.
- Permesso `oauth_apps.manage`: in `INSTANCE_PERMISSIONS`
  (`packages/shared/src/permissions.ts`), dato dalla migrazione al preset
  Admin e ai ruoli che già hanno tutti i permessi d'istanza del preset Admin
  (regola «un permesso nuovo dato a un preset si dà anche ai ruoli che lo
  contenevano»).

Test `packages/db/src/migration-0274.test.ts`: tabelle e vincoli; la GUC
`stubwise.via_oauth_app_id` riempie le cinque colonne dentro una transazione e
le lascia null fuori; `change_log` rifiuta l'UPDATE della colonna nuova;
il permesso arriva all'Admin e non al preset User.

## Rotte

Tutte sotto `/api` (Caddy invariato). Dove non detto, `config.api =
{ internal: "credentials" }` (come le chiavi).

| Rotta | Accesso | `config.mcp` | Note |
|---|---|---|---|
| `GET /api/oauth/authorize/info` | `user`, solo sessione del browser | `{ exclude: "session_only" }` | `client_id`, `redirect_uri`, `code_challenge`, `state`: valida app e URI, dice nome, progetti (SOLO quelli che la persona vede davvero; nessuna scelta per progetto: si acconsente a tutti, D2) e se il consenso c'è già. Un PAT → 403 `session_required`. |
| `POST /api/oauth/authorize` | `user`, solo sessione, `partialReauth: true` | `{ exclude: "session_only" }` | Emette il codice. Riconferma SOLO se non c'è un consenso valido (primo consenso o progetti nuovi). Risposta `{ redirectTo }`. Mai al caricamento della pagina: solo dal clic su «Consenti». |
| `POST /api/oauth/token` | `public`, `credentialDoor: true`, `credentialsRateLimit` | `{ exclude: "inbound" }` | `application/x-www-form-urlencoded` (parser nel solo plugin). `authorization_code` e `refresh_token`. Autenticazione del client obbligatoria. |
| `POST /api/oauth/revoke` | `public`, `credentialsRateLimit` | `{ exclude: "inbound" }` | RFC 7009: revoca un accesso o un refresh (il refresh revoca la famiglia). 200 anche per un token ignoto. Non è una porta. |
| `GET /api/oauth-apps` | `instance`, `oauth_apps.manage` | azione `oauth_apps.list` (read) | Mai il segreto né l'hash. |
| `GET /api/oauth-apps/:id` | idem | `oauth_apps.get` (read) | Con il numero di persone collegate. |
| `POST /api/oauth-apps` | idem, `reauth: true` | — (riconferma: fuori dal registro) | Restituisce il segreto una volta. |
| `PATCH /api/oauth-apps/:id` | idem, `reauth: true` | — | Nome, URL di ritorno, progetti, tetto. Togliere un progetto vale subito. |
| `POST /api/oauth-apps/:id/secret` | idem, `reauth: true` | — | Rigenera; il vecchio smette subito. |
| `POST /api/oauth-apps/:id/disable` · `/enable` | idem | `oauth_apps.disable` (destructive) · `oauth_apps.enable` (write) | |
| `POST /api/oauth-apps/:id/revoke-all` | idem, `reauth: true` | — | Revoca consensi e token di tutti. |
| `GET /api/me/oauth-grants` | `user` | `oauth_grants.list` (read), `api.internal: "person"` | Le app collegate della persona: nome, progetti consentiti, data, ultimo uso. |
| `DELETE /api/me/oauth-grants/:appId` | `user` | `oauth_grants.revoke` (destructive), `api.internal: "person"` | Scollega: consenso e token revocati. |

Le due rotte `session_only` entrano nell'elenco chiuso contato sul sorgente;
`/api/oauth/token` entra nell'elenco chiuso delle porte
(`route-access.test.ts`); `POST /api/oauth/authorize` entra nell'elenco di
`partialReauth`; le rotte con `reauth` nell'elenco di `route-access.test.ts`.
Le azioni MCP hanno sommario, effetto e note (`mcp-parity.test.ts`); nessuna
restituisce un segreto (la risposta di `GET` non ha campi dall'aria segreta:
`client_id` è dichiarato innocuo nel test di parità).

## Task

1. **Migrazione 0274 e schema** (vedi sopra). Test `migration-0274.test.ts`.
   Più `ViaClient` invariato e il tipo `ViaOAuthApp` in `schema.ts`.
2. **Permesso `oauth_apps.manage`** in `@stubwise/shared` (elenco, etichetta
   del permesso, preset Admin), tipi del registro delle modifiche
   (`oauth_app.created|updated|disabled|enabled|secret_regenerated|tokens_revoked`,
   d'istanza, categoria `security`, in `change-log.ts`), tipi del registro di
   sicurezza (`oauth_consent`, `oauth_revoked`, `oauth_refresh_reuse`, in
   `securityEventKindSchema`). Test: i test di parità dei permessi e del
   registro esistenti, più uno sul preset.
3. **Lo store `oauthScope` in `packages/db`** e i **quattro helper**.
   Test `packages/db/src/oauth-scope.test.ts` contro Postgres: con lo scope,
   la persona vede A e non B (`projectAccessSql`, permessi, conteggi);
   un'ALTRA persona, nella stessa query, vede B come prima; il full admin
   attore ha tutti i permessi su A e niente su B; `userIsFullAdmin(actor)`
   falso, `userIsFullAdmin(altro admin)` vero; senza scope, risultati
   identici a oggi (mutazione: togliere `k.uid <> actorId` fa fallire il caso
   «altra persona»).
4. **`findOAuthUser` e `requireAuth`** (session.ts): Bearer `stw_oat_` non
   ricade mai sul cookie (401); rifiuta token scaduto, revocato, di un'app
   disattivata, di un consenso revocato, di una persona disattivata, di un
   utente agente o chiave; riempie lo store; `instancePermissions = ∅`;
   `last_used_at` con debounce. Un `stw_ort_` come Bearer → 401. Test in
   `apps/server/src/auth/oauth-auth.test.ts`.
5. **Fail-closed** (`assertOAuthScope` in access.ts, 500
   `oauth_scope_missing`). Test `apps/server/src/auth/oauth-scope-lost.test.ts`:
   una rotta di prova registrata solo nel test esegue dentro
   `runOutsideOAuthScope` e chiama ciascuna delle quattro funzioni → 500,
   nessun dato; un SessionUser senza `oauthAppId` fuori scope → invariato.
6. **Propagazione dello scope**, test
   `apps/server/src/auth/oauth-scope-propagation.test.ts` (rotte di prova):
   lo scope è quello giusto dopo più `await` (anche `setImmediate` e
   `Promise.all`), dentro `db.transaction`, dentro una risposta in streaming
   (una rotta pubblica con `FILE_BODY`, per esempio il download di un'immagine
   della doc di prodotto, più una rotta di prova che scrive uno stream a
   pezzi); due richieste concorrenti con token di app diverse non si
   scambiano lo scope. Test sul sorgente: nessun `enterWith` in
   `apps/server/src`, `packages/db/src`; `apps/worker/src` non importa
   `oauth-scope`.
7. **Superficie e limiti del token** (`accessPreHandler`): rotta non pubblica
   → 403 `oauth_not_allowed`; `config.reauth` → 403 `session_required`;
   `requireBrowserOrConfirmedDesktop` → `session_required`; cassaforte
   (`browserOnly`) chiusa; tetto per app (D8) → 429 `rate_limited` con
   `Retry-After`. Test `apps/server/src/auth/oauth-surface.test.ts` (POST
   `/api/pats`, una rotta con riconferma, una della cassaforte, una non
   pubblica, `GET /api/auth/me` che risponde coi soli progetti di A e senza
   permessi d'istanza).
8. **Il registro delle rotte pubbliche, A ammesso e B invisibile**
   (`apps/server/src/auth/oauth-scope-registry.test.ts`). Dati: progetti A e
   B con una riga di ogni oggetto pubblico (task, traguardo, richiesta,
   decisione e richiesta di decisione, commento, file e cartella del Drive,
   pagina Docs e di prodotto, azienda, gruppo e valore di campo, tipo di
   task, stati, rilascio, automazione di progetto, canale e messaggio della
   Chat). Due persone: un membro di A e B, e un **full admin**; per ognuna un
   token di un'app ammessa solo su A.
   - **Letture:** ogni `GET` pubblica, chiamata con i parametri risolti sugli
     oggetti di B (un mappatore per nome di parametro), risponde 403/404;
     ogni elenco e conteggio, chiamato senza filtro e col filtro su B, non
     contiene nessun id né codice di B (ricerca nel JSON intero) e i totali
     sono quelli di A.
   - **Scritture:** per ogni rotta pubblica non `GET` con accesso `project`,
     il resolver della rotta sull'oggetto di B + `evaluateProjectAccess`
     sotto lo scope → invisibile (la validazione del corpo in Fastify gira
     prima del `preHandler`: un 400 non proverebbe niente); per le scritture
     con accesso `user`/`instance` (la decisione dentro il servizio) una
     chiamata HTTP vera con un corpo valido dalla fixture, e lo **stato in
     colonna invariato** su B.
   - **Elenco chiuso** delle rotte che il mappatore non sa riempire, ognuna
     col motivo: una rotta pubblica nuova senza mappatura né voce fa fallire
     il test.
   - Lo stesso giro con un PAT della stessa persona deve VEDERE B (controllo
     che il test discrimina: senza, un mappatore rotto darebbe 404 ovunque).
9. **Lettori diretti di `project_access`** (`packages/db/src/project-access-readers.test.ts`,
   sul sorgente): l'elenco chiuso dei file di `apps/server/src`,
   `packages/notifications/src`, `packages/db/src` che leggono la vista o
   `projectAccess` direttamente, ognuno marcato `restringe` (passa da un
   helper con lo scope) o `altre persone` (calcola l'accesso di qualcun
   altro: destinatari, chi vede una persona), col motivo. Un file nuovo non
   in elenco fa fallire il test. Per i `restringe`, un caso nel test 8.
10. **Il flusso OAuth**: `services/oauth.ts` (validazione dell'app e
    dell'URI, consenso, emissione del codice, scambio, refresh con
    rotazione e riuso, revoca) e `routes/oauth.ts`. Test
    `apps/server/src/routes/oauth.test.ts`:
    - codice: monouso, 2′, legato a challenge, `redirect_uri` e app; verifier
      sbagliato lo brucia; scambiato con un altro client → `invalid_grant`
      e bruciato;
    - client: segreto sbagliato, Basic e `client_secret_post`, app
      disattivata → `invalid_client`;
    - `redirect_uri` non registrato o `client_id` ignoto → la pagina non
      rimanda (risposta senza `redirectTo`);
    - consenso: il primo chiede la riconferma (403 `reauth_required` con un
      fattore vecchio), il secondo no e non mostra la schermata; un progetto
      nuovo sull'app lo richiede; la revoca lo richiede;
    - refresh: rotazione, scadenza a 30 giorni senza uso (orologio
      iniettato), riuso → famiglia revocata + `security.alert`;
    - durata dell'accesso 1 h; `expires_in` in risposta;
    - PAT e sessione parziale non emettono codici (`session_required`, 401
      `second_factor_required`);
    - `/api/oauth/token` nell'elenco delle porte, `/revoke` no.
11. **Revoche dalla persona, dall'admin, dalla sicurezza.** Reset e cambio
    della password, azzeramento del 2FA e disattivazione revocano i token
    OAuth della persona e i codici aperti (non il consenso: rientrando non
    rivede la schermata); `GET/DELETE /api/me/oauth-grants`; rotte admin con
    registro delle modifiche e `security_events`. Test in `oauth.test.ts`,
    `password-reset.test.ts`, `second-factor` (azzeramento) e
    `user-deactivation`.
12. **«via <app>»**: `viaOAuthAppOf(user)` accanto a `viaClientOf`; la GUC
    `stubwise.via_oauth_app_id` nella stessa apertura di transazione di
    `via_client` e in `recordChange` esplicito; `viaApp: { id, name } |
    null` **derivato a lettura** nelle risposte che oggi hanno `viaClient`
    (storia del ticket, registro delle modifiche, commenti, richieste di
    decisione, registro decisioni), campo nuovo `.nullable().default(null)`
    con il test di una risposta senza. `pnpm api:snapshot` e la nota in
    `docs/api/changes.json`. Test: una scrittura col token porta
    `via_oauth_app_id` sulle cinque tabelle; con un PAT `manual` e l'header
    porta `via_client` e non l'app; rinominare l'app cambia il nome nelle
    righe vecchie.
13. **Client API** (`packages/api-client`): gruppi `oauthApps`,
    `me.oauthGrants`, `oauth.authorizeInfo`/`authorize`. Test del gruppo.
14. **UI nel desktop** (finto e vero; `vite.backend.ts` risolve entrambi):
    - **Pagina del consenso** `pages/entry/OAuthAuthorizePage.tsx`, rotta
      `/#/oauth/authorize` (solo build web: nel desktop impacchettato la
      rotta non c'è). Senza sessione completa porta al login e ritorna (come
      `/#/desktop-login`). Mostra il nome dell'app, cosa potrà fare («agire
      come te nei progetti: …», «non potrà: aprire la Cassaforte, cambiare
      impostazioni dell'istanza»), il link d'origine (l'host del
      `redirect_uri`), i bottoni «Consenti» e «Annulla». La riconferma col
      dialogo esistente. Errori senza rimando (D5) in pagina.
    - **Preferenze → «App collegate»**
      `pages/preferences/ConnectedAppsSection.tsx` accanto a
      `TokensSection.tsx`: elenco, progetti, ultimo uso, «Scollega» con
      conferma.
    - **Amministrazione → Integrazioni → «App OAuth»**
      `pages/admin/integrations/OAuthAppsPage.tsx`, `OAuthAppPage.tsx`,
      `OAuthAppDialog.tsx`, `OAuthAppSecret.tsx` sullo stampo delle chiavi:
      crea (con riconferma e segreto mostrato una volta, con `client_id`),
      modifica, rigenera, disattiva/riattiva, revoca per tutti, numero di
      persone collegate; voce in `AdminLayout.tsx` solo con
      `oauth_apps.manage` (letto dal server).
    - **«via <app>»** dove oggi compare «via Claude Code» (storia, registro,
      commenti, decisioni).
    - Dati finti nel seme (un'app «App di esempio» con un progetto) e nella
      `data/api.ts` finta.
    Test dei componenti (consenso: prima volta con riconferma, già
    consentito che rimanda subito, errore senza rimando; scollega; crea con
    segreto una volta) più `seed.test`, `architecture*.test`, `i18n`.
15. **Guida** in `apps/docs` (`api/oauth.md`): registrare l'app, il flusso
    con un esempio `curl`, PKCE, durate, rotazione e riuso, revoca, errori,
    «il token vede solo i progetti ammessi e consentiti».
16. **Invarianti e deploy-log** (vedi sotto). CLAUDE.md lo aggiorna 46.

## Stringhe i18n (en / it)

Desktop (`apps/desktop/src/renderer/i18n/locales/{en,it}/…`):

- `oauth.consent.title` — «{{app}} wants to act as you» / «{{app}} vuole agire come te»
- `oauth.consent.projects` — «In these projects:» / «In questi progetti:»
- `oauth.consent.can` — «It can do what you can do there, with your name.» / «Potrà fare lì ciò che puoi fare tu, a tuo nome.»
- `oauth.consent.cannot` — «It can't open the Vault or change the instance settings.» / «Non potrà aprire la Cassaforte né cambiare le impostazioni dell'istanza.»
- `oauth.consent.returnsTo` — «You'll go back to {{host}}» / «Tornerai su {{host}}»
- `oauth.consent.allow` / `.cancel` — «Allow» / «Consenti», «Cancel» / «Annulla»
- `oauth.consent.newProjects` — «It now also asks for:» / «Ora chiede anche:»
- `oauth.consent.error.invalidClient`, `.invalidRedirect`, `.disabled` — testi d'errore senza rimando
- `preferences.connectedApps.title` — «Connected apps» / «App collegate»
- `preferences.connectedApps.empty`, `.lastUsed`, `.disconnect`, `.disconnectConfirm` («{{app}} won't be able to act for you anymore.» / «{{app}} non potrà più agire per te.»)
- `admin.oauthApps.*` — titolo «OAuth apps» / «App OAuth», campi (nome, URL di ritorno, progetti, tetto), azioni (crea, rigenera il segreto, disattiva, riattiva, revoca per tutti), avvisi («Il segreto si vede solo ora», «Revocare per tutti fa rientrare ogni persona»), `connectedCount`
- `history.viaApp` — «via {{app}}» (en e it uguali)

`packages/i18n`: titoli dei tipi del registro delle modifiche (`oauth_app.*`),
dei tipi del registro di sicurezza (`oauth_consent`, `oauth_revoked`,
`oauth_refresh_reuse`), del permesso `oauth_apps.manage` e dei due
`security.alert` (D7). La parità delle locali è già nei test.

## Invarianti da aggiornare

- **`docs/invariants/oauth.md` (nuovo)**: il modello; lo scope è
  `app ∩ consentiti`, applicato alla fonte nei quattro helper e solo alle
  righe dell'attore; si apre con `run`; fail-closed in `assertOAuthScope`;
  nessun permesso d'istanza; superficie pubblica; codici e token solo hash;
  rotazione e riuso; revoche; le app non si eliminano; il worker non apre lo
  scope; i test di rete (8 e 9) e chi li aggiorna.
- **`second-factor.md`**: `/api/oauth/token` nell'elenco delle porte; il
  codice nasce solo da una sessione completa, il primo consenso con la
  riconferma; il token OAuth non soddisfa mai la riconferma; reset, cambio
  password e azzeramento revocano i token OAuth.
- **`api-keys.md`**: una riga — la superficie pubblica vale anche per il
  token OAuth (403 `oauth_not_allowed`), e il tetto per app riusa quello
  delle chiavi.
- **`permissions.md`**: «I permessi effettivi in un progetto sono UNA
  funzione» guadagna l'intersezione con lo scope OAuth; «I full admin sono
  membri impliciti» — non col token di un'app, fuori dai progetti ammessi.

## Deploy e rollback (voce in `docs/operations/deploy-log.md`)

- **Ordine:** backup; server (migrazione 0274 additiva) poi caddy (le UI);
  worker invariato.
- **Dopo:** l'admin registra l'app esterna; il permesso `oauth_apps.manage`
  c'è solo sull'Admin.
- **Rollback d'immagine:**
  - il server vecchio ignora `stw_oat_` (401): l'app esterna smette di
    funzionare, nient'altro; le colonne `via_oauth_app_id` le ignora (D1),
    le tabelle nuove anche;
  - ⚠️ `security_events` con i tipi nuovi: il server vecchio li legge con lo
    `z.enum` → prima della discesa `delete from security_events where kind in
    ('oauth_consent','oauth_revoked','oauth_refresh_reuse')` (o lasciarle e
    accettare il 500 su «Sicurezza» finché non si risale: lo si scrive nella
    voce dopo averlo provato);
  - ⚠️ il permesso `oauth_apps.manage` nei ruoli: se il server vecchio
    valida i permessi d'istanza con un enum chiuso, prima `update roles set
    permissions = array_remove(permissions, 'oauth_apps.manage')`; da
    provare in locale prima di scrivere la voce (come per `workspaces.manage`);
  - ⚠️ il registro delle modifiche con i tipi `oauth_app.*`: stessa verifica
    (append-only, quindi se il server vecchio non li regge la discesa non è
    sicura finché esistono — si scrive nella voce con la query di conteggio);
  - caddy scende insieme al server.

## Review focus

- Un percorso che legge la visibilità della persona SENZA passare dai
  quattro helper (il test 9 e il test 8 devono coprirlo).
- Il contesto: `enterWith`, callback fuori dalla catena delle promesse,
  singleton pigri nati dentro una richiesta col token.
- La pagina del consenso: niente codice emesso al caricamento, niente
  rimando a un URI non registrato, `state` sempre restituito.
- La riconferma al primo consenso, non ai successivi; un progetto nuovo
  richiede il consenso.
- Nessun segreto, codice o token in log, registro, risposte di elenco,
  notifiche (`PATH_TOKEN_PREFIXES` se un token finisse in un percorso: qui
  no, viaggiano nei corpi).

## Note di esecuzione (17 dic 2026)

Dove il codice si è scostato dal testo sopra, e perché:

- **Le azioni MCP sono in camelCase** (`oauthApps.list`, `oauthGrants.revoke`…):
  il test di parità vuole `^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$`.
- **`POST /api/oauth/token` non dichiara `config.mcp`**: una porta
  (`credentialDoor`) è fuori dal registro dell'MCP da sola.
- **Le tabelle di «via <app>» sono SEI**: anche `milestone_events` (0268) ha
  `via_client`.
- **`inOAuthScopeSql`**, un quinto pezzo pigro accanto ai quattro helper, per
  chi legge a mano le righe di CHI GUARDA (`people-known.ts`, `routes/users.ts`,
  `mail-recipients.ts`, il Project Lead di `services/closures.ts`): il test di
  registro, con una persona che sta solo in B fra le tracce, ha trovato
  `GET /api/users` che la mostrava.
- **`role` del token è `member`**: `users.role` (derivato) diceva `admin` per un
  full admin, e un lettore vecchio di `role === "admin"` avrebbe aperto porte.
- **Nessun preset cambia**: il preset Admin È il full admin, che ha ogni
  permesso d'istanza in modo implicito (come `api_keys.manage`).
- **L'endpoint dei token ha un bucket per IP suo** (120 al minuto): quello di
  `/login` (10 al minuto) fermerebbe il backend di un'app che rinnova i token
  di molte persone.
- **La pagina del consenso** è `/#/oauth/authorize` (instradamento con
  l'hash): la guida lo dice.
- **Rollback**: il registro delle modifiche del server di prima filtra i tipi
  ignoti; il registro di sicurezza no, quindi la voce del deploy-log toglie le
  righe dei tre tipi nuovi prima della discesa.

## Review della #226 (17 dic 2026): decisioni e correzioni

- **D10** (orchestratrice): il token non raggiunge mai il contenuto personale
  (posta, calendario, Google, sessioni senza progetto, conversazioni private);
  ciò che non sta in un progetto è fuori.
- **D11** (orchestratrice): col token le automazioni si leggono, non si
  creano, modificano, pubblicano, accendono né eseguono (403
  `oauth_automation_not_allowed`). **Rischio accettato**: creando o
  modificando task e traguardi il token può far scattare automazioni GIÀ
  accese da una persona, che il worker esegue coi permessi del proprietario;
  è come una modifica fatta dalla persona, e l'app non può crearle né
  accenderle.
- **Seconda verifica**: le chiusure sono `oauth_personal_content`; il titolo
  di un'esecuzione ha la maschera di `runRowOf` anche nella ricerca (dove non
  si cerca più sul titolo grezzo mascherato) e nelle esecuzioni aperte del
  progetto, per tutti; la posta della ricerca si decide da
  `currentOAuthScope()`. I riferimenti a Google Drive già nel Drive di un
  progetto sono del progetto: toglierli o nasconderli resta permesso.
- **Fail-closed**: elenco chiuso `OAUTH_USER_ROUTES` delle rotte `user`
  (`auth/oauth-routes.ts`), col test che fallisce su una rotta non
  classificata; le miste (ricerca, sessioni, esecuzioni) tolgono la parte
  personale col token. I filtri salvati e tutto Google sono negati
  (`myLinks` compreso: più stretto del filtro per scope).
- **Registro** che non passa a vuoto: input validi, 400 di validazione =
  fallimento, seme del contenuto personale, rotte negate chiamate anch'esse;
  mutazioni (posta nella ricerca, classificazione aggirata, sessioni senza
  progetto) prese.
- **Rotazione e revoca** serializzate sul consenso (`FOR UPDATE`).
- **Endpoint d'autorizzazione**: una ROTTA DEL SERVER, `GET /oauth/authorize`
  (302 a `/#/oauth/authorize?<query intatta>`), inoltrata da Caddy
  (`@backend`); la pagina legge la query grezza e, se manca, quella prima del
  frammento.
- **Regole delle app al servizio**: lo schema lascia passare, il servizio
  risponde `invalid_name`, `invalid_redirect_uri`, `empty_projects`,
  `invalid_rate_limit`, `name_taken`; il tetto si modifica dal dialogo.
- **Pagina del consenso**: una decisione per pagina (niente secondo POST),
  l'errore del rimando mostrato, la rotta solo nel browser.

## Review della #226, terza verifica (17 dic 2026)

- **La prima versione e le fonti delle pagine di prodotto**: col token
  `ownEmails` e `ownMeetings` sono vuote (le fonti `email` e `meeting` danno
  422 `invalid_source`), e `productSourceViews` non apre né titola una fonte
  della posta o una riunione (marks, revisioni, card, domande).
- **Lo Stato dell'istanza** maschera i titoli delle esecuzioni (`runTitlesFor`).
- **Difesa strutturale**: `auth/personal-readers.test.ts`, l'elenco chiuso
  dei lettori delle tabelle personali, ognuno `scope`, `progetto` o `fuori`.
- **La posta che una persona ha già messo nel progetto** (registro decisioni,
  task e richieste nate da proposte o automazioni) non è coperta da D10.
- **Il link del consenso** si costruisce col builder di `app-links.ts`
  (`{ to: "oauthAuthorize", rawQuery }`, query byte per byte).
- **Le quattro funzioni del prototipo con la riconferma**
  (`instance.createOAuthApp`, `updateOAuthApp`, `regenerateOAuthAppSecret`,
  `revokeOAuthAppForAll`) sono volute: le stesse quattro rotte del server con
  `config.reauth`. L'elenco atteso di `reauth.test.ts` le ha.

