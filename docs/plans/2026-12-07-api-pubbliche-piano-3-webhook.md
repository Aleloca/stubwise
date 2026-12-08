# Fetta 3 — Webhook delle chiavi API: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** ogni chiave API può avere fino a 10 webhook in uscita che
ricevono, firmati, gli eventi sui dati (task, richieste, commenti,
documentazione, rilasci) dei soli progetti che la chiave vede, col JSON
delle rotte GET dell'API.

**Architettura:** i trigger scrivono un'outbox NUOVA, `data_events`
(sorella di `automation_events`, non un suo allargamento). Il worker la
smista in `api_key_webhook_deliveries` (cursore proprio: `dispatched_at`) e
consegna: costruisce `data` chiedendo AL SERVER la rotta GET pubblica con
un token di resa breve che agisce COME LA CHIAVE (stessa forma, stesso
filtro dei permessi, valutato all'invio), firma con HMAC e fa una POST
con il client anti-SSRF spostato dal proxy delle immagini della posta.

**Tech stack:** Postgres (trigger plpgsql), Drizzle, Fastify + Zod,
worker Node, React 19 (renderer di `apps/desktop`, livelli finto e vero),
Starlight.

**Spec:** `docs/plans/2026-12-07-api-pubbliche-design.md`, sezione
«Webhook delle chiavi» (e «Le chiavi API» per chi gestisce). Indice e nomi
condivisi: `docs/plans/2026-12-07-api-pubbliche-piano.md`. **Aspetta** la
fetta 1 in `main` (`api_keys`, `api_key_projects`, `users.is_api_key`,
`SessionUser.apiKeyId`, `canManageApiKey`, la sorgente «tutti i progetti»
di `project_access`); NON aspetta la fetta 2.


## Riconciliazione con la fetta 1 (orchestratore, 7 dic 2026)

Il piano 1 è stato scritto in parallelo. Dove questo piano dice «il nome
della fetta 1, se diverso», valgono QUESTI (dal piano 1):
- Prefisso delle rotte: `/api/api-keys` (`/:id`, `/:id/regenerate`,
  `/:id/revoke`) e `GET /api/projects/:projectId/api-keys`. I webhook stanno
  sotto `/api/api-keys/:keyId/webhooks…`, come qui.
- Motivo interno delle rotte di gestione: `config.api = { internal:
  "credentials" }`.
- Kind del registro: la fetta 1 usa `api_key.*` (registro d'istanza) e
  `project.api_key_*` (registro dei progetti del perimetro esplicito); i kind
  dei webhook seguono la stessa doppia scrittura.
- Costruzione del `SessionUser` di una chiave: il piano 1 ha solo
  `findApiKeyUser(db, authorization)` (lookup per hash). Il Task 5 di questo
  piano ESTRAE da lì `apiKeySessionUser(db: Db, keyId: string):
  Promise<SessionUser | null>` (stessi filtri: non revocata, non scaduta,
  utente di servizio attivo) e lo usano entrambi; `findApiKeyUser` diventa
  lookup + quella funzione.
- App: il piano 1 NON crea una pagina di dettaglio della chiave (crea e
  modifica in un dialogo). I file del renderer di questo piano diventano:
  - dati: `data/instance/apiKeyWebhooks.ts` (+ test) accanto a
    `data/instance/apiKeys.ts`, il vero in `data/backend/real/apiKeyWebhooks.ts`,
    gli hook in `data/queries/instance.ts`; il segreto una volta con
    `data/admin/secrets.ts` (`GeneratedSecretKind` + `"api_key_webhook"`);
  - pagine: `pages/admin/integrations/ApiKeyPage.tsx` (dettaglio NUOVO della
    chiave, sotto-rotta della sezione `api-keys`, raggiungibile dalla riga
    nell'Amministrazione E da `pages/settings/ApiKeysSettings.tsx` per chi
    gestisce la chiave), `ApiKeyWebhooks.tsx`, `ApiKeyWebhookPage.tsx`,
    `WebhookDeliveries.tsx` nella stessa cartella.
- `createApiKey` (fixture dei test del server) è quella del piano 1, in
  `apps/server/src/test/fixtures.ts`.

## Scelte del piano (decise qui, motivate)

1. **`data_events` sorella, non `automation_events` allargata.** Quella
   tabella ha UN consumatore che marca `consumed_at` e cancella dopo 7
   giorni; i suoi trigger sono tarati sulle automazioni e TACCIONO dove una
   dashboard vuole sapere: una task nata chiusa («Già fatta», 0256), una
   task aggiornata senza entrare in `closed`, gli spostamenti di massa degli
   stati (`routes/project-statuses.ts` apre con `stubwise.automation_events
   = 'off'` apposta). Contiene anche righe senza progetto (`mail_received`,
   `source_event`) e un ordine Q5 che ai webhook non serve. Allargarla
   significherebbe toccare la semantica di un motore che funziona; una
   sorella ha i suoi tipi (testo con CHECK, niente enum: nessun `ALTER TYPE`
   a ogni tipo nuovo) e il suo interruttore, `stubwise.data_events = 'off'`,
   che usano SOLO migrazioni e backfill, non gli scrittori di massa che
   sono gesti di qualcuno.
2. **Il cursore proprio è `data_events.dispatched_at`**, scritto dal solo
   smistamento dei webhook (advisory lock come il consumatore delle
   automazioni). Un cursore numerico (`seq > ultimo`) perderebbe le righe
   di una transazione che committa DOPO una più giovane.
3. **`data` si costruisce dal server, via HTTP, come la chiave.** I loader
   (`loadTaskViews`, `requestView`, `getRelease`, `productPageByCode`, la
   rotta delle pagine Docs, `loadCommentProjection`) sono tutti in
   `apps/server` e il worker non può importarli. Spostarli in un package
   è un trasloco di mezzo server; chiamare la rotta dà la stessa forma PER
   COSTRUZIONE e passa dalla stessa funzione dei permessi
   (`projectPermissionsFor`) e dalla superficie pubblica della fetta 1.
   Precedente: il ponte della chat (`apps/worker/src/claude-chat/bridge.ts`,
   token emesso dal worker, `findChatToolUser` + allowlist sul server).
   Qui il token è senza tabella: HMAC con una chiave derivata da
   `ENCRYPTION_KEY` (già uguale fra server e worker), durata 60 s.
4. **Niente redirect**: una risposta 3xx è un fallimento (`redirect`). Una
   POST che segue un 302 diventa una GET, e così ogni hop è «controllato»
   nel modo più stretto. **Solo la porta 443** (la regola di
   `checkImageUrl`).
5. **Tentativi**: 1 subito + 7 alle distanze `1′, 5′, 30′, 2 h, 5 h, 8 h,
   8 h` (≈ 23 h 36′), poi `failed`. Un 410 è `failed` subito. **Spegnimento
   automatico**: nessun 2xx da 24 h **e** almeno 10 tentativi falliti di
   fila. **Retention**: consegne 30 giorni, `data_events` smistati 7 giorni.
6. **Un `*.updated` in attesa basta**: lo smistamento non crea una seconda
   consegna `*.updated` per lo stesso webhook e oggetto se ce n'è una
   `pending` mai tentata (`data` si costruisce all'invio: porterebbe lo
   stesso stato). Senza, l'editor dei documenti di prodotto ne farebbe una
   per salvataggio.
7. **Campo in più nell'involucro**: `changes?: string[]` sui `*.updated`
   (i campi API cambiati, congelati dal trigger: all'invio non si
   ricostruiscono). Additivo rispetto a `{ id, type, occurredAt, projectId,
   data }` del design.

## Vincoli globali

- Tutto ciò che l'utente legge in **italiano e inglese** (app); la guida è
  solo inglese (`apps/docs` ha la sola locale `en`). Commenti e documenti in
  italiano.
- I nomi condivisi del piano generale NON si rinominano: `api_keys`,
  `api_key_projects`, `users.is_api_key`, `SessionUser.apiKeyId`,
  `canManageApiKey(db, actor, keyId)`, `api_keys.manage`, `stw_key_`,
  `api_key_webhooks`, `api_key_webhook_deliveries`, consegna nel worker.
- Ogni rotta dichiara `config.access` e `config.mcp` (o un'esclusione); le
  rotte che restituiscono un segreto dichiarano `reauth: true` e NIENTE
  `mcp` (esclusione implicita, come `POST /api/settings/webhooks`).
- Segreto del webhook: `whsec_` + 32 byte casuali base64url, a riposo con
  `encrypt` di `packages/db/src/secrets.ts`, in chiaro SOLO nella risposta
  di creazione e di rigenerazione. Mai in log, elenchi, registro,
  `last_error`, payload MCP.
- L'URL di un webhook non entra nel registro delle modifiche (solo l'host)
  e nel catalogo MCP è `redact`.
- Firma: `webhookSignature(secret, body, unixSeconds)` di
  `packages/notifications/src/webhooks.ts`, header `x-stubwise-signature:
  t=<unix>,v1=<hex>`; più `x-stubwise-event`, `x-stubwise-delivery`,
  `user-agent: Stubwise-Webhooks/1`, `content-type: application/json`.
- Consegna almeno una volta: chi riceve deduplica su `id` (l'evento).
  L'ordine fra eventi non è garantito.
- 404 `not_found` per una chiave o un webhook che chi chiama non può gestire
  (i dettagli di una chiave sono di chi la gestisce su tutto il perimetro).
- Migrazioni: le ultime in `main` sono della fetta 1 (oggi `0258`; la
  fetta 1 ne aggiunge almeno una). I numeri qui (0260, 0261) si rinumerano
  al merge; il `when` del journal va DOPO l'ultimo. Un `ALTER TYPE … ADD
  VALUE` in una migrazione sua, mai usato nello stesso batch.
- Nessuno aggira i trigger (`session_replication_role`, `DISABLE TRIGGER`):
  lo controlla già `packages/db/src/automation-triggers-bypass.test.ts`.

## Review Focus

1. Un aggiornamento che non cambia nulla di pubblico (il `view_count` di
   una pagina Docs, `occurrences` dell'ingestione, una rigenerazione dei
   Docs con lo stesso testo) non produce eventi. Test nel Task 2.
2. Una chiave ristretta DOPO l'evento (progetto tolto dal perimetro, ruolo
   abbassato, chiave revocata): le consegne in attesa diventano `skipped`,
   nessuna POST. Test nel Task 7.
3. Un URL che al momento dell'invio risolve su un indirizzo privato (DNS
   rebinding) o risponde 3xx verso l'interno: `failed`, nessuna connessione
   all'interno. Test nel Task 4 e nel Task 7.
4. Lo spostamento di massa degli stati (con la GUC delle automazioni
   spenta) produce un `task.updated` per task; una migrazione con
   `stubwise.data_events = 'off'` nessuno. Test nel Task 2.
5. Il server che non risponde alla resa (5xx, timeout) non conta come
   fallimento del destinatario: niente contatori, niente spegnimento. Test
   nel Task 7.

---

### Task 1: Contratto

**Chi:** S. **Aspetta:** fetta 1. **Sblocca:** R (Task 9–10), Task 2–8.

**Files:**
- Create: `packages/shared/src/data-events.ts`, `packages/shared/src/data-events.test.ts`, `packages/shared/src/schemas/api-key-webhooks.ts`, `packages/shared/src/schemas/api-key-webhooks.test.ts`
- Modify: `packages/shared/src/change-log.ts` (`CHANGE_LOG_TYPES`, `CHANGE_DATA_SCHEMAS`), `packages/shared/src/index.ts`
- Create: `packages/api-client/src/endpoints/api-key-webhooks.ts`, `packages/api-client/src/endpoints/api-key-webhooks.test.ts`; Modify `packages/api-client/src/client.ts` (gruppo `apiKeyWebhooks`)

**Interfaces — Produces:**
- `DATA_EVENT_TYPES` (elenco chiuso, ordine stabile) e `DataEventType`:

| tipo | nasce da | `data` all'invio (rotta GET) |
|---|---|---|
| `task.created` / `task.updated` | `tickets` | `GET /api/tasks/by-code/:code` (`taskViewSchema`) |
| `task.deleted` | `tickets` AFTER DELETE | congelato `{ id, code, title }` |
| `request.created` / `request.updated` | `backlog_items` | `GET /api/requests/:id` (`projectRequestViewSchema`) |
| `comment.created` / `comment.updated` | `comments` | `GET /api/tickets/:ticketId/comments/:commentId` (nuova, Task 5) |
| `comment.deleted` | `comments`, `deleted_at` da null a valorizzato | congelato `{ id, taskId }` |
| `doc_page.created` / `doc_page.updated` | `doc_pages` visibili, `repositories.current_doc_generation_id` | `GET /api/repositories/:repositoryId/docs/pages/:slug` |
| `doc_page.deleted` | idem | congelato `{ repositoryId, slug, title }` |
| `product_page.created` / `product_page.updated` | `product_pages` | `GET /api/product-pages/by-code/:code` |
| `product_page.deleted` | `product_pages` AFTER DELETE | congelato `{ id, title }` |
| `release.created` | `releases` AFTER INSERT (merge di PR o push) | `GET /api/releases/:code` |
| `release.note_published` | `release_notes_written` AFTER INSERT con `release_id` | `GET /api/release-notes/:id` |
| `webhook.ping` | la rotta di prova (Task 6), mai un trigger | `{ webhookId }` |

  Per ogni tipo, `DATA_EVENT_CATALOG[type] = { group: "tasks"|"requests"|"comments"|"docs"|"releases"|"ping", deletion: boolean, readPermission: ProjectPermission | null }` (`null` = basta essere membri; `doc_page.*` = `docs.view`, quello di `onRepository("docs.view")`).
- `WEBHOOK_RENDER_ROUTES: ReadonlySet<string>` = le sei rotte GET della tabella (pattern Fastify) — l'allowlist del token di resa.
- `WEBHOOK_LIMIT_PER_KEY = 10`, `WEBHOOK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 18_000_000, 28_800_000, 28_800_000]`, `WEBHOOK_DISABLE_AFTER = { failures: 10, hours: 24 }`, `WEBHOOK_DELIVERY_RETENTION_DAYS = 30`, `DATA_EVENT_RETENTION_DAYS = 7`.
- `dataEventEnvelopeSchema` = `{ id: uuid, type, occurredAt: iso, projectId: uuid, changes: string[].optional(), data: unknown }`.
- `apiKeyWebhookViewSchema` = `{ id, apiKeyId, name, url, events: DataEventType[], enabled, disabledReason: "manual"|"failures"|null, consecutiveFailures, lastSuccessAt|null, lastFailureAt|null, secretRotatedAt, createdBy: { id, name }|null, createdAt }`; `apiKeyWebhookWithSecretSchema` = vista + `secret`.
- `createApiKeyWebhookBodySchema` = `{ name (1–80), url (https, ≤2000), events (≥1, unici) }`; `updateApiKeyWebhookBodySchema` = `{ name?, url?, events?, enabled? }`.
- `apiKeyWebhookDeliverySchema` = `{ id, eventId, eventType, projectId, status: "pending"|"sent"|"failed"|"skipped", skipReason: "not_visible"|"gone"|"webhook_disabled"|"key_inactive"|null, attempts, nextAttemptAt|null, lastStatusCode|null, lastError: string|null, durationMs|null, resendOf|null, createdAt, sentAt|null }`; elenco `{ items, nextCursor }`, query `{ status?, cursor?, limit? (≤100) }`.
- Change-log (stesso ambito e permesso di lettura delle voci `api_key.*` della fetta 1): `api_key.webhook_created`, `api_key.webhook_updated`, `api_key.webhook_deleted`, `api_key.webhook_secret_rotated`.
- api-client, gruppo `apiKeyWebhooks`: `list(keyId)`, `get(keyId, webhookId)`, `create(keyId, body)`, `update(keyId, webhookId, body)`, `rotateSecret(keyId, webhookId)`, `remove(keyId, webhookId)`, `test(keyId, webhookId)`, `deliveries(keyId, webhookId, query)`, `resend(keyId, webhookId, deliveryId)`.

- [ ] **Step 1: test.** `data-events.test.ts`: ogni tipo ha una voce in `DATA_EVENT_CATALOG`; i tipi `deletion` sono esattamente `task.deleted, comment.deleted, doc_page.deleted, product_page.deleted`; `WEBHOOK_RETRY_DELAYS_MS` somma fra 23 e 24 h. `api-key-webhooks.test.ts`: `url` `http://x` rifiutato; `events: []` rifiutato; una vista SENZA `disabledReason` si legge con `null`. `api-key-webhooks.test.ts` dell'api-client: i nove metodi su `/api/api-keys/:keyId/webhooks…` (il prefisso delle chiavi della fetta 1: se diverso, quello) con metodo e corpo giusti.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/data-events.test.ts src/schemas/api-key-webhooks.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** build di shared; i test sopra, `src/change-log.test.ts`, `src/schemas/load-isolated.test.ts`; nell'api-client `src/endpoints/api-key-webhooks.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto dei webhook delle chiavi`.

### Task 2: Migrazione 0260 — outbox, tabelle e trigger

**Chi:** S. **Aspetta:** fetta 1 (FK su `api_keys`).

**Files:** Create `packages/db/drizzle/0260_api_key_webhooks.sql`, `packages/db/src/migration-0260.test.ts`, `packages/db/src/data-events-triggers.test.ts`; Modify `packages/db/src/schema.ts`, `packages/db/drizzle/meta/_journal.json`, `packages/db/src/automation-triggers-bypass.test.ts` (la GUC `stubwise.data_events` solo dentro `packages/db/drizzle/`).

**Interfaces — Produces:**
- `data_events`: `id` uuid pk, `type` text CHECK in `DATA_EVENT_TYPES` (senza `webhook.ping`), `project_id` uuid NOT NULL **senza FK** (una cancellazione a cascata del progetto scrive ancora i suoi eventi), `object_id` uuid, `payload` jsonb (fotografia: identità per la resa — `code`, `repositoryId`/`slug`, `ticketId` — più `changes` e, per le cancellazioni, i campi congelati), `txid` bigint default `txid_current()`, `occurred_at` default `clock_timestamp()`, `dispatched_at`; indice parziale su `occurred_at` `where dispatched_at is null`.
- `data_publish_event(p_type text, p_project uuid, p_object uuid, p_payload jsonb)`: esce se `current_setting('stubwise.data_events', true) = 'off'` o se NESSUN `api_key_webhooks` acceso ha `p_type` in `events` (un'istanza senza webhook non accumula righe; un webhook acceso dopo non riceve il passato).
- `api_key_webhooks`: `id`, `api_key_id` → `api_keys` cascade, `name`, `url`, `events` text[], `secret_encrypted`, `enabled` (default true), `disabled_reason` CHECK in (`manual`,`failures`) null, `consecutive_failures` int default 0, `first_failure_at`, `last_success_at`, `last_failure_at`, `secret_rotated_at`, `created_by_user_id` → users set null, `created_at`, `updated_at`; indice su `api_key_id`; indice GIN su `events` `where enabled`.
- `api_key_webhook_deliveries`: `id`, `webhook_id` → cascade, `event_id` uuid (nessuna FK: gli eventi si potano prima), `event_type`, `project_id`, `object_id`, `event_payload` jsonb (la fotografia, per rinviare dopo la potatura), `occurred_at`, `status` CHECK, `skip_reason` CHECK, `attempts`, `next_attempt_at`, `last_status_code`, `last_error` (codice breve, mai il corpo della risposta), `duration_ms`, `resend_of` → self set null, `created_at`, `sent_at`; UNIQUE `(webhook_id, event_id) where resend_of is null`; indice `(next_attempt_at) where status = 'pending'`; indice `(webhook_id, created_at desc)`.
- Trigger (nomi `<tabella>_data_event[_<op>]`), campi «pubblici» dichiarati in UNA lista per tabella dentro la funzione, coi nomi API come `changes`:
  - `tickets`: INSERT → `task.created` (anche nata chiusa); UPDATE → `task.updated` se cambia almeno uno fra `title, body, type, priority, status_id, assignee_id, planned_week, due_date, department_id, milestone_id, labels, effort, client_id, closed_at` (nomi in `changes`: i campi di `taskViewSchema`); DELETE → `task.deleted` (con `code` = codice del progetto + numero).
  - `backlog_items`: INSERT con `merged_into_id IS NULL` → `request.created`; UPDATE su `title, document, status, urgency, effort, risk, client_id, merged_into_id, request_count` → `request.updated`.
  - `comments` (progetto dal ticket): INSERT → `comment.created`; UPDATE con `deleted_at` da null a valorizzato → `comment.deleted`; altrimenti `body` cambiato → `comment.updated`.
  - `doc_pages` (progetto = `repositories.project_id`; se null, niente): una riga è VISIBILE se `generation_id IS NULL` o è la `current_doc_generation_id` del repository (la regola della rotta GET, `routes/docs.ts:982`). INSERT/UPDATE/DELETE di una riga visibile: `title`/`body` cambiati → `doc_page.updated` (`.created` se non c'era una pagina visibile con quello slug); DELETE dell'ultima visibile con quello slug → `doc_page.deleted`. `repositories` AFTER UPDATE OF `current_doc_generation_id`: confronto per slug fra generazione vecchia e nuova (più le manuali) → `created` per gli slug nuovi, `updated` per `title`/`body` diversi, `deleted` per gli spariti; nessun evento per una pagina identica.
  - `product_pages`: INSERT → `.created`; UPDATE su `title, blocks, parent_id, order` → `.updated`; DELETE → `.deleted`.
  - `releases` INSERT → `release.created`; `release_notes_written` INSERT con `release_id IS NOT NULL` → `release.note_published`.
- La migrazione apre con `SELECT set_config('stubwise.data_events', 'off', true);`.

- [ ] **Step 1: test.** `migration-0260.test.ts`: le tre tabelle e i CHECK; un webhook `enabled` con `events = '{task.created}'` → un INSERT di ticket scrive UN evento, un INSERT di richiesta nessuno; nessun webhook acceso → nessuna riga; cancellare la chiave cancella webhook e consegne. `data-events-triggers.test.ts` (un webhook acceso su tutti i tipi): «UPDATE del solo `updated_at`/`occurrences` → nessun evento»; «`status_id` e `assignee_id` → un `task.updated` con `changes` = i due campi»; «UPDATE di massa di `status_id` con `stubwise.automation_events = 'off'` → un evento per task»; «con `stubwise.data_events = 'off'` → nessuno»; «task nata in uno stato `closed` → `task.created`»; «DELETE del progetto → `task.deleted` per le sue task, senza errore di FK»; «commento cancellato (body `''`, `deleted_at`) → solo `comment.deleted`»; «`view_count` di una pagina Docs → niente»; «nuova generazione con UNA pagina cambiata, una nuova, una sparita e una uguale → un `updated`, un `created`, un `deleted`, niente per l'uguale»; «pagina di una generazione NON corrente → niente»; «nota di storico (`release_id` null) → niente».
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0260.test.ts src/data-events-triggers.test.ts` → FAIL.
- [ ] **Step 3:** migrazione a statement separati; schema Drizzle (`dataEvents`, `apiKeyWebhooks`, `apiKeyWebhookDeliveries`).
- [ ] **Step 4:** i due file, più `src/automation-triggers-bypass.test.ts` e `src/migration-0169.test.ts` (nessuna valanga) → PASS.
- [ ] **Step 5: commit** `feat(db): outbox degli eventi sui dati e tabelle dei webhook (0260)`.

### Task 3: Avviso «webhook spento» (`notification_kind`, 0261)

**Chi:** S. **Aspetta:** Task 2.

**Files:** Create `packages/db/drizzle/0261_api_key_webhook_disabled.sql` (solo `ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'api_key.webhook_disabled';`), `packages/db/src/migration-0261.test.ts`; Modify `packages/db/src/schema.ts` (`notificationKind`), `packages/db/src/enum-parity.test.ts`, `packages/shared/src/schemas/notification.ts` (`notificationKindSchema`), `packages/notifications/src/routing.ts` (`AUDIENCE_FOR_KIND` = `account_owner`, `PERMISSION_FOR_KIND` = `null`), `packages/notifications/src/format.ts` (evento `{ kind, keyName, webhookName, host, reason }`, emoji, chiavi i18n, `sampleEvents`), `packages/notifications/src/dispatch.ts`, `packages/notifications/src/push/payload.ts`, `packages/i18n/src/catalog.ts` (`push.title.api_key.webhook_disabled` it/en), `apps/desktop/src/renderer/i18n/locales/{it,en}.json`, `apps/desktop/src/renderer/data/seed/notifications.ts`. Segui il commit della `closure.applied` (0253) per l'elenco completo.

**Interfaces — Produces:** `publishWebhookDisabled(db, { webhookId, recipientUserId })` in `packages/notifications/src/api-key-webhook-notice.ts` — `publishNotification(db, event, { projectId: undefined, accountUserId })`; `url` = la pagina del webhook nell'app (la rotta del Task 10).

- [ ] **Step 1: test** in `migration-0261.test.ts` (il valore esiste) e in `packages/notifications/src/api-key-webhook-notice.test.ts`: «la card va SOLO a `recipientUserId`»; «il testo nomina chiave, webhook e host, mai l'URL intero».
- [ ] **Step 2:** `pnpm --filter @stubwise/notifications exec vitest run src/api-key-webhook-notice.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** quel file, `src/routing.test.ts`, `src/publish-catalog.test.ts`; `pnpm --filter @stubwise/db exec vitest run src/migration-0261.test.ts src/enum-parity.test.ts`; `pnpm --filter @stubwise/server exec vitest run src/notification-kinds.test.ts`; `pnpm --filter @stubwise/desktop exec vitest run src/renderer/i18n/parity.test.ts src/renderer/data/notifications.known.test.ts` → PASS.
- [ ] **Step 5: commit** `feat: avviso del webhook di una chiave spento (0261)`.

### Task 4: Client HTTPS verso l'esterno, anti-SSRF

**Chi:** S. **Aspetta:** niente.

**Files:**
- Create: `packages/notifications/src/net/public-address.ts` (da `apps/server/src/mail-images/address.ts`: `isBlockedAddress`, e `checkPublicHttpsUrl(raw)` = `checkImageUrl` generalizzato), `packages/notifications/src/net/public-https.ts` (dalla parte generica di `fetch.ts`: risoluzione A/AAAA con `Resolver`, connessione all'IP già controllato con SNI/Host del nome, agente senza keep-alive), `packages/notifications/src/net/public-https.test.ts`
- Modify: `apps/server/src/mail-images/address.ts` e `fetch.ts` (riusano i moduli spostati; i loro test restano verdi INVARIATI), `packages/notifications/src/index.ts` (NON `pure.ts`: `pure.test.ts` rifiuta i built-in Node)
- **Esteso dal maintainer (7 dic 2026): anche i webhook in uscita di oggi.**
  Modify `packages/notifications/src/webhooks.ts` (l'invio passa da
  `postPublicHttps`: niente indirizzi privati/loopback, redirect = errore,
  porta 443 come i webhook delle chiavi) e la validazione dell'URL alla
  creazione/modifica in `apps/server/src/routes/outgoing-webhooks.ts` (e la
  «prova» del webhook) con `checkPublicHttpsUrl`; un URL rifiutato è 400
  `url_not_public`. Test: un webhook verso `https://127.0.0.1/…` e uno che
  risponde 302 falliscono senza raggiungere la destinazione. Voce nel
  deploy-log: un webhook già salvato verso un indirizzo interno smette di
  consegnare (la prova lo mostra).

**Interfaces — Produces:**
- `checkPublicHttpsUrl(raw: string): { ok: true; url: URL; host: string; literal: string|null } | { ok: false; reason: "invalid"|"scheme"|"port"|"credentials"|"host"|"address" }`.
- `postPublicHttps(input: { url: string; headers: Record<string,string>; body: string; timeoutMs: number }, deps?: PublicHttpsDeps): Promise<{ ok: true; status: number; durationMs: number } | { ok: false; error: "invalid_url"|"blocked_address"|"dns"|"timeout"|"tls"|"connection"|"redirect"; durationMs: number }>` — mai lancia; legge al più 64 KB della risposta e la scarta; un 3xx è `redirect`.
- `resolvePublicHost(host: string, deps?): Promise<{ ok: true } | { ok: false; error: "dns"|"blocked_address" }>` (per la validazione alla creazione).

- [ ] **Step 1: test** in `public-https.test.ts` (deps finte): «nome che risolve anche su `10.0.0.1` → `blocked_address`, nessuna connessione»; «`169.254.169.254` letterale → `invalid_url`/`address`»; «302 verso `https://example.com` → `redirect`, nessun secondo hop»; «porta 8443 → `port`»; «200 → `ok` con lo status»; «la connessione va all'IP risolto e porta `Host` del nome»; «timeout → `timeout`».
- [ ] **Step 2:** `pnpm --filter @stubwise/notifications exec vitest run src/net/public-https.test.ts` → FAIL.
- [ ] **Step 3:** sposta e generalizza; il proxy delle immagini importa da `@stubwise/notifications`.
- [ ] **Step 4:** quel file, `src/pure.test.ts`; `pnpm --filter @stubwise/server exec vitest run src/mail-images/address.test.ts src/mail-images/fetch.test.ts` → PASS.
- [ ] **Step 5: commit** `refactor: client HTTPS anti-SSRF condiviso fra proxy delle immagini e webhook`.

### Task 5: Token di resa e rotte lette come la chiave (server)

**Chi:** S. **Aspetta:** Task 1.

**Files:**
- Create: `packages/db/src/webhook-render-token.ts`, `packages/db/src/webhook-render-token.test.ts`, `apps/server/src/auth/webhook-render.test.ts`
- Modify: `packages/db/src/index.ts`, `apps/server/src/auth/session.ts` (`findWebhookRenderUser`, provato in `requireAuth` PRIMA del PAT e della chiave), `apps/server/src/auth/access.ts` (`accessPreHandler`: un utente di resa passa SOLO su `WEBHOOK_RENDER_ROUTES`, altrimenti 403 `render_route_not_allowed`), il limitatore di chiamate della fetta 1 (salta `webhookRender`), `apps/server/src/routes/comments.ts` (`GET /:commentId`), `apps/server/src/services/comments.ts`, `apps/server/src/routes/comment-get.test.ts` (nuovo), `apps/server/src/mcp/find-actions-probes.test.ts`

**Interfaces — Produces:**
- `issueWebhookRenderToken(encryptionKey: Buffer, apiKeyId: string, ttlMs = 60_000): string` → `stw_whr_<apiKeyId>.<expUnix>.<hmac base64url>`, HMAC-SHA256 con chiave `hkdfSync("sha256", encryptionKey, "", "stubwise-webhook-render", 32)`; `verifyWebhookRenderToken(encryptionKey, token): { apiKeyId: string } | null` (confronto in tempo costante; scaduto o `exp` oltre `now + 120 s` → null).
- `SessionUser.webhookRender?: true`. `findWebhookRenderUser(db, authorization, encryptionKey): Promise<SessionUser|null>`: verifica il token, poi la chiave (non revocata, non scaduta, utente di servizio attivo) e costruisce il `SessionUser` con la STESSA funzione della fetta 1 per una chiave (`apiKeyId` valorizzato: superficie pubblica e permessi identici a una chiamata della chiave). Nessuna `sessionId`: mai riconferma. Non è una porta che dà un token (lo emette il worker, come `stw_chat_`).
- `GET /api/tickets/:ticketId/comments/:commentId` → `ticketCommentSchema`, `onTicket("member")`, `mcp: { action: "comments.get", effect: "read" }`; un commento di un altro ticket → 404.

- [ ] **Step 1: test.** `webhook-render-token.test.ts`: andata e ritorno; un byte cambiato → null; scaduto → null; chiave di cifratura diversa → null. `webhook-render.test.ts`: «la resa di `/api/tasks/by-code/:code` dà lo stesso JSON della stessa GET con `stw_key_`»; «una task di un progetto fuori dal perimetro → 404»; «chiave revocata → 401»; «`PATCH /api/tasks/:id` col token di resa → 403 `render_route_not_allowed`»; «cento letture di resa non consumano il tetto della chiave». `comment-get.test.ts`: il commento singolo, quello di un altro ticket 404.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/auth/webhook-render.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i file sopra, `src/mcp-parity.test.ts`, `src/auth/route-access.test.ts`, `src/auth/access.test.ts`; `pnpm --filter @stubwise/db exec vitest run src/webhook-render-token.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): resa dei payload dei webhook come la chiave`.

### Task 6: Servizio e rotte dei webhook (server)

**Chi:** S. **Aspetta:** Task 1, 2, 4.

**Files:** Create `apps/server/src/services/api-key-webhooks.ts`, `apps/server/src/routes/api-key-webhooks.ts`, `apps/server/src/routes/api-key-webhooks.test.ts`; Modify `apps/server/src/app.ts` (sotto il prefisso delle chiavi della fetta 1), `apps/server/src/mcp-parity.test.ts` (se serve fra gli `INNOCENT_NAMES`: `secretRotatedAt`), `apps/server/src/auth/route-access.test.ts` (elenco delle riconferme), `apps/server/src/auth/reauth.test.ts` (`ROUTES`), `apps/server/src/mcp/find-actions-probes.test.ts`.

**Interfaces — Produces:** `listKeyWebhooks(db, actor, keyId)`, `getKeyWebhook`, `createKeyWebhook(db, actor, keyId, body, encryptionKey)`, `updateKeyWebhook`, `rotateKeyWebhookSecret`, `deleteKeyWebhook`, `queueKeyWebhookPing`, `listKeyWebhookDeliveries`, `resendKeyWebhookDelivery`. Ognuna apre con `canManageApiKey(db, actor, keyId)` → altrimenti 404 `not_found` (anche per una chiave che chi chiama vede in sola lettura, e per una chiamata fatta CON una chiave).

| Rotta (`/api/api-keys/:keyId/webhooks…`) | `mcp` | note |
|---|---|---|
| `GET /` | `apiKeys.webhooks` read, `redact: ["[].url"]` | |
| `POST /` | — (`reauth: true`) | 201 `apiKeyWebhookWithSecretSchema`; 409 `webhook_limit` oltre 10; URL: `checkPublicHttpsUrl` + `resolvePublicHost` → 400 `invalid_url`/`blocked_address` |
| `GET /:webhookId` | `apiKeys.webhook` read, `redact: ["url"]` | |
| `PATCH /:webhookId` | `apiKeys.updateWebhook` write, `partialReauth: true`, `redact: ["url"]` | cambiare `url` chiede la riconferma (come `settings.updateWebhook`); `enabled: true` azzera contatori e `disabled_reason`; `enabled: false` → `manual` |
| `POST /:webhookId/secret` | — (`reauth: true`) | rigenera, restituisce il segreto |
| `DELETE /:webhookId` | `apiKeys.deleteWebhook` destructive | |
| `POST /:webhookId/test` | `apiKeys.testWebhook` write | accoda una consegna `webhook.ping` (`event_id` nuovo); 409 `webhook_disabled` |
| `GET /:webhookId/deliveries` | `apiKeys.webhookDeliveries` read | ultimi 30 giorni, cursore |
| `POST /:webhookId/deliveries/:deliveryId/resend` | `apiKeys.resendWebhookDelivery` write | nuova consegna `pending` con `resend_of`, stessa `event_id`/`event_payload`; 409 `webhook_disabled` |

Tutte dichiarano anche la classificazione interna della fetta 1 per la gestione delle chiavi (`config.api = { internal: … }`, lo stesso motivo delle rotte `/api/api-keys`). Ogni scrittura fa `recordChange` con i kind del Task 1; `data` porta nome, host ed eventi, mai URL né segreto.

- [ ] **Step 1: test** in `api-key-webhooks.test.ts`: «chi gestisce la chiave crea un webhook e riceve il segreto UNA volta: GET e elenco portano solo `secretRotatedAt`»; «chi gestisce uno solo dei progetti di una chiave su due → 404 su ogni rotta»; «un PAT su `POST /` → `session_required` (riconferma)»; «`http://`, porta 8443, `localhost`, un nome che risolve su `127.0.0.1` → 400»; «l'11° → 409»; «`PATCH` dei soli `events` senza riconferma passa, di `url` no»; «riaccendere azzera `consecutiveFailures`»; «il registro non contiene l'URL né `whsec_`»; «resend di una consegna `failed` crea una `pending` con `resendOf`»; «chiamata con `stw_key_` → rifiutata».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/api-key-webhooks.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** quel file, `src/mcp-parity.test.ts`, `src/auth/route-access.test.ts`, `src/auth/reauth.test.ts`, `src/routes/change-log-read.test.ts`; probe «webhook di una chiave API» → `apiKeys.webhooks` in `src/mcp/find-actions-probes.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): webhook delle chiavi API`.

### Task 7: Smistamento e consegna nel worker

**Chi:** S. **Aspetta:** Task 2, 3, 4, 5.

**Files:**
- Create: `apps/worker/src/key-webhooks/fanout.ts`, `deliver.ts`, `render.ts`, `poller.ts`, e i test `fanout.test.ts`, `deliver.test.ts`
- Modify: `apps/worker/src/index.ts` (avvio accanto a `startDeliveriesPoller`), `apps/worker/src/config.ts` (`KEY_WEBHOOKS_POLL_SECONDS` default 5 → `keyWebhooksPollSeconds`; `WEBHOOK_SERVER_URL` default `http://server:3000` → `webhookServerUrl`), `docker-compose.yml` (le due env del worker)

**Interfaces — Produces:**
- `fanOutDataEvents(deps: { db; log? }): Promise<number>`: `pg_try_advisory_xact_lock(7_207_101)`; 200 eventi non smistati per `txid, occurred_at`, `FOR UPDATE SKIP LOCKED`; per ognuno, i webhook accesi che hanno il tipo, la cui chiave è viva (non revocata né scaduta) e copre il progetto (`all_projects` o `api_key_projects`); INSERT delle consegne `ON CONFLICT DO NOTHING`, saltando un `*.updated` se c'è già per quel webhook e oggetto una `pending` con `attempts = 0`; poi `dispatched_at`. Pota i `data_events` smistati da più di 7 giorni e le consegne non `pending` da più di 30.
- `renderEventData(deps: { serverUrl; encryptionKey; fetchImpl? }, apiKeyId, event): Promise<{ ok: true; data: unknown } | { ok: false; reason: "not_visible"|"gone" } | { ok: false; retry: true }>` — percorso dalla fotografia (`render.ts`: tipo → rotta di `DATA_EVENT_CATALOG`), GET con `Bearer` del token di resa, timeout 5 s; 404/403 → `not_visible` (o `gone` se la riga non c'è più nel DB); 5xx/timeout → `retry`.
- `deliverDueOnce(deps: { db; encryptionKey; serverUrl; fetchImpl?; httpsDeps?; now? }): Promise<number>`: claim di 20 consegne dovute come `claimDue` di `notify/deliveries-poller.ts` (UPDATE con sottoquery SKIP LOCKED, `attempts+1`, `next_attempt_at` del tentativo successivo da `WEBHOOK_RETRY_DELAYS_MS`); per ognuna: webhook spento → `skipped/webhook_disabled`; chiave non viva → `skipped/key_inactive`; `projectPermissionsOfUser(db, serviceUserId, projectId)` null o senza `readPermission` → `skipped/not_visible`; resa (le cancellazioni e il ping usano la fotografia); involucro `dataEventEnvelopeSchema`, firma, `postPublicHttps` (timeout 10 s). 2xx → `sent`, azzera i contatori, `last_success_at`. Errore → `last_status_code`/`last_error`, contatori su, `failed` a tentativi finiti o su 410; resa da riprovare → nessun contatore e il tentativo non conta (`attempts-1`).
- `disableIfFailing(tx, webhookId): Promise<boolean>`: con `WEBHOOK_DISABLE_AFTER`, `enabled = false`, `disabled_reason = 'failures'`, le `pending` → `skipped/webhook_disabled`, `publishWebhookDisabled` a `created_by_user_id` (se assente o disattivato: a chi ha creato la chiave; se nessuno, una riga di log).
- `startKeyWebhooksPoller(opts: { db; encryptionKey; serverUrl; intervalSeconds; signal }): () => void` — lo schema dei poller esistenti (`0` = spento, guardia `running`, `unref`, stop sull'abort); un giro = smistamento poi consegna, ognuno nel suo try/catch.

- [ ] **Step 1: test** (`startTestDb`, `fetch` e resolver finti). `fanout.test.ts`: «evento di un progetto fuori dal perimetro → nessuna consegna»; «chiave `all_projects` → consegna anche per un progetto creato dopo la chiave»; «due `task.updated` della stessa task prima dell'invio → una consegna»; «secondo giro: niente doppioni». `deliver.test.ts`: «2xx → `sent`, firma verificabile con `webhookSignature` sul corpo grezzo, `x-stubwise-event` e `x-stubwise-delivery`»; «`data` è il JSON della resa, `id` = evento, `changes` presenti sul `task.updated`»; «progetto tolto dal perimetro dopo l'evento → `skipped/not_visible`, nessuna POST»; «chiave revocata → `skipped/key_inactive`»; «URL che ora risolve su `10.0.0.5` → errore `blocked_address`, contatore su»; «server di resa 503 → nessun contatore, consegna ancora `pending`»; «500 del destinatario → riprova a 1′, poi 5′»; «ottavo tentativo fallito → `failed`»; «10 fallimenti in 24 h e nessun successo → webhook spento, una card all'autore, le `pending` `skipped`»; «`task.deleted` → `data` congelato, senza resa».
- [ ] **Step 2:** `pnpm --filter @stubwise/worker exec vitest run src/key-webhooks/fanout.test.ts src/key-webhooks/deliver.test.ts` → FAIL.
- [ ] **Step 3:** implementa e collega in `index.ts`.
- [ ] **Step 4:** stesso comando, più `src/config.test.ts` se c'è → PASS.
- [ ] **Step 5: commit** `feat(worker): consegna dei webhook delle chiavi`.

### Task 8: MCP — istruzioni e changeset

**Chi:** S. **Aspetta:** Task 6.

**Files:** Modify `packages/mcp/src/instructions.ts` (fra ciò che resta solo nell'app: creare un webhook di una chiave, cambiarne l'URL, vederne o rigenerarne il segreto), `plugins/stubwise/skills/stubwise/SKILL.md` se `src/server.test.ts` ne confronta il testo; Create `.changeset/webhook-chiavi-api.md` (`@stubwise/mcp` patch, `@stubwise/claude-plugin` patch; un paragrafo in italiano: le azioni `apiKeys.webhook*` nel catalogo, cosa resta nell'app). Le azioni arrivano dal catalogo (`find_actions`/`describe_action`/`read_action`/`write_action`): nessun tool curato.

- [ ] **Step 1: test** in `packages/mcp/src/server.test.ts`: le istruzioni nominano il segreto e l'URL dei webhook delle chiavi fra le eccezioni dell'app.
- [ ] **Step 2:** `pnpm --filter @stubwise/mcp exec vitest run src/server.test.ts` → FAIL.
- [ ] **Step 3:** implementa e scrivi il changeset.
- [ ] **Step 4:** `pnpm --filter @stubwise/mcp test` e `node packages/mcp/scripts/check-plugin-changeset.mjs` → PASS.
- [ ] **Step 5: commit** `feat(mcp): webhook delle chiavi nel catalogo`.

### Task 9: Livello finto, seme e livello vero (renderer)

**Chi:** R. **Aspetta:** Task 1.

**Files** (cartelle dell'area chiavi della fetta 1 — nel suo piano `data/apiKeys/` e `data/queries/apiKeys.ts`; se diverse, quelle):
- Create: `apps/desktop/src/renderer/data/apiKeys/webhooks.ts`, `data/apiKeys/webhooks.test.ts`, `data/backend/real/apiKeyWebhooks.ts`, `data/backend/real/apiKeyWebhooks.test.ts`
- Modify: lo stato e il seme dell'area chiavi (una chiave del seme con due webhook: uno acceso con consegne `sent`/`failed`, uno spento per fallimenti), `data/store.ts` (`ApiFnName`), `data/auth/reauth.ts` (`REAUTH_REQUIRED`: `apiKeys.createWebhook`, `apiKeys.rotateWebhookSecret`, `apiKeys.updateWebhook` quando cambia l'URL), `data/admin/secrets.ts` (kind `api_key_webhook`), `data/api.ts`, `data/backend/real/index.ts`, `data/queries/apiKeys.ts` (`useKeyWebhooks`, `useKeyWebhook`, `useCreateKeyWebhook` … con `useWrite(fn, AREAS, { secret: true })` per crea e rigenera), stub rigenerati (`pnpm --filter @stubwise/desktop gen:stubs`)

**Interfaces — Produces:** `api.apiKeys.listKeyWebhooks(keyId)`, `getKeyWebhook`, `createKeyWebhook`, `updateKeyWebhook`, `rotateKeyWebhookSecret`, `deleteKeyWebhook`, `testKeyWebhook`, `listKeyWebhookDeliveries`, `resendKeyWebhookDelivery`, coi risultati e le traduzioni d'errore di `data/backend/real/webhooks.ts` (`refusalOf`). Il finto applica le regole del Task 6 (limite 10, URL https porta 443 e niente `localhost`/IP privati letterali, 404 per chi non gestisce, segreto una volta) e `DATA_EVENT_TYPES` di `@stubwise/shared`; le consegne del seme hanno date da `@backend/clock`.

- [ ] **Step 1: test** in `webhooks.test.ts` (i casi del Task 6 che il finto può decidere), `apiKeyWebhooks.test.ts` (rotte, metodi, `reauth_required`, 404 → `not_found`, 409 `webhook_limit`), seme («ogni webhook del seme ha almeno un evento, nessun URL `http://`»).
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/apiKeys/webhooks.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** quei file più `src/renderer/data/seed.test.ts`, `src/renderer/data/architecture.test.ts`, `src/renderer/data/architecture.secrets.test.ts`, `src/renderer/data/auth/reauth.test.ts`, `src/renderer/data/backend/seam.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): webhook delle chiavi nei dati`.

### Task 10: UI — webhook nella pagina della chiave

**Chi:** R. **Aspetta:** Task 9.

**Files:**
- Create: `apps/desktop/src/renderer/pages/apiKeys/KeyWebhooks.tsx` (sezione nella pagina di dettaglio della chiave della fetta 1), `pages/apiKeys/KeyWebhookPage.tsx` (dettaglio, modifica, segreto, prova, storico), `pages/apiKeys/WebhookDeliveries.tsx`, `pages/apiKeys/KeyWebhooks.test.tsx`, `apps/desktop/.impeccable/shape/api-key-webhooks.md`
- Modify: `router.tsx` (sotto-rotte `…/webhooks/$webhookId`, con `new`, accanto alla rotta della chiave della fetta 1), `i18n/locales/{it,en}.json` (ramo `apiKeys.webhooks.*`, `changelog.kinds.api_key.webhook_*`), il `changeTypes.ts` dove la fetta 1 ha messo i kind `api_key.*`

**Comportamento:** modello `pages/admin/integrations/WebhooksPage.tsx` (form, `SecretSection`, `RegenerateDialog`, `DeleteDialog`, `TestButton`). Eventi scelti a gruppi (`DATA_EVENT_CATALOG[].group`) con «tutti». Il segreto con `pages/preferences/SecretOnce.tsx`; crea, rigenera e cambio d'URL passano da `useReauth`. Un webhook spento per fallimenti mostra la riga «Spento dopo 24 ore di errori» col bottone «Riaccendi». Storico: stato, codice, durata, errore (testo da codice, mai il corpo), «Rinvia» sulle `sent`/`failed`/`skipped`. Chi vede la chiave in sola lettura non vede la sezione.

- [ ] **Step 1: test:** «crea un webhook, chiede la riconferma, mostra il segreto una volta e poi solo “impostato il …”»; «l'URL `http://` mostra l'errore»; «un webhook spento per fallimenti mostra Riaccendi, e riaccenderlo lo accende»; «Rinvia su una consegna fallita aggiunge una riga in attesa»; «chi gestisce un solo progetto di una chiave su due non vede la sezione».
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/apiKeys/KeyWebhooks.test.tsx` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** quel file più i test della pagina della chiave della fetta 1, `src/renderer/data/integration.test.ts`, `src/renderer/pages/ComingSoon.test.tsx`, `src/renderer/i18n/parity.test.ts`, `src/renderer/data/appLinks.parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): webhook delle chiavi API`.

### Task 11: Guida, invariante, rimandi, deploy-log

**Chi:** S. **Aspetta:** Task 7 e 10.

**Files:** Create `apps/docs/src/content/docs/api/webhooks.md` (inglese: catalogo degli eventi con la rotta GET di ogni `data`, involucro e `changes`, header, verifica della firma con un esempio Node in tempo costante e finestra di 5′ su `t`, at-least-once e dedup su `id`, ordine non garantito, tentativi e spegnimento, niente redirect, solo 443, il ping), `docs/invariants/api-webhooks.md`; Modify `apps/docs/astro.config.mjs` (voce nel gruppo «API» della fetta 2), `docs/invariants/automations.md` (una riga: `data_events` è una sorella con la sua GUC, e lo spegnimento delle automazioni NON la spegne), `CLAUDE.md` (indice delle invarianti e del deploy-log), `docs/plans/integrazione-registro-rimandi.md` (sezione «API pubbliche — webhook (7 dic 2026)»: PR mergiate fuori dal ramo di rilascio senza evento; `request.deleted` non esiste — le richieste si archiviano; nessun evento per la conversione push→PR di un rilascio; porte diverse da 443; l'app mobile non mostra i webhook), `docs/operations/deploy-log.md`.

**Invariante** (`api-webhooks.md`): gli eventi sui dati nascono nei trigger di `data_events` e solo lì; la GUC `stubwise.data_events` la usano solo migrazioni e backfill; `data` si costruisce all'invio passando dal server come la chiave, mai da una copia del loader nel worker; il filtro dei permessi si rivaluta a ogni tentativo; segreto e URL mai in log, registro, MCP; nessun redirect seguito; un campo pubblico nuovo di task o richiesta va aggiunto alla lista del trigger, o i suoi cambi non escono.

- [ ] **Step 1:** voce di deploy-log **«Webhook delle chiavi API» (fetta 3 delle API pubbliche)**: migrazioni **0260** (`data_events`, `api_key_webhooks`, `api_key_webhook_deliveries`, trigger) e **0261** (`notification_kind` `api_key.webhook_disabled`). Env nuove del worker: `KEY_WEBHOOKS_POLL_SECONDS` (default 5), `WEBHOOK_SERVER_URL` (default `http://server:3000`). Changeset `@stubwise/mcp` + `@stubwise/claude-plugin`. **Ordine**: backup; `server` (healthy, migrazioni applicate); `worker` (la consegna non tiene lavoro lungo: un riavvio rifà al più una POST già partita, e chi riceve deduplica); `caddy`. Controllo: `select count(*) from data_events where dispatched_at is null;` resta vicino a zero. **Rollback**: prima `worker` (si ferma la consegna), poi `server` e `caddy` INSIEME. Prima della discesa: `update api_key_webhooks set enabled = false;` (i trigger restano e, senza webhook accesi, non scrivono); ⚠️ `delete from notifications where kind = 'api_key.webhook_disabled';` (un kind nuovo rende NON sicuro scendere sul server: 500 su `/api/inbox`); ⚠️ `delete from change_log where type like 'api_key.webhook_%';` (il server di prima valida i kind con `z.enum(CHANGE_LOG_KINDS)`).
- [ ] **Step 2:** `pnpm --filter @stubwise/docs build` → PASS (link validi).
- [ ] **Step 3: commit** `docs: webhook delle chiavi API (guida, invariante, rimandi, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/data-events.test.ts src/schemas/api-key-webhooks.test.ts src/change-log.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/api-key-webhooks.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0260.test.ts src/data-events-triggers.test.ts src/migration-0261.test.ts src/enum-parity.test.ts src/automation-triggers-bypass.test.ts src/webhook-render-token.test.ts`
- `pnpm --filter @stubwise/notifications exec vitest run src/net/public-https.test.ts src/api-key-webhook-notice.test.ts src/routing.test.ts src/pure.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/api-key-webhooks.test.ts src/auth/webhook-render.test.ts src/routes/comment-get.test.ts src/routes/comment-edit-delete.test.ts src/mail-images/fetch.test.ts src/mcp-parity.test.ts src/auth/route-access.test.ts src/auth/reauth.test.ts src/notification-kinds.test.ts src/mcp/find-actions-probes.test.ts`
- `pnpm --filter @stubwise/worker exec vitest run src/key-webhooks/fanout.test.ts src/key-webhooks/deliver.test.ts`
- `pnpm --filter @stubwise/mcp test`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/apiKeys/webhooks.test.ts src/renderer/data/backend/real/apiKeyWebhooks.test.ts src/renderer/pages/apiKeys/KeyWebhooks.test.tsx src/renderer/data/seed.test.ts src/renderer/data/architecture.test.ts src/renderer/data/architecture.secrets.test.ts src/renderer/data/integration.test.ts src/renderer/pages/ComingSoon.test.tsx src/renderer/i18n/parity.test.ts`
- `pnpm lint`
