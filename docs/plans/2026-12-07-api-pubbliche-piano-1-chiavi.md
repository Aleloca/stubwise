# Fetta 1 — Le chiavi API: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** una chiave API (`stw_key_…`) di nessuno, con un perimetro di
progetti (alcuni o «tutti», anche futuri), un ruolo di progetto e un ruolo
d'istanza separato, che chiama le rotte pubbliche dell'API con un tetto per
chiave; gestita dall'app (Amministrazione e Progetto → Settings) e, senza
segreti, dall'MCP.

**Architettura:** ogni chiave ha un **utente di servizio** (`users.is_api_key`)
e la richiesta autenticata con la chiave è un `SessionUser` di quell'utente con
`apiKeyId`. Il perimetro entra come una **sorgente nuova** (`api_key`) della
vista `project_access`, così `projectPermissionsFor`, `visibleProjectIds`,
`projectIdsWithPermission`, `projectPermissionsMap` e la copia del worker
(`projectPermissionsOfUser` di `@stubwise/notifications`) lo vedono senza un
ramo parallelo; chi legge dalla vista le PERSONE la esclude con
`projectAccessRowCounts`. La superficie pubblica è «azioni MCP meno
`config.api.internal`», applicata dall'hook globale.

**Tech Stack:** Fastify + Zod, Drizzle/Postgres, Vitest (testcontainers),
React 19 + TanStack Query nel renderer di `apps/desktop`.

