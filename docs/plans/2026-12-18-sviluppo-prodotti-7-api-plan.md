# Sviluppo prodotti, fetta 7: API e webhook per l'app esterna — piano

> **Per chi esegue:** superpowers:executing-plans (o subagent-driven-development), un task alla volta, caselle `- [ ]`.

**Obiettivo:** l'app esterna legge il progetto intero in pochi giri (lettura in blocco), riceve un webhook per ogni dato che usa (traguardi, legami, richieste di decisione, registro, aziende), e un test prova il giro completo con una chiave API e con un token OAuth, solo su rotte pubbliche.

**Architettura:** eventi nuovi nei trigger di `data_events` (una migrazione, con la coalescenza per transazione); una GET pubblica di resa per ogni tipo nuovo; una rotta `GET /api/projects/:projectId/bulk` paginata per numero di task, una transazione `REPEATABLE READ READ ONLY` per pagina; due test di verifica (giro dell'API nel server, catena dei webhook nel worker).

**Tecnologie:** Postgres (plpgsql, trigger per istruzione con tabelle di transizione), Fastify + Zod, Vitest con testcontainers.

**Spec:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md` (§I, riga 7 di «Fette», «Correzioni dalla revisione»). Le decisioni sono quelle del messaggio di 46 del 18 dic 2026, riportate sotto.

## Decisioni (18 dic 2026)

- **P1 (maintainer):** in v1 l'app riceve i webhook con una CHIAVE API sua, di sola lettura sul progetto, e agisce come la persona col token OAuth. La guida spiega la coppia: come l'admin crea la chiave e perché ne servono due. I webhook sulle app OAuth vanno nel registro dei rimandi.
- **P2 (maintainer):** nella lettura in blocco c'è solo il SEGNALE della bozza. Il contenuto resta su `…/fields/drafts`.
- **D-T1:** una rotta sola, `GET /api/projects/:projectId/bulk`. Le sezioni piccole escono solo sulla prima pagina.
- **D-T2:** keyset sul numero della task. Pagina di 1000 di default, 2000 al massimo. Cursore opaco.
- **D-T3:** ogni pagina è coerente (`REPEATABLE READ`). Fra le pagine vale la regola «webhook prima, poi lettura». `asOf` è solo un'informazione.
- **D-T4:** nessun evento per il `blockedBy` derivato. L'app lo ricalcola da `links` e dagli stati.
- **D-T5:** il registro decisioni resta fuori dalla lettura in blocco. La sua rotta guadagna il cursore `before`.
- **D-T6:** due livelli di verifica (a) e (b), nessun golden.
- **D-T7:** i tipi si chiamano `company.*`. La guida dice che corrispondono a `clients`/`clientId` dell'API.
- **D-T8 (approvata da 46):** i CONTATTI delle aziende non fanno evento. Li vede solo chi gestisce, e un `company.updated` con `["contacts"]` direbbe a una chiave di sola lettura che sono cambiati. L'app li rilegge dalla lettura in blocco se le servono.

## Vincoli globali

- **Repo pubblico:** nessun nome di cliente, di prodotto o di persona, nemmeno negli esempi della guida. Si scrive «l'app esterna».
- **Indipendenza dalla 4b:** nessuna dipendenza dal ramo della 4b. Se la 4b aggiunge `claudeWork`/`claudeInstructions` al tipo di task, la lettura in blocco li riprende al merge: qui non si anticipano.
- **Migrazione:** nel ramo è la **0278**, con un `when` maggiore di quello della 0275. La 4b usa la 0276 e la 0277. Il Task 9 ricontrolla numero e `when` dopo l'unione di main.
- **Trigger:** ogni trigger nuovo pubblica SOLO passando da `data_publish_event`, o dalla sua sorella coalescente che la chiama. Quindi rispetta la GUC `stubwise.data_events` e il «nessun webhook acceso che vuole il tipo → nessuna riga».
- **Schemi di risposta:** ogni rotta nuova ha il suo schema di risposta, e i suoi test girano con `STUBWISE_STRICT_RESPONSES=1`.
- **Voci MCP:** ogni rotta nuova ha la sua voce MCP. La nota «contenuto non fidato» va dove `mcp-parity.test.ts` la pretende.
- **Copia congelata:** `docs/api` si aggiorna solo con `pnpm api:snapshot`, e la `note` della voce è scritta a mano.
- **Regole di lavoro:**
  - vitest con percorsi letterali e `--no-file-parallelism`;
  - i dist ribuildati prima dei test a valle;
  - commit con percorsi espliciti, mai `-a`, mai `graphify-out`;
  - push dopo ogni task;
  - si lancia per intero ogni file di test toccato.

## Il catalogo degli eventi nuovi

| Tipo | Nasce quando | `payload` (identità) | `data` | Gruppo |
|---|---|---|---|---|
| `milestone.created` | INSERT su `milestones` | `{ id }` | GET `/api/milestones/:id` | `milestones` |
| `milestone.updated` | cambia `name`, `description`, `dueDate`, `status` o `closedAt`; cambiano i valori dei suoi campi (`customFields`); la cartella si lega o si slega (`driveFolder`) | `{ id, changes }` | GET `/api/milestones/:id` | `milestones` |
| `milestone.deleted` | DELETE su `milestones` | la fotografia `{ id, projectId, name }` | la fotografia (la riga non c'è più) | `milestones` |
| `task.updated` `["links"]` | INSERT o DELETE su `ticket_links`, per OGNUNA delle due task | `{ id, code, changes: ["links"] }` | come oggi (`by-code`) | `tasks` |
| `decision_request.created` | INSERT su `decision_requests` | `{ id }` | GET `/api/decisions/:id` | `decisions` |
| `decision_request.answered` | `answered_at` da null a non null | `{ id }` | idem | `decisions` |
| `decision_request.withdrawn` | `withdrawn_at` da null a non null | `{ id }` | idem | `decisions` |
| `decision.recorded` | INSERT su `project_decisions` | `{ id, projectId }` | GET `/api/projects/:projectId/decisions/:decisionId` | `decisions` |
| `decision.updated` | cambia un campo di `projectDecisionSchema`: `title`, `context`, `decision`, `consequences`, `decidedAt`, `supersededById` | `{ id, projectId, changes }` | idem | `decisions` |
| `company.created` | INSERT su `project_clients` | `{ id, projectId }` | GET `/api/projects/:projectId/clients/:clientId` | `companies` |
| `company.updated` | cambia `name`, `roles`, `responsibleUserId` o `rootFolderId` (i contatti no, D-T8); `archivedAt` torna null | `{ id, projectId, changes }` | idem | `companies` |
| `company.archived` | `archived_at` da null a non null (al posto di `company.updated`, mai insieme) | `{ id, projectId }` | idem: la riga c'è ancora, `data` è l'azienda con `archivedAt` | `companies` |

**Le cancellazioni.** Una riga che sparisce non fa eventi, tranne `milestone.deleted` (la fotografia sopra, sul modello di `task.deleted`). Valgono le regole che ci sono già:
- una richiesta di decisione se ne va con la sua task, e la copre `task.deleted`;
- un'azienda e una voce del registro se ne vanno solo col progetto, che non pubblica nulla.

**Le righe figlie di un traguardo eliminato.** I valori dei campi e i legami della cartella cancellati o azzerati in cascata non pubblicano un `milestone.updated`: la funzione di pubblicazione rilegge il traguardo e, se non c'è più, esce (come `custom_field_values_publish` con la task).

**Il permesso di lettura.** `readPermission` è `null` per tutti: basta vedere il progetto, e la rotta di resa resta l'autorità.
- Per `decision_request.*` la resa è `GET /api/decisions/:id`, filtrata come l'elenco (`visibleTasksCondition`). Una chiave che non vede la task riceve 404, quindi la consegna è `skipped` `not_visible` (o `gone` se la richiesta non c'è più).
- Il filtro si rivaluta a ogni tentativo, come oggi.

## La coalescenza, e quanti eventi fa un'operazione di massa

**Una funzione nuova, `data_publish_coalesced(p_type, p_project, p_object, p_payload)`**, per i `*.updated` dei trigger nuovi:
- se nella STESSA transazione (`txid`) c'è già un evento non smistato per lo stesso oggetto e di tipo `X.created`, esce;
- se ce n'è uno `X.updated`, unisce i `changes` (l'unione, ordinata) e non inserisce;
- altrimenti chiama `data_publish_event`, quindi GUC e «nessun webhook acceso» valgono come per gli altri.

È la stessa regola di `custom_field_values_publish` (fetta 1c, «un evento per task e transazione»), allargata all'unione dei `changes`.

**`ticket_links` usa trigger PER ISTRUZIONE** (`AFTER INSERT` e `AFTER DELETE` con `REFERENCING NEW/OLD TABLE`):
- raccoglie le task DISTINTE delle due colonne (`source_ticket_id`, `target_ticket_id`);
- per ognuna rilegge `project_id` e codice dalla task e pubblica col SUO progetto;
- se la task non c'è più, salta.

Un legame fra progetti diversi oggi non si crea, ma se esistesse ognuna delle due task avrebbe l'evento nel proprio progetto, e un test lo prova.

**Quanti eventi:**
- **N legami in una transazione, su K task distinte:** al più K eventi `task.updated` `["links"]`. Il rapporto è 1 per task, non 1 per legame.
- **Il «crea task» delle automazioni** (9 fasi e 5 blocchi nella stessa transazione): 9 `task.created` e nessun `["links"]` in più, perché l'evento è assorbito dal `task.created` della stessa transazione.
- **L'eliminazione di una task con 500 legami:** 1 `task.deleted` più un `["links"]` per ogni altra task distinta. La task eliminata salta.
- **L'eliminazione di un progetto:** zero eventi nuovi, perché le task non si ritrovano.
- **`PATCH /api/tasks/bulk`:** non tocca i legami (fino a 200 task, uno per task, come oggi).
- **Fra transazioni diverse:** unisce lo smistamento, che già fonde i `changes` di un `*.updated` con una consegna mai tentata.

**Le altre tabelle** sono a riga singola nei percorsi d'uso. Usano trigger per riga con `data_publish_coalesced` per gli `updated`, così una correzione del registro che inserisce la nuova voce e marca la vecchia (`supersededById`) fa un `decision.recorded` e un `decision.updated`, non di più.

**I valori dei campi di un traguardo** sono il ramo NUOVO di `custom_field_values_data_event`, che oggi pubblica solo le task (0268, D6). Una scrittura di molti campi dello stesso traguardo in una transazione fa UN `milestone.updated` `["customFields"]`.

## La lettura in blocco

`GET /api/projects/:projectId/bulk?cursor=&limit=`

- **Accesso:** `access: { kind: "project", permission: "member", project: fromParams("projectId") }`. È una rotta `project`, quindi lo scope OAuth la filtra da sé (un progetto fuori scope è 404) e non entra in `OAUTH_USER_ROUTES`.
- **Voce MCP:** `mcp: { action: "projects.bulk", summary: "Il progetto intero in poche pagine: definizioni, aziende, traguardi coi campi e la cartella, richieste di decisione, task coi campi; per l'app che si sincronizza.", effect: "read", note: <la nota «contenuto non fidato» che usano `tasks.list` e le altre> }`.
- **`limit`:** da 1 a 2000, default 1000.
- **`cursor`:** opaco, `base64url` di `{"n": <ultimo numero>}`. Uno non valido è 400 `invalid_cursor`.

**Risposta (`projectBulkSchema`, in `packages/shared/src/schemas/project-bulk.ts`):**
```
{
  asOf: iso datetime,          // now() della transazione della pagina
  first: {                     // SOLO senza cursor; assente nelle pagine dopo
    project: projectSchema (la forma di GET /api/projects/:projectId),
    statuses: [...], taskTypes: [...] (archiviati compresi),
    fieldGroups: [...] (la forma di GET …/fields, archiviati compresi),
    companies: [...] (archiviate comprese; contatti solo a chi gestisce, come l'elenco),
    milestones: milestoneWithCountsSchema[] (customFields col segnale della bozza, driveFolder),
    decisionRequests: { items: decisionRequestViewSchema[], truncated: boolean }  // tetto 2000, created_at desc
  } | undefined,
  tasks: taskViewSchema[],     // number crescente, dopo il cursore
  nextCursor: string | null
}
```

- **Le sezioni** riusano gli schemi e i loader delle rotte singole: nessuna forma nuova per un oggetto che esiste già.
- **Il loader dei traguardi:** se vive nella rotta (`routes/milestones.ts`), si sposta in `services/milestones.ts`, così la rotta e la lettura in blocco lo condividono.
- **Le task** passano da `loadTaskViews`, col filtro del progetto, `number > n`, ordine per `number` e `limit + 1` per sapere se c'è un seguito. Il filtro dei permessi resta nella WHERE e la maschera delle persone è quella di `/api/tasks` (`registerPersonMask` con `TASK_PERSON_KEYS` più le chiavi persona delle richieste di decisione).
- **Nessun contenuto personale:** né posta, né sessioni, né filtri salvati. Il modulo nuovo, se legge una tabella dell'elenco di `personal-readers.test.ts` (per esempio i legami della cartella), va lì come «progetto», col perché.
- **La transazione:** tutta la pagina gira in `db.transaction(fn, { isolationLevel: "repeatable read", accessMode: "read only" })`.

## Struttura dei file

**Si creano:**
- `packages/db/drizzle/0278_data_events_fetta7.sql` e la voce del journal;
- `packages/db/src/migration-0278.test.ts`;
- `packages/shared/src/schemas/project-bulk.ts` e il suo test;
- `apps/server/src/services/project-bulk.ts`;
- `apps/server/src/routes/project-bulk.ts` e il suo test;
- `apps/server/src/api/external-app-journey.test.ts`;
- `apps/worker/src/key-webhooks/chain-fetta7.test.ts`;
- `apps/docs/src/content/docs/api/bulk.md`.

**Si modificano:**
- `packages/shared/src/data-events.ts` (tipi, gruppi, rese);
- `apps/worker/src/key-webhooks/render.ts` (`renderPath` e `objectExists`);
- `apps/server/src/routes/decisions.ts` (`GET /:id`, filtro `projectId`);
- `apps/server/src/services/decisions.ts`;
- `apps/server/src/routes/projects.ts` (`GET /:projectId/decisions/:decisionId`, cursore `before`);
- `apps/server/src/services/project-decisions.ts`;
- `apps/server/src/routes/project-clients.ts` e il suo servizio (`GET /:clientId`);
- `apps/server/src/auth/oauth-routes.ts` (`GET /api/decisions/:id`);
- `apps/server/src/app.ts` (registrazione);
- il desktop: `ApiKeyWebhooks.tsx` (`EVENT_GROUPS`) e le locali `en.json` e `it.json` (i gruppi `milestones`, `decisions`, `companies`);
- la guida: `webhooks.md`, `sign-in.md`, `keys.md`, `examples.md`;
- `docs/api/*` (con lo script);
- `docs/invariants/api-webhooks.md`;
- `docs/operations/deploy-log.md`;
- `docs/plans/integrazione-registro-rimandi.md`.

## Review Focus

1. **Un legame tolto e rimesso nella stessa transazione** (sostituire un «bloccata da»): l'app deve ricevere un solo `task.updated` `["links"]` per task, con lo stato finale. Va nel test della coalescenza del Task 1.
2. **Un traguardo eliminato con valori e cartella:** solo `milestone.deleted`, nessun `milestone.updated` per una riga che non c'è più (Task 1).
3. **Una richiesta di decisione su una task che la chiave non vede:** `skipped` `not_visible`, mai il contenuto (Task 4).
4. **Un cursore manomesso o di un altro progetto:** 400 `invalid_cursor`, oppure pagine giuste. Mai task di un altro progetto, perché il cursore porta solo un numero e il progetto resta quello del percorso (Task 5).
5. **Una task creata fra la pagina 1 e la pagina 2:** il suo numero è maggiore, quindi esce nella pagina 2 o arriva col webhook. Una task con un numero più basso modificata dopo arriva col webhook: la guida lo dice (Task 8).

---

### Task 1: la migrazione 0278 (eventi e coalescenza)

**File:**
- Crea `packages/db/drizzle/0278_data_events_fetta7.sql`.
- Modifica `packages/db/drizzle/meta/_journal.json` (idx successivo, `when` maggiore di quello della 0275).
- Test: `packages/db/src/migration-0278.test.ts`, più casi nuovi in `packages/db/src/data-events-triggers.test.ts`.

**Interfacce prodotte:**
- i tipi della tabella sopra nel CHECK `data_events_type_chk`;
- `data_publish_coalesced(text, uuid, uuid, jsonb)`;
- i trigger `milestones_data_event`, `ticket_links_data_event_ins` e `_del` (per istruzione), `decision_requests_data_event`, `project_decisions_data_event`, `project_clients_data_event`, `drive_folder_links_milestone_data_event`;
- il ramo dei traguardi in `custom_field_values_data_event`, ridefinita con `CREATE OR REPLACE`.

- [ ] **Passo 1: i test che falliscono.** In `data-events-triggers.test.ts`, con un webhook acceso che vuole tutti i tipi nuovi:
  - `milestone.created`, `.updated` coi `changes` giusti per ogni campo, `.deleted` con la fotografia `{ id, projectId, name }`;
  - eliminare un traguardo con 2 valori e una cartella dà un solo evento (`milestone.deleted`);
  - 3 valori dello stesso traguardo in una transazione danno UN `milestone.updated` `["customFields"]`;
  - legare e slegare la cartella dà `["driveFolder"]`;
  - 500 legami in una transazione su 50 task danno 50 eventi `["links"]`;
  - creare una task e i suoi legami nella stessa transazione dà solo `task.created`;
  - togliere e rimettere un legame nella stessa transazione dà un evento per task;
  - un legame fra task di due progetti: ogni evento ha il `project_id` della sua task;
  - eliminare una task con legami: nessun `["links"]` per lei, uno per ogni altra;
  - `decision_request.created/answered/withdrawn`;
  - `decision.recorded`, e una correzione dà `decision.recorded` più `decision.updated` `["supersededById"]`;
  - `company.created`, `.updated` (`roles`), `.archived` (senza `.updated`), un contatto aggiunto non dà nulla (D-T8);
  - con `set_config('stubwise.data_events','off',true)` nessuna riga;
  - senza webhook accesi nessuna riga.

  In `migration-0278.test.ts`: il CHECK accetta i tipi nuovi e rifiuta un tipo ignoto; il journal ha la 0278 col `when` maggiore di tutte le voci.
- [ ] **Passo 2:** `pnpm --filter @stubwise/db exec vitest run src/data-events-triggers.test.ts src/migration-0278.test.ts --no-file-parallelism`. Atteso: FAIL sui tipi nuovi.
- [ ] **Passo 3:** scrivere la 0278.
  - Il CHECK si ricrea con `DROP CONSTRAINT` e `ADD CONSTRAINT`, in uno statement a sé.
  - Ogni funzione ha un commento con la lista dei campi pubblici («un campo pubblico nuovo si aggiunge qui»).
  - Niente `ALTER TYPE … ADD VALUE`: `type` è testo.
- [ ] **Passo 4:** rilanciare. Atteso: PASS. Lanciare anche per intero `automation-triggers-bypass.test.ts` (la GUC solo in `drizzle/`) e i test delle migrazioni 0267, 0268 e 0270, che toccano le funzioni ridefinite.
- [ ] **Passo 5:** commit e push: `feat(db): eventi dei dati per traguardi, legami, decisioni e aziende, coalescenti per transazione (0278)`.

### Task 2: il catalogo condiviso

**File:**
- Modifica `packages/shared/src/data-events.ts`.
- Test: `packages/shared/src/data-events.test.ts` (crearlo se non c'è) e `src/schemas/api-key-webhooks.test.ts`.

**Interfacce prodotte:**
- i 12 tipi nuovi in `DATA_EVENT_TYPES`, in coda prima di `webhook.ping` (ordine stabile);
- `group` diventa `… | "milestones" | "decisions" | "companies"`;
- `MILESTONE = "/api/milestones/:id"`, `DECISION_REQUEST = "/api/decisions/:id"`, `DECISION = "/api/projects/:projectId/decisions/:decisionId"`, `COMPANY = "/api/projects/:projectId/clients/:clientId"`, tutte in `WEBHOOK_RENDER_ROUTES`;
- `milestone.deleted` con `deletion: true` e `render: null`.

- [ ] **Passo 1:** test. Ogni tipo di `STORED_DATA_EVENT_TYPES` compare nel CHECK della 0278: il test legge l'SQL dell'ultima migrazione che ridefinisce il CHECK, sullo stesso modello dei test di parità esistenti. Ogni `render` non null è in `WEBHOOK_RENDER_ROUTES`.
- [ ] **Passo 2:** vederlo fallire, implementare, vederlo passare (`pnpm --filter @stubwise/shared exec vitest run src/data-events.test.ts src/schemas/api-key-webhooks.test.ts --no-file-parallelism`).
- [ ] **Passo 3:** il desktop. `EVENT_GROUPS = ["tasks", "requests", "comments", "docs", "releases", "milestones", "decisions", "companies"]` e le etichette `apiKeys.webhooks.groups.<gruppo>` in `en.json` e `it.json`. Test: `src/renderer/i18n` per intero e il test della pagina dei webhook delle chiavi, se c'è.
- [ ] **Passo 4:** build di shared, commit e push: `feat(shared): catalogo degli eventi dei dati della fetta 7`.

### Task 3: le rotte di resa e i due elenchi

**File:**
- Modifica `routes/decisions.ts`, `services/decisions.ts`, `routes/projects.ts`, `services/project-decisions.ts`, `routes/project-clients.ts`, `services/project-clients.ts`, `auth/oauth-routes.ts`.
- Test: `routes/decisions.test.ts`, `routes/project-decisions*.test.ts` (quello che c'è), `routes/project-clients.test.ts`, `auth/oauth-routes.test.ts`, `mcp-parity.test.ts`, `api/public-contract.test.ts`, `auth/route-access.test.ts`.

**Interfacce prodotte:**
- `GET /api/decisions/:id` → `decisionRequestViewSchema`.
  - Accesso `user`, filtro `visibleTasksCondition`, 404 `not_found` se non visibile.
  - `mcp: decisions.get`.
  - Rotta letterale prima delle parametriche: in `decisions.ts` le POST `/:id/answer` e `/:id/withdraw` non vanno in conflitto, ma la registrazione resta in ordine.
- `GET /api/decisions?projectId=`: un filtro facoltativo e additivo. La validità del progetto passa dalla visibilità; un progetto invisibile dà un elenco vuoto, come oggi per `taskId`.
- `OAUTH_USER_ROUTES["GET /api/decisions/:id"] = { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" }`.
- `GET /api/projects/:projectId/decisions/:decisionId` → `projectDecisionSchema`, accesso `onProject("member")`, `mcp: decisions.logEntry`.
- `GET /api/projects/:projectId/decisions?before=<id dell'ultima voce>` (decisione di 46, 18 dic 2026): il server rilegge quella voce e fa il keyset nell'ORDINE dell'elenco, (`decided_at`, `id`) decrescente. Ruling in esecuzione: 46 aveva scritto `created_at`, ma l'elenco è ordinato da sempre per `decided_at` (l'ordine che le app già leggono), e un keyset su un'altra colonna darebbe pagine con buchi e doppioni. Limite: una voce a cui si corregge `decidedAt` mentre si sfoglia può cambiare pagina; l'app la riceve comunque con `decision.updated`. Le voci del registro non si cancellano, quindi l'id è stabile. Un id che non esiste o è di un altro progetto dà 400 `invalid_cursor`. La risposta resta un ARRAY (nessuna rottura, nessun header) e il client non codifica niente.
- `GET /api/projects/:projectId/clients/:clientId` → `projectClientSchema`, archiviate comprese, contatti solo a chi gestisce, `mcp: clients.get`.

- [ ] **Passo 1:** i test che falliscono.
  - Ognuna delle 3 GET: visibile 200; non visibile o di un altro progetto 404; schema rigoroso.
  - Una richiesta di decisione su una task invisibile è 404 anche se il progetto è visibile.
  - I contatti mancano a un membro e ci sono per chi gestisce.
  - `projectId` filtra.
  - `before` dà la pagina dopo, senza buchi né doppioni con 250 voci e `limit` 200.
  - `before` con un id inesistente o di un altro progetto dà 400 `invalid_cursor`.
  - Il token OAuth: `GET /api/decisions/:id` in scope 200, fuori scope 404.
- [ ] **Passo 2:** i test del server con `STUBWISE_STRICT_RESPONSES=1`, per intero, coi percorsi letterali e `--no-file-parallelism`. Atteso: FAIL.
- [ ] **Passo 3:** implementare.
- [ ] **Passo 4:** rilanciare i file toccati e anche `mcp-parity.test.ts`, `find-actions-probes.test.ts`, `api/public-contract.test.ts`, `auth/route-access.test.ts`, `auth/oauth-routes.test.ts` e `auth/oauth-scope-registry.test.ts`. Atteso: PASS.
- [ ] **Passo 5:** commit e push: `feat(server): le GET di resa di richieste di decisione, registro e aziende; filtro per progetto e cursore del registro`.

### Task 4: la resa nel worker e la catena dei webhook (verifica b)

**File:**
- Modifica `apps/worker/src/key-webhooks/render.ts`.
- Test: crea `apps/worker/src/key-webhooks/chain-fetta7.test.ts`.

**Interfacce consumate:** i percorsi del Task 2 e le rotte del Task 3.

- [ ] **Passo 1:** il test della catena. Postgres vero, la 0278 applicata, il server vero costruito con `buildApp`, una chiave con un webhook iscritto a tutti i tipi nuovi, il `fetch` di resa iniettato su `app.inject` come fanno i test di `render` e `deliver`. Per ogni tipo nuovo:
  - si provoca il fatto via servizio o rotta;
  - si fa girare smistamento e consegna;
  - la busta ha `type` e `projectId` giusti e `changes` sugli `updated`;
  - `data` coincide con la GET pubblica della chiave (`toEqual`).
- [ ] **Passo 1b:** i casi limite.
  - `milestone.deleted` porta la fotografia.
  - `decision_request.*` su una task che la chiave non vede: con un ruolo ristretto, oppure una chiave su un altro progetto con la task spostata, è `skipped` `not_visible`.
  - Un'azienda archiviata: `company.archived` con `archivedAt`.
  - Un oggetto eliminato fra l'evento e l'invio è `gone`.
- [ ] **Passo 2:** `pnpm --filter @stubwise/worker exec vitest run src/key-webhooks/chain-fetta7.test.ts --no-file-parallelism`. Atteso: FAIL.
- [ ] **Passo 3:** in `render.ts`, i `case` di `renderPath` per i tipi nuovi (identità dal payload) e `objectExists` per `milestones`, `decisions` e `companies`.
- [ ] **Passo 4:** rilanciare il test nuovo e per intero `render`, `fanout` e `deliver`. Atteso: PASS.
- [ ] **Passo 5:** commit e push: `feat(worker): resa degli eventi della fetta 7 e test della catena`.

### Task 5: la lettura in blocco

**File:**
- Crea `packages/shared/src/schemas/project-bulk.ts` (esportato da `index.ts`), `apps/server/src/services/project-bulk.ts` e `apps/server/src/routes/project-bulk.ts`; registrazione in `app.ts`.
- Eventuale spostamento del loader dei traguardi in `services/milestones.ts`.
- Test: `apps/server/src/routes/project-bulk.test.ts` e `packages/shared/src/schemas/project-bulk.test.ts`.

**Interfacce prodotte:**
- `loadProjectBulk(db: Db, viewer: SessionUser, projectId: string, opts: { afterNumber: number | null; limit: number }): Promise<ProjectBulk>`;
- `projectBulkSchema`, `ProjectBulk`;
- `encodeBulkCursor(n: number): string` e `decodeBulkCursor(s: string): number | null`.

- [ ] **Passo 1:** i test che falliscono, con `STUBWISE_STRICT_RESPONSES=1`.
  - **Prima pagina:** definizioni, aziende (archiviate comprese), traguardi con `customFields` e `driveFolder`, richieste di decisione.
  - **Paginazione:** con 2500 task e `limit` 1000 escono 3 pagine; le pagine dopo non hanno `first`; nessun buco né doppione; `nextCursor` null sull'ultima.
  - **Bozze:** una task con una bozza di Claude ha il segnale, ma il contenuto della bozza non compare in nessun punto della risposta (si cerca la stringa nel JSON).
  - **Contatti:** assenti per un membro, presenti per chi gestisce.
  - **Richieste di decisione:** il tetto vale con `truncated: true`. Si prova abbassando il tetto con una costante esportata e un override del test, oppure inserendo 2001 righe in una sola INSERT.
  - **Cursore:** uno manomesso dà 400 `invalid_cursor`; il cursore di un altro progetto dà le task di QUESTO progetto dopo quel numero.
  - **Token OAuth:** il progetto in scope dà 200; quello fuori scope dà 404 `not_found`, anche per un full admin.
  - **Chiave API:** di sola lettura sul progetto, 200.
  - **Contenuto personale:** con la posta della persona seminata nel progetto, niente esce (nessuna sezione la porta).
  - **Persone mascherate:** chi guarda non riceve l'id di chi non conosce.
- [ ] **Passo 2:** vederli fallire.
- [ ] **Passo 3:** implementare (la transazione `repeatable read` in sola lettura, i loader riusati).
- [ ] **Passo 4:** rilanciare i test nuovi e per intero `mcp-parity`, `find-actions-probes` (aggiungendo una frase vera, «leggi tutto il progetto in blocco» → `projects.bulk`), `public-contract`, `route-access`, `oauth-scope-registry`, `project-access-readers`, `personal-readers` e `api-key-person-registry`. Atteso: PASS.
- [ ] **Passo 5:** commit e push: `feat(server): lettura in blocco del progetto per l'app esterna`.

### Task 6: il giro dell'app esterna (verifica a)

**File:**
- Crea `apps/server/src/api/external-app-journey.test.ts`.

- [ ] **Passo 1:** il test, con `STUBWISE_STRICT_RESPONSES=1`. Un helper `call(method, url, …)` passa da `app.inject` e registra ogni rotta colpita (`request.routeOptions` via `onResponse`, oppure il collector delle rotte). Alla fine, ogni rotta registrata dev'essere `isPublicRoute`.

  Il giro, una volta con la CHIAVE (ruolo che scrive, perimetro sul progetto) e una volta col TOKEN OAuth vero:
  1. l'app registrata;
  2. il codice da una sessione completa del browser;
  3. lo scambio con PKCE;
  4. un refresh;
  5. le definizioni (tipi, gruppi, campi);
  6. l'azienda fornitore;
  7. il traguardo e i suoi campi;
  8. le fasi con tipo, inizio e scadenza;
  9. il padre (sotto-task) e il «bloccata da»;
  10. una fase bloccata che prova a chiudersi: 409 `blocked_by_open`;
  11. i campi della task;
  12. la richiesta di decisione e la sua risposta (la persona del token risponde a una sua richiesta, oppure una seconda persona via sessione: la risposta la scrive la persona giusta);
  13. la voce nel registro;
  14. chiuso il bloccante, la fase si chiude;
  15. la lettura in blocco su due pagine (`limit` piccolo);
  16. il registro col cursore.

  Col token: un secondo progetto della persona, fuori scope, è 404 sulla lettura in blocco e non compare in nessuna risposta.
- [ ] **Passo 2:** lanciarlo. Atteso: PASS. Se qualche passo usa una rotta non pubblica, è un buco dell'API: si corregge l'API, non il test.
- [ ] **Passo 3:** commit e push: `test(server): il giro completo dell'app esterna con chiave e token, solo rotte pubbliche`.

### Task 7: copia congelata, guida, invarianti, deploy-log, rimandi

**File:**
- `docs/api/openapi-public.json` e `changes.json` (da `pnpm api:snapshot`);
- la guida: `apps/docs/src/content/docs/api/bulk.md` (nuova), `webhooks.md`, `sign-in.md`, `keys.md`, `examples.md`;
- `docs/invariants/api-webhooks.md`;
- `docs/operations/deploy-log.md`;
- `docs/plans/integrazione-registro-rimandi.md`.

- [ ] **Passo 1:** `pnpm api:snapshot`, poi la `note` della voce. La nota elenca:
  - la rotta nuova della lettura in blocco;
  - le 3 GET nuove;
  - il filtro `projectId` e il cursore `before`;
  - i 12 tipi d'evento nuovi;
  - il fatto che `company.*` corrisponde a `clients`/`clientId`.

  Tutto additivo.
- [ ] **Passo 2:** la guida.
  - **`bulk.md`:**
    - la forma della risposta;
    - le pagine e il cursore;
    - «webhook prima, poi lettura» (accendere il webhook, leggere tutte le pagine, applicare ogni evento arrivato dall'inizio: `data` è lo stato attuale, quindi riapplicarlo è sicuro);
    - una task modificata dopo la sua pagina arriva col webhook;
    - `blockedBy` da ricalcolare con `links` e gli stati (D-T4);
    - le bozze solo come segnale (P2).
  - **`sign-in.md` e `keys.md`, la coppia di P1:**
    - **perché due credenziali:** il token agisce come la persona e scade, mentre i webhook vogliono un destinatario stabile che non sia una persona;
    - **come l'admin crea la chiave:** perimetro sul solo progetto e ruolo di sola lettura, poi il webhook con gli eventi;
    - **cosa non fare:** mai usare la chiave per scrivere a nome di qualcuno.
  - **`webhooks.md`:** la tabella dei tipi nuovi con `data`, la coalescenza («un evento per oggetto e transazione, i `changes` uniti») e D-T8.
  - **`examples.md`:** il giro dell'app esterna in breve, senza nomi propri.
  - Build della guida: `pnpm --filter @stubwise/docs build`, oppure lo script che usa la CI.
- [ ] **Passo 3:** `api-webhooks.md`. Le tabelle nuove con trigger, la coalescenza per transazione (e i numeri della sezione sopra), i legami per istruzione, nessun evento per `blockedBy` e per i contatti.
- [ ] **Passo 4:** la voce del deploy-log, «Sviluppo prodotti, fetta 7: API e webhook per l'app esterna».
  - **Ordine:** migrazione 0278 additiva (il numero definitivo dopo il Task 8); backup; server, poi SUBITO il worker (un worker vecchio non sa rendere i tipi nuovi: le consegne restano `pending` e si ritentano, nessuna perdita); poi caddy, per la pagina dei webhook delle chiavi.
  - **Nessuna env nuova. Nessun changeset:** le 3 GET e la lettura in blocco entrano nel catalogo servito, e l'MCP le trova senza ripubblicare.
  - **Rollback NON sicuro** finché un webhook ha un tipo nuovo in `events`: il server vecchio rifiuta quei valori nello schema di risposta delle chiavi (500). Prima della discesa:
    ```sql
    SELECT w.id, w.name, w.events FROM api_key_webhooks w
    WHERE w.events && ARRAY['milestone.created','milestone.updated','milestone.deleted','decision_request.created','decision_request.answered','decision_request.withdrawn','decision.recorded','decision.updated','company.created','company.updated','company.archived']::text[];
    ```
    Pulizia, in quest'ordine:
    1. togliere i tipi nuovi da `events` (spegnere i webhook che resterebbero vuoti, `cardinality >= 1`);
    2. cancellare le consegne non ancora inviate di quei tipi e gli eventi in `data_events` di quei tipi;
    3. scendere col worker, poi server e caddy insieme;
    4. la 0278 resta: il CHECK più largo e i trigger, che senza webhook non scrivono nulla, sono innocui per il server vecchio.

    Oppure, per tornare al DB di prima, `DROP` dei trigger e delle funzioni nuove e il CHECK di prima, con lo SQL esatto nella voce.
  - **`task.updated` `["links"]`:** è un valore nuovo in `changes`, non un tipo nuovo, e non blocca la discesa.
- [ ] **Passo 5:** il registro dei rimandi. Una voce nella sezione della fetta 7 (nuova): «webhook sulle app OAuth (P1, maintainer 18 dic 2026): oggi l'app usa una chiave API di sola lettura per riceverli; un webhook dell'app richiede un'identità per il filtro dei permessi all'invio». Più D-T4 (eventi per il `blockedBy` derivato) e D-T8 (contatti) come rimandi dichiarati.
- [ ] **Passo 6:** lint, typecheck e i test di contratto (`api-contract.test.ts`, `public-openapi.test.ts`). Commit e push: `docs: lettura in blocco, eventi della fetta 7, coppia chiave e token; voce del deploy-log`.

### Task 8: unione di main e numerazione

- [ ] **Passo 1:** `git fetch origin && git merge origin/main`: merge, niente rebase. Se la 4b è entrata, la 0276 e la 0277 sono sue.
- [ ] **Passo 2:** ricontrollare che la migrazione di questa fetta abbia un idx libero e un `when` MAGGIORE di ogni voce del journal di main. Se no, rinumerarla (file, journal, test della migrazione, riferimenti nel piano, nel deploy-log e negli invarianti) e rigenerare `pnpm api:snapshot` se `changes.json` è in conflitto (la copia di main, poi lo script).
- [ ] **Passo 3:** se la 4b ha aggiunto campi al tipo di task, la lettura in blocco li riprende dagli schemi condivisi, perché `taskTypes` usa lo schema della rotta. Si rilanciano `project-bulk.test.ts` e `external-app-journey.test.ts` con lo schema rigoroso.
- [ ] **Passo 4:** lint, typecheck e i test toccati dai Task 1–6, con i dist ribuildati. Commit del merge e push, poi lo sha a 46.

## Scelte prese in esecuzione (18 dic 2026)

- **Task 1:** i test dei trigger nuovi stanno in un file a sé,
  `packages/db/src/data-events-fetta7.test.ts`, col webhook iscritto ai soli tipi che
  servono. Il test di parità fra il CHECK della 0278 e `STORED_DATA_EVENT_TYPES` sta in
  `migration-0278.test.ts`. Il legame «correlato» nel DB è `relates_to`.
- **Task 3:** il cursore del registro segue l'ordine dell'elenco, (`decided_at`, `id`),
  non `created_at` (vedi la riga del Task 3). La data dell'àncora si rilegge in SQL,
  perché il JS arrotonda i microsecondi. L'azione MCP della voce singola è
  `decisions.logEntry`: gli id delle azioni sono in camelCase.
- **Task 4:** il worker non dipende dal server, quindi la verifica (b) è in due metà.
  - Nel worker, `chain-fetta7.test.ts` va dal trigger alla busta, con la rotta di resa
    giusta per tipo, `not_visible` e `gone`. Il server di resa è finto.
  - Nel server, `auth/webhook-render.test.ts` prova che le quattro rotte di resa danno,
    col token di resa, lo stesso JSON della chiave.
  - L'ordine delle buste non è garantito, quindi il test le ordina per tipo.
- **Task 5:**
  - La lettura in blocco sta in `routes/project-bulk.ts`, perché riusa `loadProjectDetail`
    (estratto da `routes/projects.ts`), `listMilestonesWithCounts` (da `routes/milestones.ts`)
    e `listStatuses` (esportata da `routes/project-statuses.ts`).
  - La maschera delle persone si applica sezione per sezione, con le chiavi della rotta
    d'origine (task, traguardi, decisioni). Una maschera unica sulla risposta prenderebbe
    `project.queuePause.byId`, che la rotta del progetto non maschera e il cui
    `byName` non accetta null.
- **Task 6:**
  - Il padre è la SORGENTE del legame `parent`.
  - I `links` di una task sono i legami che partono da lei: quelli in arrivo stanno nei
    `links` delle altre task. La guida lo dice.
  - `POST /api/tasks` non accetta le date: servono una PATCH dopo e una voce nel registro
    dei rimandi.