**Spec:** `docs/plans/2026-12-07-api-pubbliche-design.md` (§ «Le chiavi API»,
§ «L'API pubblica», superficie). Indice e nomi condivisi:
`docs/plans/2026-12-07-api-pubbliche-piano.md` (i nomi lì NON si rinominano).

**Chi:** S = sessione server (server, db, shared, api-client, notifications,
MCP, docs); R = sessione renderer (`apps/desktop`), dopo che S ha pushato il
Task 1 (contratto) e il Task 6 (rotte).

## Global Constraints

- Prefisso del segreto `stw_key_`; in DB solo `hashServerKey(token)` (`apps/server/src/routes/shared.ts`), come i PAT.
- Tabelle e colonne come nell'indice: `api_keys` (`id`, `name`, `service_user_id` unique, `token_hash` unique, `all_projects`, `project_role_id`, `instance_role_id` nullable, `rate_limit_per_minute` default 600, `expires_at`, `last_used_at`, `revoked_at`, `created_by_user_id`, `created_at`, `updated_at`), `api_key_projects` (`api_key_id`, `project_id`), `users.is_api_key` (NON `is_agent`), `change_log.actor_kind` = `api_key`.
- `SessionUser.apiKeyId?: string` accanto a `patId`; servizio `apps/server/src/services/api-keys.ts` con `canManageApiKey(db: Db, actor: SessionUser, keyId: string): Promise<boolean>`.
- Permesso d'istanza nuovo `api_keys.manage` (nessun preset: il full admin l'ha implicito). Permesso di progetto: `project.settings.manage` (vedi Scelte).
- `isPublicRoute(config): boolean` in `apps/server/src/api/public-surface.ts`; una chiave su una rotta non pubblica: `403 { code: "api_key_not_allowed" }`.
- Tetto: 600/minuto di default, per chiave; `429` con `Retry-After`. Il PAT non cambia.
- Creare e rigenerare: `config.reauth: true`, solo dall'app; il segreto esce una volta, mai in log, elenco, registro.
- Ogni rotta nuova dichiara `config.access` e `config.mcp`; filtri nella WHERE; invisibile = 404 (`docs/invariants/permissions.md`).
- Campi nuovi nelle risposte che il client legge: `.default()`/`.nullable()` (CLAUDE.md, cambi additivi).
- Ogni testo dell'app in `it` e `en`.
- Migrazione `0259_api_keys.sql` (l'ultima in `main` è la 0258); niente `ALTER TYPE … ADD VALUE` (non serve: `actor_kind` è un CHECK).

## Scelte del piano (dove il design lascia aperto o non regge com'è scritto)

1. **Permesso di progetto = `project.settings.manage`**, nessun permesso nuovo
   (un permesso nuovo andrebbe dato ai preset con una migrazione, e chi gestisce
   le impostazioni gestisce già chiave d'ingestione e webhook git).
2. **Il ruolo d'istanza vive su `users.instance_role_id` dell'utente di
   servizio**: è quello che leggono già la sessione (`sessionUserSelection`), la
   copia del worker (`projectPermissionsByProject`), `userIsFullAdmin` e i
   conteggi. `api_keys.instance_role_id` è la SCELTA (null = nessuno) e si
   scrive nella stessa transazione da UNA funzione (`setServiceUserRole`). Per
   «nessuno» la colonna `users.instance_role_id`, NOT NULL, punta a un ruolo
   d'istanza di sistema vuoto, `preset_key = 'api_key_base'`, creato dalla
   migrazione: nascosto da `listRoles`, non assegnabile a una persona
   (`sharedRole` → 404 `role_not_found`), non modificabile né eliminabile (409
   `role_required_by_system`).
3. **Il ruolo d'istanza di una chiave non contiene mai `instance.full_admin`**
   (400 `full_admin_not_allowed`): con lui `effectiveProjectPermissions` darebbe
   tutti i progetti e il perimetro non conterebbe più. Il design non lo dice;
   l'«Admin su tutti i progetti» del design si fa con `allProjects` e il ruolo
   di progetto più ampio (`Project Lead`), i permessi d'istanza con un ruolo
   d'istanza che non sia full admin.
4. **`secret_once` non si può dichiarare su create/regenerate**: con
   `config.reauth` l'esclusione MCP è implicita (`reauth`) e
   `mcp-parity.test.ts` vieta di dichiararne un'altra («una rotta esclusa dal
   registro non dichiara nulla»). Stessa forma di `POST /api/pats`.
5. **Niente changeset**: le azioni arrivano all'MCP dal catalogo del server
   (`mcp.catalog`), `packages/mcp` e `plugins/stubwise` non cambiano. Se
   l'esecutore li tocca, changeset con `@stubwise/mcp` e `@stubwise/claude-plugin`.
6. **L'utente di servizio compare in `GET /api/people` con `isApiKey: true`**
   (come Claude con `isClaude`), così storia e registro ne dicono il nome;
   l'app lo esclude da assegnatari, menzioni e membri, e il server rifiuta di
   assegnargli una task (`assignee_not_found`). `display_name` = nome della
   chiave, riscritto a ogni rinomina; l'app scrive «Chiave <nome>».
7. **Revoca morbida**: `revoked_at` + `users.deactivated_at` nella stessa
   transazione; le righe restano (storia), la vista filtra le revocate.
   Rigenerare tiene id e utente di servizio, cambia solo `token_hash`.
8. **Registro**: tipi d'istanza `api_key.created|updated|regenerated|revoked`
   (lettura `api_keys.manage`, gruppo `security`) e, per una chiave a elenco,
   una voce di progetto `project.api_key_created|updated|regenerated|revoked`
   in OGNI progetto del perimetro (lettura `project.settings.manage`, gruppo
   `project`). Mai il segreto né l'hash.
9. **Perimetro**: creare chiede almeno un progetto se non `allProjects` (400
   `empty_perimeter`); i progetti si scelgono fra quelli APERTI che chi agisce
   vede. Per `canManageApiKey` contano tutti i progetti del perimetro,
   archiviati compresi (come i reparti, F8); una chiave a elenco rimasta senza
   progetti (tutti eliminati) la gestisce solo `api_keys.manage`.
10. **Rotte interne**, motivi da un elenco chiuso:
    `person | mail_calendar | notifications | conversation | credentials | mcp_client`.
    `GET /api/auth/me` resta PUBBLICA: è l'unico modo per una chiave di
    leggere i propri permessi (`projectPermissions`).

## Review Focus

1. Una chiave su UN progetto con un ruolo d'istanza che contiene
   `instance.full_admin` (anche un ruolo personalizzato): rifiutata, nessuna
   riga scritta; altrimenti vedrebbe ogni progetto. Test nel Task 6.
2. Una chiave «tutti» col ruolo Viewer: un progetto creato DOPO compare subito
   in `GET /api/projects`, un archiviato no; revocarla la ferma alla richiesta
   successiva (nessuna cache). Test nei Task 3 e 4.
3. Chi ha `project.settings.manage` su A ma non su B: crea su A una chiave col
   ruolo Project Lead se lui è Developer → 403 `escalation`; una chiave su A+B
   la vede in sola lettura (`canManage: false`), e PATCH, rigenera, revoca
   rispondono 403. Test nel Task 6.
4. L'utente di servizio che si infila fra le persone: assegnatario, follower,
   destinatario di una notifica sul ticket che la chiave ha aperto, ultimo
   gestore (`last_manager`), conteggio dei full admin, elenco People. Test nel
   Task 5.
5. Due richieste in parallelo sul confine del tetto, `Retry-After`, e una
   chiave al 429 che non tocca un'altra chiave né il PAT di chi l'ha creata;
   un `Bearer stw_key_…` sbagliato con un cookie valido resta 401. Test nel
   Task 3.

---

### Task 1: Contratto (shared, api-client, catalogo dell'app)

**Chi:** S. **Aspetta:** niente. **Sblocca:** R (Task 8, i tipi).

**Files:**
- Modify: `packages/shared/src/permissions.ts` (`INSTANCE_PERMISSIONS` + `api_keys.manage`), `packages/shared/src/change-log.ts` (`CHANGE_LOG_TYPES`, `CHANGE_DATA_SCHEMAS`, `actor.kind` + `"api_key"`), `packages/shared/src/schemas/task-view.ts` (`personViewSchema.isApiKey: z.boolean().default(false)`), `packages/shared/src/index.ts`
- Create: `packages/shared/src/schemas/api-keys.ts`, `packages/shared/src/schemas/api-keys.test.ts`
- Create: `packages/api-client/src/endpoints/api-keys.ts`, `packages/api-client/src/endpoints/api-keys.test.ts`; Modify `packages/api-client/src/client.ts` (gruppo `apiKeys`)
- Modify (perché i test dell'app restino verdi a ogni commit): `apps/desktop/src/renderer/domain/access/actions.ts` (`api_keys.manage` nel gruppo `administration` di `INSTANCE_GROUPS`, azione `instance("manageApiKeys", "api_keys.manage")`), `apps/desktop/src/renderer/data/admin/changeTypes.ts` e `data/projectSettings/changeTypes.ts` (i tipi nuovi, stesso scope/gruppo/permesso), `apps/desktop/src/renderer/i18n/locales/{it,en}.json` (`whoCan.actions.manageApiKeys`, `changelog.kinds.api_key.*`, `changelog.kinds.project.api_key_*`)

**Interfaces — Produces:**
- `API_KEY_RATE_LIMIT_DEFAULT = 600`, `API_KEY_RATE_LIMIT_MAX = 6000`, `API_KEY_BASE_ROLE_PRESET = "api_key_base"`.
- `apiKeyViewSchema` = `{ id, name, allProjects, projects: { id, code, name }[] (solo quelli che chi guarda vede), hiddenProjectCount: int, projectRole: { id, name }, instanceRole: { id, name } | null, rateLimitPerMinute, expiresAt: iso|null, lastUsedAt: iso|null, revokedAt: iso|null, createdAt, createdBy: { id, name } | null, serviceUserId: uuid, canManage: boolean }`. Nessun campo dal nome segreto (`SECRETISH` di `mcp-parity.test.ts`).
- `apiKeyListSchema` = `{ items }`; `apiKeyListQuerySchema` = `{ revoked?: "include" }`.
- `createApiKeyBodySchema` = `{ name: string trim 1–80, allProjects: boolean, projectIds: uuid[] max 200 default [], projectRoleId: uuid, instanceRoleId: uuid|null default null, rateLimitPerMinute: int 1–6000 default 600, expiresAt: iso|null default null }`; `updateApiKeyBodySchema` = gli stessi campi tutti opzionali (patch).
- `apiKeyCreatedSchema` = `{ key: apiKeyViewSchema, token: string }` (create e regenerate).
- api-client `apiKeys`: `list({ revoked? })`, `listForProject(projectId, { revoked? })`, `get(id)`, `create(body)`, `regenerate(id)`, `update(id, patch)`, `revoke(id)`.

- [ ] **Step 1: test che falliscono.** `api-keys.test.ts` (shared): nome `"  "` → rifiutato; `rateLimitPerMinute: 6001` → rifiutato; default 600 e `instanceRoleId: null`; un `personView` SENZA `isApiKey` si legge `false`; una voce del registro con `actor.kind: "api_key"` si legge. `api-keys.test.ts` (api-client): i sette metodi sulle rotte del Task 6 (metodo e percorso), `list({ revoked: "include" })` mette la query.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/schemas/api-keys.test.ts` → FAIL.
- [ ] **Step 3:** implementa (anche le voci dell'app nei file elencati).
- [ ] **Step 4:** build di shared, poi `src/schemas/api-keys.test.ts src/change-log.test.ts src/schemas/load-isolated.test.ts` (shared), `src/endpoints/api-keys.test.ts src/reader.test.ts` (api-client), e nell'app `src/renderer/data/changelog/catalogParity.test.ts src/renderer/domain/access/access.test.ts src/renderer/data/access/effective.test.ts src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto delle chiavi API`.

### Task 2: Migrazione 0259

**Chi:** S. **Aspetta:** niente.

**Files:** Create `packages/db/drizzle/0259_api_keys.sql`, `packages/db/src/migration-0259.test.ts`; Modify `packages/db/src/schema.ts` (`users.isApiKey`, `apiKeys`, `apiKeyProjects`, `projectAccess.source` `"member" | "workspace" | "api_key"`, CHECK di `changeLog`), `packages/db/src/member-permissions.ts` (`projectAccessRowCounts`), `packages/db/drizzle/meta/_journal.json`, `packages/db/src/index.ts`.

**Interfaces — Produces:**
- `users.is_api_key boolean not null default false`.
- `api_keys`: FK `service_user_id` → users RESTRICT, `project_role_id` e `instance_role_id` → roles RESTRICT, `created_by_user_id` → users SET NULL; CHECK `length(btrim(name)) between 1 and 80`, `rate_limit_per_minute between 1 and 6000`; trigger `api_keys_role_scope` (stile `workspace_members_role_scope`): `project_role_id` di scope `project`, `instance_role_id` di scope `instance`.
- `api_key_projects`: PK `(api_key_id, project_id)`, FK cascade su entrambe.
- Ruolo `roles` `preset_key = 'api_key_base'`, scope `instance`, `permissions = '{}'`, nome «Stubwise API key (no instance permissions)», `ON CONFLICT DO NOTHING`.
- `CREATE OR REPLACE VIEW project_access`: le due fonti di oggi più `api_key` (colonne identiche: `project_id`, `user_id` = `service_user_id`, `role_id` = `project_role_id`, `'api_key'`, `NULL::uuid`): un ramo `api_keys JOIN api_key_projects` per `NOT all_projects`, uno `api_keys CROSS JOIN projects` per `all_projects`, entrambi `revoked_at IS NULL`. La scadenza NON è nella vista (la guarda l'autenticazione).
- `change_log_actor_kind_chk` in `('user','agent','system','api_key')`.
- `projectAccessRowCounts` = la condizione di oggi `AND source <> 'api_key'`: chi legge PERSONE dalla vista non vede mai una chiave. `projectAccessPermissionsSql`/`projectAccessSql` NON cambiano (le righe `api_key` contano già: l'utente di servizio non è `is_agent`).

- [ ] **Step 1: test** in `migration-0259.test.ts`: una chiave `all_projects` e un progetto creato DOPO → riga `api_key` col `project_role_id`; una chiave a elenco solo sui suoi; `revoked_at` valorizzato → nessuna riga; `projectAccessPermissionsSql(p, serviceUser)` = permessi del ruolo, `null` fuori perimetro; una select con `projectAccessRowCounts` non restituisce l'utente di servizio; `project_role_id` d'istanza → errore del trigger; `actor_kind = 'api_key'` entra, `'foo'` no; il ruolo `api_key_base` esiste con `permissions = '{}'`.
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0259.test.ts` → FAIL.
- [ ] **Step 3:** migrazione a statement separati.
- [ ] **Step 4:** stesso comando più `src/workspaces.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(db): chiavi API e utente di servizio (0259)`.

### Task 3: Autenticazione con la chiave e tetto per chiave

**Chi:** S. **Aspetta:** Task 2.

**Files:**
- Modify: `apps/server/src/routes/shared.ts` (`API_KEY_PREFIX = "stw_key_"`, `generateApiKeyToken(): string` = prefisso + 24 byte esadecimali), `apps/server/src/auth/session.ts`, `apps/server/src/auth/access.ts` (`accessPreHandler`), `apps/server/src/test/fixtures.ts`
- Create: `apps/server/src/services/api-keys.ts` (solo `insertApiKeyRows` qui; il resto nei Task 5 e 6), `apps/server/src/auth/api-key-rate-limit.ts`, `apps/server/src/auth/api-key-rate-limit.test.ts`, `apps/server/src/auth/api-key-auth.test.ts`

**Interfaces — Produces:**
- `SessionUser.apiKeyId?: string`, `SessionUser.apiKeyRateLimitPerMinute?: number` (attributi della credenziale, fuori da `toSessionUser`, come `patId`).
- `findApiKeyUser(db: Db, authorization: string | undefined): Promise<SessionUser | null>` in `session.ts`: `api_keys` ⋈ `users` ⋈ `roles` su `users.instance_role_id` con `sessionUserSelection`; WHERE `token_hash`, `revoked_at is null`, `users.is_api_key`, `deactivated_at is null`; scaduta → null; `last_used_at` col debounce di `LAST_USED_DEBOUNCE_MS`, best-effort.
- `findSessionUser`, `findPatUser`, `findChatToolUser`: in più `eq(users.isApiKey, false)`.
- `requireAuth`: un `Bearer stw_key_…` passa SOLO da `findApiKeyUser` e non ricade mai sul cookie (401 `unauthorized`), come `stw_chat_`.
- `takeApiKeyRequest(keyId: string, limitPerMinute: number, now?: number): { ok: true } | { ok: false; retryAfterSeconds: number }` e `resetApiKeyRateLimits(): void` in `api-key-rate-limit.ts`: finestra fissa di 60 s per chiave, in memoria (un processo solo, la stessa premessa di `@fastify/rate-limit` in `app.ts`).
- `accessPreHandler`: subito dopo `requireAuth`, se `user.apiKeyId` → `takeApiKeyRequest`; rifiuto → header `Retry-After` + `apiError(reply, 429, "rate_limited", …)`.
- `insertApiKeyRows(tx: Tx, input: { name: string; allProjects: boolean; projectIds: readonly string[]; projectRoleId: string; instanceRoleId: string | null; rateLimitPerMinute: number; expiresAt: Date | null; createdBy: string | null }): Promise<{ id: string; token: string; serviceUserId: string }>`: utente di servizio (`email` `api-key-<uuid>@api-key.stubwise.invalid`, `password_hash` `'!api-key-no-login'`, `display_name` = nome, `is_api_key`, `notify_push`/`notify_slack_dm` false, `instance_role_id` = scelta o `api_key_base`), riga `api_keys`, righe `api_key_projects`. Nessun controllo di permesso: li fa il Task 6.
- Fixture `createApiKey(app, opts: { createdBy: string; allProjects?: boolean; projectIds?: string[]; projectRolePreset?: string; instanceRoleId?: string | null; rateLimitPerMinute?: number; expiresAt?: Date | null }): Promise<{ id: string; token: string; serviceUserId: string }>` sopra `insertApiKeyRows` (la userà anche la fetta 3).

- [ ] **Step 1: test che falliscono.** `api-key-rate-limit.test.ts`: 3 su 3 passano, la 4ª no con `retryAfterSeconds` fra 1 e 60; due chiavi contano separate; dopo 60 s riparte. `api-key-auth.test.ts`: «la chiave legge `GET /api/projects` e vede solo il perimetro»; «revocata → 401 alla richiesta dopo»; «scaduta → 401»; «`Bearer stw_key_sbagliata` con un cookie valido → 401»; «`last_used_at` si scrive una volta in 5 minuti»; «`POST /api/pats` con la chiave → 403 `session_required`»; «tetto 2: la terza → 429 `rate_limited` con `Retry-After`, e il PAT di chi l'ha creata passa»; «due richieste in `Promise.all` al confine: una sola passa»; «`POST /api/auth/login` con l'email dell'utente di servizio → la stessa risposta di una password sbagliata».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/auth/api-key-rate-limit.test.ts src/auth/api-key-auth.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando più `src/auth/session.test.ts src/auth/access.test.ts src/routes/pat.test.ts src/routes/desktop-reauth.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): autenticazione con la chiave API e tetto per chiave`.

### Task 4: Il perimetro nei permessi e nei ruoli

**Chi:** S. **Aspetta:** Task 3.

**Files:**
- Modify: `apps/server/src/services/roles.ts` — `assignmentCountSql` (scope `project`: + `count(*) from api_keys where project_role_id = roles.id and revoked_at is null`), `projectsOfRole` (+ i progetti di `api_key_projects` delle chiavi vive col ruolo; una chiave `all_projects` col ruolo → tutti i progetti), `managerCount` (`lm_pa.source <> 'api_key'`), `listRoles` (senza `api_key_base`), `sharedRole` (`api_key_base` → 404 `role_not_found`), `SYSTEM_PRESET_KEYS` + `api_key_base`, `updateRole` (su `api_key_base` → 409 `role_required_by_system`), `fullAdminCount` e `isLastActiveFullAdmin` (`eq(users.isApiKey, false)`)
- Create: `apps/server/src/auth/api-key-access.test.ts`
- Test: `packages/notifications/src/workspace-access.test.ts` (un caso in più)

**Interfaces — Consumes:** fixture `createApiKey` (Task 3). Nessuna funzione centrale di `access.ts` cambia: il perimetro arriva dalla vista.

- [ ] **Step 1: test che falliscono** in `api-key-access.test.ts`: chiave «tutti» Viewer, progetto creato DOPO → è in `visibleProjectIds`, `projectPermissionsMap`, `projectIdsWithPermission(…, "tickets.view_all")`, `projectPermissionsFor` = permessi del Viewer; un progetto archiviato no; chiave a elenco su A → `GET /api/projects/<B>` 404; i permessi d'istanza di una chiave senza ruolo d'istanza sono vuoti; `updateRole` che aggiunge un permesso a un ruolo usato SOLO da una chiave su P, fatto da chi non l'ha in P → 403 `escalation`; `deleteRole` di quel ruolo → 409 `role_in_use`; una chiave Project Lead non salva l'ultimo gestore: togliere l'ultimo umano → 409 `last_manager`; `GET /api/roles` non elenca `api_key_base`; assegnare `api_key_base` a una persona → 404; modificarlo → 409. In `workspace-access.test.ts`: `projectPermissionsOfUser(db, serviceUserId, p)` di `@stubwise/notifications` = quello del server, per una chiave «tutti» e un progetto nato dopo.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/auth/api-key-access.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando più `src/services/workspace-roles.test.ts src/auth/workspace-access.test.ts src/workspace-readers-registry.test.ts`, e `pnpm --filter @stubwise/notifications exec vitest run src/workspace-access.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): il perimetro delle chiavi nei permessi e nei ruoli`.

### Task 5: L'utente di servizio non è una persona

**Chi:** S. **Aspetta:** Task 3.

**Files:**
- Create: `apps/server/src/api-key-person-registry.test.ts`, `apps/server/src/services/api-key-people.test.ts`
- Modify: ogni file che il test di registro segnala (oggi, con `eq(users.isAgent, false)` o `not <alias>.is_agent`: `apps/server/src/chat/{access,citations,service}.ts`, `auth/password-reset.ts`, `ingest/reporter.ts`, `routes/{auth,me-calendar,users}.ts`, `services/{product-comments,admin-roles,workspaces,project-archive,change-log-read,department-access,closures,access-query,people-activity,admin-people,calendar-writes,mail-recipients,user-deactivation,calendar-freebusy}.ts`, `packages/notifications/src/mail-recipients.ts`); in più: `packages/notifications/src/publish.ts` (`agentUserIds` → anche `is_api_key`: mai destinatario), `packages/notifications/src/ticket-patch.ts` (`assigneeState`: utente di servizio → `"missing"`), `apps/server/src/services/task-writes.ts` (`follow` salta gli utenti di servizio), `apps/server/src/routes/shared.ts` (`rejectAgentUserParam`: anche `isApiKey` → 404 `user_not_found`), `apps/server/src/routes/people.ts` (le chiavi visibili, con `isApiKey`), `apps/server/src/services/change-log-read.ts` (attore `api_key`), `apps/server/src/services/change-log.ts` (`actorKind`), i lettori diretti della vista senza `projectAccessRowCounts`: `services/people-known.ts`, `routes/users.ts`, `services/mail-recipients.ts`, `services/project-archive.ts`, `services/closures.ts`, `apps/worker/src/google/{calendar-shared,classify-v2}.ts`.

**Interfaces — Produces:**
- Test di registro (stessa forma di `workspace-readers-registry.test.ts`, stesse `ROOTS`): (a) ogni file che esclude Claude dalle persone (`eq(users.isAgent, false)`, `isAgent, false`, `not <alias>.is_agent`) nomina anche `isApiKey`/`is_api_key`, oppure sta in un `ALLOWED` chiuso col motivo (es. `packages/db/src/member-permissions.ts`: «le righe `api_key` sono una sorgente a sé»; i file della posta del worker: «solo account Google, un utente di servizio non ne ha»); (b) ogni file che legge `projectAccess`/`project_access` nomina `projectAccessRowCounts` o `api_key`, oppure sta in `ALLOWED` (`member-permissions.ts`, `schema.ts`).
- `visibleApiKeyUserIds(db: Db, viewer: SessionUser): Promise<string[]>` in `services/api-keys.ts`: tutte con `api_keys.manage`, altrimenti le chiavi (revocate comprese) `all_projects` se chi guarda vede almeno un progetto, o col perimetro che incontra i suoi progetti visibili. `GET /api/people` le aggiunge con `isApiKey: true`, `name` = `display_name`.
- `ChangeInput.actor` accetta `apiKeyId?`; `recordChange` scrive `actorKind: "api_key"` quando c'è (chi passa `request.user` lo porta già).
- Registro in lettura: per `actorKind === "api_key"` l'attore ha `id` = utente di servizio e `name` = `display_name`, mai nascosto da `hiddenFor` (il nome di una chiave non è una persona da proteggere).

- [ ] **Step 1: test che falliscono.** Il test di registro (rosso su ogni file elencato). `api-key-people.test.ts`: con una chiave su P, la chiave NON è in: membri di P (`GET /api/projects/:id/members`), `GET /api/users`, People dell'Amministrazione, «Chi può farlo?» di P, `projectViewerIds(P)`; È in `GET /api/people` con `isApiKey: true` per un membro di P, non per chi non vede P; assegnarle una task → 400 `assignee_not_found`; una task creata con la chiave: la chiave non diventa follower e nessuna notifica le arriva (`notifications` vuota per lei); `/api/users/<serviceUserId>/deactivate` → 404; una voce del registro scritta con la chiave si legge con `kind: "api_key"`, `name` = nome della chiave, anche per chi non la «conosce»; il conteggio dei full admin e l'ultimo gestore non la contano (già nel Task 4).
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/api-key-person-registry.test.ts src/services/api-key-people.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando più `src/workspace-readers-registry.test.ts src/routes/change-log-read.test.ts src/services/inbox.test.ts`, `pnpm --filter @stubwise/notifications exec vitest run src/publish.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): l'utente di servizio di una chiave non è una persona`.

### Task 6: Servizio e rotte delle chiavi

**Chi:** S. **Aspetta:** Task 4 e 5. **Sblocca:** R (Task 8, il livello vero).

**Files:**
- Modify: `apps/server/src/services/api-keys.ts`, `apps/server/src/app.ts` (`apiKeyRoutes` con prefisso `/api`), `apps/server/src/auth/route-access.test.ts` (elenco chiuso delle riconferme + `POST /api/api-keys`, `POST /api/api-keys/:id/regenerate`), `apps/server/src/mcp/find-actions-probes.test.ts`
- Create: `apps/server/src/routes/api-keys.ts`, `apps/server/src/routes/api-keys.test.ts`

**Interfaces — Produces** (in `services/api-keys.ts`; errori come `RoleRuleError` di `roles.ts`, tradotti dalla rotta):
- `canManageApiKey(db: Db, actor: SessionUser, keyId: string): Promise<boolean>` — falso per una chiave inesistente. Con `all_projects`, con `instance_role_id` non nullo o col perimetro vuoto: serve `api_keys.manage` e l'anti-escalation d'istanza; sempre: per OGNI progetto del perimetro (archiviati compresi; per `all_projects` ogni progetto esistente) `project.settings.manage` e `missingToGrant(actor, permessiDelRuolo, permessiInQuelProgetto)` vuoto. Un full admin passa.
- `listApiKeys(db, viewer, { revoked, projectId? }): Promise<ApiKeyView[]>` — con `api_keys.manage` tutte; altrimenti quelle `all_projects` o col perimetro che incontra un progetto dove chi guarda ha `project.settings.manage`; il filtro nella WHERE; `projects` solo visibili, il resto in `hiddenProjectCount`; `canManage` calcolato qui.
- `getApiKey(db, viewer, id)` (invisibile → `null` → 404), `createApiKey(db, actor, body): Promise<{ key: ApiKeyView; token: string }>`, `regenerateApiKey(db, actor, id)`, `updateApiKey(db, actor, id, patch)` (ricontrolla la regola sul perimetro VECCHIO e su quello NUOVO; rinomina → `display_name`), `revokeApiKey(db, actor, id)`.
- Errori: 400 `empty_perimeter`, `full_admin_not_allowed`, `invalid_expiry` (passata), `invalid_role_scope`; 403 `escalation` (con `permission`, `missing`), `forbidden`; 404 `not_found`; 409 `revoked` (modifica o rigenera una revocata).
- `setServiceUserRole(tx, serviceUserId, instanceRoleId: string | null)`: scrive `users.instance_role_id` (scelta o `api_key_base`); la chiamano create e update, nella stessa transazione di `api_keys.instance_role_id`.
- Ogni scrittura: `recordChange` coi tipi della Scelta 8 (oggetto `{ type: "api_key", id, label: nome }`, params `allProjects`, `projects` (numero), `projectRole`, `rateLimitPerMinute`), MAI token né hash.

| Rotta | `config.mcp` | `config.access` | Altro |
|---|---|---|---|
| `GET /api/api-keys` | `apiKeys.list` (read) | `user` | query `revoked` |
| `GET /api/api-keys/:id` | `apiKeys.get` (read) | `user` | 404 se invisibile |
| `POST /api/api-keys` | — (implicita `reauth`) | `user` | `reauth: true`, 201 `apiKeyCreatedSchema` |
| `POST /api/api-keys/:id/regenerate` | — (implicita `reauth`) | `user` | `reauth: true` |
| `PATCH /api/api-keys/:id` | `apiKeys.update` (write) | `user` | |
| `POST /api/api-keys/:id/revoke` | `apiKeys.revoke` (destructive) | `user` | 204 |
| `GET /api/projects/:projectId/api-keys` | `apiKeys.listForProject` (read) | project `project.settings.manage`, `fromParam("projectId")` | anche le `all_projects` |

Tutte con `config.api = { internal: "credentials" }` (l'hook arriva col Task 7, che lo aggiunge a `apiKeyRoutes`): una chiave non gestisce chiavi.

- [ ] **Step 1: test** in `api-keys.test.ts`: un full admin crea una chiave «tutti» → 201 col `token` `stw_key_…` e la usa; il token non compare in `GET` né nel registro (cerca la stringa nel jsonb di `change_log`); senza riconferma → 403 `reauth_required`, con un PAT → `session_required`; un Project Lead di A crea su A col Viewer → 201, con un ruolo d'istanza → 403 `forbidden` (manca `api_keys.manage`); un Developer con `project.settings.manage` dato a persona su A che chiede Project Lead → 403 `escalation`; ruolo d'istanza con `instance.full_admin` (anche personalizzato), da un full admin → 400 `full_admin_not_allowed`, nessuna riga in `api_keys` né `users`; `allProjects: false, projectIds: []` → 400 `empty_perimeter`; chiave su A+B vista da chi gestisce solo A: elenco con `canManage: false`, `projects` = [A], `hiddenProjectCount` = 1 se B gli è invisibile; PATCH/regenerate/revoke → 403; rigenerare: il token vecchio → 401, il nuovo passa; revocare: 401 alla richiesta dopo, `revokedAt` valorizzato, fuori dall'elenco salvo `revoked=include`, l'utente di servizio disattivato; PATCH su una revocata → 409 `revoked`; rinominare cambia il nome nella voce del registro e in `GET /api/people`; `GET /api/projects/<A>/api-keys` per un Developer senza `project.settings.manage` → 403; ogni scrittura lascia la voce d'istanza e una di progetto per ogni progetto del perimetro. In `find-actions-probes.test.ts`: «elenca le chiavi API» → `apiKeys.list`, «revoca una chiave API» → `apiKeys.revoke`.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/api-keys.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando più `src/auth/route-access.test.ts src/mcp-parity.test.ts src/mcp/find-actions-probes.test.ts src/mcp/lotto-fixtures.test.ts src/mcp/mcp-owned.test.ts src/routes/change-log-read.test.ts src/openapi.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): rotte delle chiavi API`.

### Task 7: La superficie pubblica e le rotte interne

**Chi:** S. **Aspetta:** Task 6.

**Files:**
- Create: `apps/server/src/api/public-surface.ts`, `apps/server/src/api/public-surface.test.ts`
- Modify: `apps/server/src/auth/access.ts` (`accessPreHandler`), e le rotte interne: con l'hook `markApiInternal` i plugin interamente interni (`inboxRoutes`, `chatRoutes`, `claudeConversationRoutes`, `claudeActionRoutes`, `claudeHelpRoutes`, `patRoutes`, `apiKeyRoutes`, `mcpRoutes`, `mePrefsRoutes`, `meClaudeRoutes`, `meSessionsRoutes`, `meEmailChangeRoutes`, i plugin di `/api/me/google`, `/api/me/mail*`, `/api/me/meetings`, `/api/me/calendar`, `meWaitingCustomersRoutes`); con `config.api` sulla rotta quelle sparse (`routes/auth.ts` tranne `GET /me`, `routes/home.ts` `/me/*`, `routes/alert-subscriptions.ts`, `routes/filters.ts` `/me/pinned-filters*`, `routes/day-arrangements.ts`, `routes/search.ts` `/history*`, i `…/follow` di `routes/tasks.ts` e `routes/product-docs.ts`, `routes/avatars.ts` se sotto `/me`).

**Interfaces — Produces:**
- `API_INTERNAL_REASONS = ["person", "mail_calendar", "notifications", "conversation", "credentials", "mcp_client"] as const`; `type RouteApi = { internal: (typeof API_INTERNAL_REASONS)[number] }`; `config.api?: RouteApi` (dichiarato con `declare module "fastify"` accanto, come `mcp`).
- `isPublicRoute(config: { mcp?: RouteMcp; api?: RouteApi } | undefined): boolean` = `isMcpAction(config.mcp) && config.api === undefined`.
- `markApiInternal(reason): (route: RouteOptions) => void`, hook `onRoute` che NON sovrascrive un `config.api` già dichiarato (forma di `vaultRoutes`).
- `accessPreHandler`: dopo `requireAuth` e il tetto, `user.apiKeyId !== undefined && !isPublicRoute(config)` → `403 api_key_not_allowed`, prima della riconferma.
- Il test di registro tiene, IN UN POSTO, la regola attesa `expectedInternal(method, url)` (elenco chiuso, in ordine): `owner: "mcp"` → `mcp_client`; `/api/inbox*` e `POST /api/inbox/:id/mute-type` → `notifications`; `/api/me/{mail,calendar,meetings,google}*` → `mail_calendar`; `/api/chat*`, `/api/claude/*` → `conversation`; `/api/pats*`, `/api/api-keys*`, `/api/projects/:projectId/api-keys` → `credentials`; `/api/me/*`, `/api/auth/*` (tranne `GET /api/auth/me`), `/api/search/history*`, ogni `…/follow` e `/follows` → `person`; tutto il resto con `mcp.action` → pubblico.

- [ ] **Step 1: test che falliscono.** `public-surface.test.ts`: ogni rotta con `mcp.action` ha `config.api` esattamente come `expectedInternal` (l'elenco delle discordanze è `[]`); i motivi stanno in `API_INTERNAL_REASONS`; nessuna rotta senza `mcp.action` dichiara `config.api`. Comportamento: con una chiave `GET /api/inbox` → 403 `api_key_not_allowed`, `GET /api/me/home` → 403, `GET /api/api-keys` → 403, `GET /api/auth/me` → 200 con `projectPermissions`, `GET /api/projects` → 200; lo stesso utente col PAT di una persona su `GET /api/inbox` → 200 (la classificazione non tocca i PAT).
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/api/public-surface.test.ts` → FAIL.
- [ ] **Step 3:** implementa; l'elenco delle discordanze del test guida le dichiarazioni.
- [ ] **Step 4:** stesso comando più `src/auth/route-access.test.ts src/mcp-parity.test.ts src/auth/api-key-auth.test.ts src/routes/api-keys.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): superficie pubblica dell'API per le chiavi`.

### Task 8: Livello dati dell'app (finto, seme, vero)

**Chi:** R. **Aspetta:** Task 1 (tipi), Task 6 (rotte, per il vero).

**Files:**
- Create: `apps/desktop/src/renderer/data/instance/apiKeys.ts` (tipi `ApiKeyView`, `ApiKeyInput` e il finto), `data/instance/apiKeys.test.ts`, `data/projectSettings/apiKeys.ts`, `data/backend/real/apiKeys.ts`, `data/backend/real/apiKeys.test.ts`, `data/revealedApiKey.ts` (forma di `revealedAgentKey.ts`)
- Modify: `data/instance/state.ts` (`apiKeys`), `data/instance/seed.ts`, `data/instance/index.ts`, `data/projectSettings/index.ts`, `data/admin/secrets.ts` (`GeneratedSecretKind` + `"api_key"`), `data/backend/real/instanceChat.ts` (`...liveApiKeys`), `data/backend/real/index.ts` (`projectSettings`: `...liveProjectApiKeys`), `data/backend/real/stubs.generated.ts` (`pnpm --filter @stubwise/desktop gen:stubs`), `data/model.ts` (`Person.isApiKey?: boolean`), `data/backend/real/people.ts` (`toPerson`), `data/backend/real/changelog.ts` (`viewOf`: attore `api_key` → `actorId` dell'utente di servizio), `data/assignable.ts` (mai una chiave), `domain/names.ts` (`actorName`), `data/queries/instance.ts` e `data/queries/projectSettings.ts` (hook)

**Interfaces — Produces** (finto e vero con la STESSA firma):
- `instance.listApiKeys({ includeRevoked }): Promise<ApiKeyView[]>`, `instance.getApiKey(id)`, `instance.createApiKey(input): Promise<InstanceResult<{ key: ApiKeyView; token: string }>>`, `instance.regenerateApiKey(id): Promise<InstanceResult<{ key: ApiKeyView; token: string }>>`, `instance.updateApiKey(id, patch): Promise<InstanceResult<{ key: ApiKeyView }>>`, `instance.revokeApiKey(id): Promise<InstanceResult>`; `projectSettings.listProjectApiKeys(projectId, { includeRevoked })`.
- Rifiuti tradotti: `reauth_required`, `forbidden`, `not_found`, `invalid` con motivo (`empty_perimeter`, `full_admin_not_allowed`, `invalid_expiry`, `escalation`), `revoked`.
- Il finto applica le regole del server (Scelte 3, 9, non-escalation con `can()`), chiede la riconferma con `reauthRefusal` come `createWebhook`, tiene il token in `admin/secrets.ts`.
- `actorName(t: T, person: Person | undefined): string` in `domain/names.ts`: per `isApiKey` `t("people.apiKey", { name })`.
- Seme: «Dashboard Acme» su AUD col Viewer, «Report direzione» su tutti col Developer, creati dall'admin del seme; una revocata.

- [ ] **Step 1: test.** `apiKeys.test.ts` (finto): i casi del Task 6 che non chiedono il server (escalation, `full_admin_not_allowed`, `empty_perimeter`, sola lettura con `canManage: false`, token una volta sola e mai nella lista, revoca); `real/apiKeys.test.ts`: rotte e traduzione degli errori, `apiKeys.list({ revoked: "include" })`; nel seme «ogni chiave ha un ruolo di progetto del seme» e «nessun token nel seme»; `assignable` non offre una persona `isApiKey`.
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/instance/apiKeys.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i test sopra più `src/renderer/data/seed.test.ts src/renderer/data/architecture.test.ts src/renderer/data/architecture.secrets.test.ts src/renderer/data/assignable.test.ts src/renderer/data/backend/real/changelog.test.ts src/renderer/data/changelog/catalogParity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): chiavi API nei dati`.

### Task 9: UI — Amministrazione e Progetto → Settings «Chiavi API»

**Chi:** R. **Aspetta:** Task 8.

**Files:**
- Create: `apps/desktop/src/renderer/pages/admin/integrations/ApiKeysPage.tsx`, `pages/admin/integrations/ApiKeyDialog.tsx` (crea e modifica), `pages/admin/integrations/ApiKeySecret.tsx` (il segreto una volta), `pages/settings/ApiKeysSettings.tsx`, `pages/admin/integrations/ApiKeys.test.tsx`, `pages/settings/ApiKeysSettings.test.tsx`, `apps/desktop/.impeccable/shape/api-keys.md`
- Modify: `data/routes.ts` (`ADMIN_SECTIONS` + `{ id: "api-keys", group: "instance" }`, `PROJECT_SETTINGS_SECTIONS` + `{ id: "api-keys" }` dopo `integration`), `data/adminSections.ts` (`sees`: `api-keys` con `api_keys.manage`; `projectSettingsAccess`: `"api-keys": writable(has("project.settings.manage"), settings, "manageProjectSettings")`; `INSTANCE_WRITES` + `api_keys.manage`), `pages/admin/AdminLayout.tsx`, `pages/settings/ProjectSettingsPage.tsx`, `data/integration.ts` (`admin` e `projectSettings`: `api-keys`), `pages/admin/ChangeEntry.tsx` e `pages/task/ActivityFeed.tsx` (`actorName`), `i18n/locales/{it,en}.json` (`admin.sections.api-keys`, `settings.sections.api-keys`, ramo `apiKeys.*`, `people.apiKey`)

**Comportamento:** elenco con nome, perimetro («Tutti i progetti» o i codici, «+N che non vedi»), ruolo di progetto, ruolo d'istanza, tetto, ultimo uso, scadenza; le revocate sotto un interruttore. Azioni (solo con `canManage`): crea, modifica (nome, perimetro, ruoli, tetto, scadenza), rigenera, revoca con conferma. Nel Progetto la creazione ha il progetto già scelto e niente ruolo d'istanza né «tutti»; nell'Amministrazione c'è tutto. Il segreto si mostra una volta, col bottone Copia e la frase «Non lo vedrai più: copialo ora» / «You won't see it again: copy it now»; chiuso il pannello non torna. Riconferma come `WebhooksPage` (`entry.reauth`). Una riga senza `canManage` è in sola lettura (`ViewOnly`). Gli errori parlano: `escalation` nomina il permesso che manca, `full_admin_not_allowed` dice «Una chiave non può essere amministratore dell'istanza: scegli un ruolo di progetto per tutti i progetti».

- [ ] **Step 1: test:** «un admin crea una chiave su tutti i progetti, vede il segreto una volta e poi la riga senza segreto»; «un Project Lead crea dalla sezione del progetto, il perimetro è il progetto»; «una chiave su due progetti, di cui uno non gestito: riga in sola lettura, nessun bottone»; «revocare chiede conferma e la riga sparisce dall'elenco attivo»; «chi non ha `api_keys.manage` non vede la voce dell'Amministrazione»; «nel registro una voce della chiave dice “Chiave Dashboard Acme”».
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/admin/integrations/ApiKeys.test.tsx` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i test sopra più `src/renderer/pages/settings/ProjectSettingsPage.test.tsx src/renderer/pages/admin/Audit.test.tsx src/renderer/data/integration.test.ts src/renderer/pages/ComingSoon.test.tsx src/renderer/emptyInstance.test.tsx src/renderer/data/routes.test.ts src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): sezione Chiavi API`.

### Task 10: Invariante, CLAUDE.md, rimandi, deploy-log

**Chi:** S. **Aspetta:** Task 7 e 9.

**Files:** Create `docs/invariants/api-keys.md`; Modify `CLAUDE.md` (indice delle invarianti: «Chiavi API → `docs/invariants/api-keys.md`» coi titoli; indice del deploy-log), `docs/invariants/permissions.md` (riga: la vista ha una terza fonte, `api_key`, esclusa dai lettori di persone), `docs/plans/integrazione-registro-rimandi.md` (sezione «API pubbliche, fetta 1 (7 dic 2026)»: tetto anche per i PAT; tetto in memoria per processo; il nome della chiave nella storia fuori da registro e attività), `docs/operations/deploy-log.md`.

Titoli dell'invariante: una chiave è un utente di servizio (`is_api_key`), mai una persona, e il test di registro lo tiene; il perimetro è una fonte della vista `project_access`, chi legge persone usa `projectAccessRowCounts`; il ruolo d'istanza sta sull'utente di servizio e non contiene mai `instance.full_admin`; non-escalation a creazione e modifica, gestire = la stessa regola su TUTTO il perimetro (`canManageApiKey`); il segreto esce una volta, solo dall'app, con la riconferma; superficie pubblica = azioni MCP meno `config.api.internal`, `403 api_key_not_allowed`; la revoca vale alla richiesta dopo; limite accettato: il tetto è in memoria, per processo.

- [ ] **Step 1:** voce di deploy-log **«API pubbliche, fetta 1: chiavi»**: migrazione 0259 (`users.is_api_key`, `api_keys`, `api_key_projects`, ruolo `api_key_base`, vista `project_access` ricreata, CHECK di `change_log`). Nessuna env. **Ordine**: backup; `server` (healthy, migrazione applicata); `worker` (`@stubwise/notifications` cambiato: destinatari e assegnatari; senza lavoro vivo, «Worker fail-on-restart»); `caddy`. **Rollback** — prima della discesa: `update api_keys set revoked_at = now() where revoked_at is null;` `update users set deactivated_at = now() where is_api_key and deactivated_at is null;` (il codice di prima conterebbe le righe `api_key` della vista come persone); `update change_log set actor_kind = 'user' where actor_kind = 'api_key';` e `delete from change_log where type like 'api_key.%' or type like 'project.api_key_%';` (il server di prima valida `actor.kind` e `type` con un enum chiuso: la pagina del registro fallirebbe). Poi `caddy` e `server` insieme, poi `worker`. Restano visibili, innocui: gli utenti di servizio come persone disattivate in People e il ruolo «Stubwise API key…» in Ruoli.
- [ ] **Step 2: commit** `docs: chiavi API (invariante, rimandi, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/schemas/api-keys.test.ts src/change-log.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/api-keys.test.ts src/reader.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0259.test.ts src/workspaces.test.ts`
- `pnpm --filter @stubwise/notifications exec vitest run src/workspace-access.test.ts src/publish.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/auth/api-key-rate-limit.test.ts src/auth/api-key-auth.test.ts src/auth/api-key-access.test.ts src/api-key-person-registry.test.ts src/services/api-key-people.test.ts src/routes/api-keys.test.ts src/api/public-surface.test.ts src/auth/route-access.test.ts src/auth/session.test.ts src/auth/access.test.ts src/routes/pat.test.ts src/routes/desktop-reauth.test.ts src/mcp-parity.test.ts src/mcp/find-actions-probes.test.ts src/mcp/lotto-fixtures.test.ts src/workspace-readers-registry.test.ts src/routes/change-log-read.test.ts src/openapi.test.ts`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/instance/apiKeys.test.ts src/renderer/data/backend/real/apiKeys.test.ts src/renderer/pages/admin/integrations/ApiKeys.test.tsx src/renderer/pages/settings/ApiKeysSettings.test.tsx src/renderer/data/seed.test.ts src/renderer/data/architecture.test.ts src/renderer/data/architecture.secrets.test.ts src/renderer/data/changelog/catalogParity.test.ts src/renderer/domain/access/access.test.ts src/renderer/data/integration.test.ts src/renderer/pages/ComingSoon.test.tsx src/renderer/i18n/parity.test.ts`
- `pnpm lint`
