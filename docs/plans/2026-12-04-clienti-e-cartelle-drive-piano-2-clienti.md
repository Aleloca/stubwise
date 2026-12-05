# Fetta 2 — I clienti nel progetto e il cliente su task e richieste: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** ogni progetto ha i suoi clienti (nome, responsabile, contatti
per email o dominio, cartella nel Drive), gestiti da una sezione «Clienti»
delle impostazioni; task e richieste possono indicare un cliente (etichetta e
filtro, solo interni).

**Architettura:** due tabelle nuove, una FK da `drive_folders.client_id`,
`client_id` su `tickets` e `backlog_items` con FK composta sul progetto.
Creare un cliente crea la sua cartella sotto «Clienti» nella stessa
transazione. I contatti sono anagrafica: si scrivono e si leggono, e nessun
codice li usa (in futuro potranno servire a riconoscere la posta).

**Spec:** `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md` §1
(`project_clients`, `project_client_contacts`, `tickets.client_id`,
`backlog_items.client_id`), §3. Indice:
`docs/plans/2026-12-04-clienti-e-cartelle-drive-piano.md`.

## Vincoli di questa fetta

- «Cliente» qui è `project_clients`. NON è `projects.client_name`/`kind:
  "client"` (il committente, design: nessun legame), né le colonne
  `client_id` d'idempotenza di `product_comments`/`widget_messages`, né
  `client-links` delle automazioni. Nel codice nuovo: `projectClient`,
  `ProjectClient`, `clientRef`.
- Permesso unico della sezione: `project.settings.manage` (scelta del
  piano: niente `clients.manage`, vedi «Scelte del piano» nell'indice). Leggere l'elenco dei
  clienti: ogni membro (serve al campo delle task); i CONTATTI (email e
  domini) solo a chi ha `project.settings.manage`, perché sono dati di
  persone esterne al team: per gli altri `contacts: null`.
- Contatti normalizzati da UNA funzione condivisa, `normalizeClientContact`:
  trim, minuscolo; `email` deve avere una `@` e un dominio con un punto;
  `domain` senza `@` iniziale, senza schema, porta o percorso. Un dominio in
  `PUBLIC_EMAIL_DOMAINS` → `public_domain`: un dominio pubblico attribuirebbe
  a quel cliente la posta di chiunque. Elenco chiuso:
  `gmail.com, googlemail.com, outlook.com, hotmail.com, hotmail.it, live.com,
  live.it, msn.com, yahoo.com, yahoo.it, ymail.com, icloud.com, me.com,
  mac.com, aol.com, proton.me, protonmail.com, pm.me, gmx.com, gmx.net,
  gmx.de, mail.com, zoho.com, yandex.com, libero.it, virgilio.it, alice.it,
  tin.it, tiscali.it, fastwebnet.it, email.it, inwind.it, aruba.it, pec.it`.
  Un contatto `email` su un dominio pubblico è AMMESSO (è una persona sola).
- Nome del cliente: 1–120 caratteri, unico fra i clienti VIVI del progetto
  senza maiuscole: 409 `name_taken`.
- Responsabile: membro del progetto (o full admin) o null; altrimenti 400
  `responsible_not_member`.
- La cartella del cliente: sotto la cartella radice «Clienti» del progetto
  (creata se non c'è, nome fisso «Clienti»; se esiste una cartella viva con
  quel nome alla radice si usa quella), nome = nome del cliente (con «(2)» se
  occupato fra le sorelle, l'unico caso in cui una cartella prende un nome
  libero da sola), `client_id` valorizzato (è il segno «cartella del
  cliente»). Autore = chi crea il cliente. Nasce in automatico, nella stessa
  transazione del cliente (decisione del maintainer del 4 dic 2026).
- Rinominare un cliente rinomina anche la sua cartella radice, nella stessa
  transazione, con «(2)» se fra le sorelle il nome è già preso, e
  sovrascrive anche un nome dato a mano alla cartella (decisione del
  maintainer del 4 dic 2026).
- Archiviare: `archived_at`; la cartella e i contatti restano, la cartella
  con il segno «cliente archiviato». Niente «riattiva» in v1 (rimandi).
- Cliente su task/richiesta: solo un cliente VIVO dello STESSO progetto,
  altrimenti 400 `invalid_client`. Una task spostata in un altro progetto
  perde il cliente nello stesso UPDATE (la FK composta lo impone: il
  servizio azzera `client_id` quando cambia `project_id`). Oggi quel
  percorso non esiste (4 dic 2026): vedi la Review Focus 1. Un cliente
  archiviato resta sulle voci che già lo avevano (etichetta «archiviato»).
- Una richiesta trasformata in task passa il suo cliente alla task se è
  ancora vivo; se è archiviato la task nasce senza cliente; un `clientId`
  esplicito nella creazione (anche `null`) vince, con la validazione di
  sempre (decisione del maintainer del 5 dic 2026). Vale per ogni strada che
  converte: `createTask` con `requestId` e `convertBacklogItem` (MCP
  `convert_backlog_to_ticket`, proposta del polso accettata), tutte da
  `inheritedClientOfRequest`. L'intake del worker non converte.
- Ogni scrittura della sezione scrive il registro delle modifiche del
  progetto (`recordChange`), con i kind nuovi in `CHANGE_LOG_TYPES`. Il
  VALORE di un contatto (email o dominio) non entra nel registro, che ogni
  membro legge: la voce dice il cliente e il tipo («contatto per email
  aggiunto ad Acme»).

## Review Focus

1. ~~Una task con un cliente spostata in un altro progetto: il cliente
   sparisce.~~ Corretto il 4 dic 2026 (decisione di 46): oggi nessun percorso
   sposta una task o una richiesta di progetto, quindi niente ramo né test.
   La FK composta `(client_id, project_id)` lo impone per costruzione (23503);
   chi aggiungerà lo spostamento di progetto azzera `client_id` nello stesso
   UPDATE (`docs/invariants/project-clients.md`).
2. Un `clientId` di un ALTRO progetto, o archiviato, su task, nuova task,
   azione di massa o richiesta: 400 `invalid_client`, nulla scritto. Test in
   Task 4.
3. Un contatto `domain` scritto `@Acme.IT ` o `https://acme.it/`: normalizzato
   a `acme.it` o rifiutato in modo leggibile; `gmail.com` rifiutato con
   `public_domain`. Test in Task 1 e Task 3.
4. Un Developer (senza `project.settings.manage`) che legge i clienti non
   riceve le email dei contatti. Test in Task 3.
5. Due clienti creati insieme nello stesso progetto senza «Clienti»:
   una sola cartella «Clienti» (stesso lock del Drive). Test in Task 3.

---

### Task 1: Contratto

**Chi:** S. **Aspetta:** fetta 1 in `main`. **Sblocca:** R (Task 5–7).

**Files:**
- Create: `packages/shared/src/client-contact.ts`, `packages/shared/src/client-contact.test.ts`, `packages/shared/src/schemas/client-ref.ts`, `packages/shared/src/schemas/project-clients.ts`, `packages/shared/src/schemas/project-clients.test.ts`
- Modify: `packages/shared/src/schemas/task-view.ts`, `packages/shared/src/schemas/task-filter.ts` (`criteriaShape`), `packages/shared/src/schemas/project-request.ts`, `packages/shared/src/change-log.ts`, `packages/shared/src/index.ts`
- Create: `packages/api-client/src/endpoints/project-clients.ts`, `packages/api-client/src/endpoints/project-clients.test.ts`
- Modify: `packages/api-client/src/client.ts` (gruppo `projectClients`), `packages/api-client/src/endpoints/tasks.ts` (`taskListQuery` con `clientIds`), `packages/api-client/src/endpoints/requests.ts` (`list(projectId, { clientId? })`)

**Interfaces — Produces:**
- `normalizeClientContact(kind: "email"|"domain", raw: string): { ok: true; value: string } | { ok: false; error: "invalid" | "public_domain" }`; `PUBLIC_EMAIL_DOMAINS: readonly string[]`.
- `clientRefSchema` = `{ id, name, archived: boolean }` (foglia, nessun import da altri schemi).
- `projectClientContactSchema` = `{ id, kind, value }`.
- `projectClientSchema` = `{ id, projectId, name, responsibleUserId: uuid|null, rootFolderId: uuid, archivedAt: string|null, createdAt, contacts: projectClientContactSchema[] | null }`.
- `projectClientListSchema` = `{ items }`; `projectClientListQuerySchema` = `{ archived?: "include" }`.
- `createProjectClientBodySchema` = `{ name, responsibleUserId?: uuid|null, contacts?: {kind, value}[] (max 50) }`; `updateProjectClientBodySchema` = `{ name?, responsibleUserId?: uuid|null }`; `addProjectClientContactBodySchema` = `{ kind, value }`.
- Additivi: `taskViewSchema.client: clientRefSchema.nullable().default(null)`; `taskPatchSchema.clientId: uuid.nullable().optional()` (vale anche per `PATCH /api/tasks/bulk`); `newTaskBodySchema.clientId?`; `taskListQuerySchema.clientIds` (CSV di uuid, più il valore `none` = senza cliente); `criteriaShape.clientIds`; `projectRequestSummarySchema.client` e `projectRequestViewSchema.client` (`.nullable().default(null)`); `requestPatchBodySchema.clientId: uuid.nullable().optional()`.
- Change-log: kind `project.client_created`, `project.client_updated`, `project.client_archived`, `project.client_contact_added`, `project.client_contact_removed` con i loro `CHANGE_DATA_SCHEMAS`.
- api-client, gruppo `projectClients`: `list(projectId, { archived? })`, `create(projectId, body)`, `update(projectId, clientId, body)`, `archive(projectId, clientId)`, `addContact(projectId, clientId, body)`, `removeContact(projectId, clientId, contactId)`.

- [ ] **Step 1: test che falliscono.** `client-contact.test.ts`: `("domain", " @Acme.IT ")` → `acme.it`; `("domain", "https://acme.it/x")` → `invalid`; `("domain", "gmail.com")` → `public_domain`; `("email", "Mario@Gmail.com")` → `mario@gmail.com`; `("email", "mario")` → `invalid`. `project-clients.test.ts`: una vista di task SENZA `client` si legge con null; una richiesta SENZA `client` idem. `project-clients.test.ts` dell'api-client: i sei metodi sulle rotte del Task 3; `tasks.list({ clientIds: ["none"] })` mette `clientIds=none`.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/client-contact.test.ts src/schemas/project-clients.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** build di shared, poi i test sopra, `src/change-log.test.ts`, `src/schemas/load-isolated.test.ts`, e nell'api-client `src/endpoints/project-clients.test.ts src/reader.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto dei clienti di progetto`.

### Task 2: Migrazione 0258

**Chi:** S. **Aspetta:** niente.

**Files:** Create `packages/db/drizzle/0258_project_clients.sql`, `packages/db/src/migration-0258.test.ts`; Modify `packages/db/src/schema.ts`, `packages/db/drizzle/meta/_journal.json`.

**Interfaces — Produces:**
- `project_clients`: `id`, `project_id` → projects cascade, `name`, `responsible_user_id` → users set null, `root_folder_id` → drive_folders not null, `archived_at`, `created_by_user_id` → users set null, `created_at`, `updated_at`; UNIQUE `(id, project_id)` (per la FK composta); indice unico `(project_id, lower(name)) where archived_at is null`.
- `project_client_contacts`: `id`, `client_id` → project_clients cascade, `kind` CHECK in (`email`,`domain`), `value`, `created_at`; UNIQUE `(client_id, kind, value)`; CHECK `value = lower(btrim(value))`. Nessun indice su `(kind, value)`: oggi nessuno cerca un cliente da un contatto (lo aggiungerà chi userà i contatti per riconoscere la posta).
- FK `drive_folders.client_id` → project_clients (set null).
- `tickets.client_id`, `backlog_items.client_id`: uuid null; FK composta `(client_id, project_id)` → `project_clients (id, project_id)` `ON DELETE SET NULL (client_id)`; indici parziali `where client_id is not null`.

- [ ] **Step 1: test** in `migration-0258.test.ts`: due clienti vivi «Acme»/«acme» → violazione; archiviato il primo, il secondo entra; un ticket con il cliente di un altro progetto → violazione di FK; `value` non minuscolo → CHECK; cancellare un cliente (cascade del progetto a parte) mette null su ticket e richiesta senza toccare `project_id`.
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0258.test.ts` → FAIL.
- [ ] **Step 3:** migrazione, statement separati.
- [ ] **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(db): clienti di progetto (0258)`.

### Task 3: Servizio e rotte dei clienti

**Chi:** S. **Aspetta:** Task 1, 2.

**Files:**
- Create: `apps/server/src/services/project-clients.ts`, `apps/server/src/routes/project-clients.ts`, `apps/server/src/routes/project-clients.test.ts`
- Modify: `apps/server/src/app.ts` (prefisso `/api/projects`), `apps/server/src/auth/project-resolvers.ts` (`fromProjectClient(param)` se serve oltre a `fromParam("projectId")`, più la verifica che il cliente sia del progetto: 404), `apps/server/src/drive/folders.ts` (la cartella del cliente con `insertDriveFolderTx(tx, projectId, { parentId, name, createdBy, clientId })`, nella transazione del cliente; `driveFolderSchema.clientId` valorizzato), `apps/server/src/mcp/find-actions-probes.test.ts`

**Interfaces — Produces:** `listProjectClients(db, viewer, projectId, { includeArchived })`, `createProjectClient(db, actor, projectId, body)`, `updateProjectClient(db, actor, projectId, clientId, body)`, `archiveProjectClient(db, actor, projectId, clientId)`, `addProjectClientContact(db, actor, projectId, clientId, body)`, `removeProjectClientContact(db, actor, projectId, clientId, contactId)`; `assertLiveClientOfProject(tx, projectId, clientId): Promise<void>` (400 `invalid_client`), usata dal Task 4.

| Rotta | Azione | access |
|---|---|---|
| `GET /api/projects/:projectId/clients` | `clients.list` | project `member` |
| `POST /api/projects/:projectId/clients` | `clients.create` | `project.settings.manage` |
| `PATCH /api/projects/:projectId/clients/:clientId` | `clients.update` | idem |
| `POST /api/projects/:projectId/clients/:clientId/archive` | `clients.archive` | idem |
| `POST /api/projects/:projectId/clients/:clientId/contacts` | `clients.addContact` | idem |
| `DELETE /api/projects/:projectId/clients/:clientId/contacts/:contactId` | `clients.removeContact` (destructive) | idem |

- [ ] **Step 1: test** in `project-clients.test.ts`: crea un cliente → cartella «Clienti/Acme» con `clientId` e autore; due creazioni in `Promise.all` in un progetto senza «Clienti» → UNA cartella «Clienti»; nome doppio → 409; responsabile non membro → 400; `gmail.com` come dominio → 400 `public_domain`; un Developer legge l'elenco con `contacts: null`, un Project Lead con i contatti; un Developer che crea → 403 e nessuna riga; un cliente di un altro progetto nell'URL → 404; archiviato: sparisce dall'elenco salvo `archived=include`, la cartella e i contatti restano; ogni scrittura lascia una voce nel registro delle modifiche col kind giusto.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/project-clients.test.ts` → FAIL.
- [ ] **Step 3:** implementa; la creazione del cliente e della sua cartella in UNA transazione sotto il lock `stubwise-drive:<projectId>`.
- [ ] **Step 4:** stesso comando, più `src/mcp-parity.test.ts`, `src/auth/route-access.test.ts`, `src/routes/change-log-read.test.ts`; probe «aggiungi un cliente al progetto» → `clients.create` in `src/mcp/find-actions-probes.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): clienti di progetto`.

### Task 4: Il cliente su task e richieste (server)

**Chi:** S. **Aspetta:** Task 3.

**Files:**
- Modify: `apps/server/src/services/task-writes.ts` (`updateTask`, `applyTaskPatch`, `bulkUpdateTasks`, creazione), `apps/server/src/services/task-view.ts` (`loadTaskViews` con il cliente; `taskFilterConditions` con `clientIds`), `apps/server/src/services/task-filters.ts` (criteri salvati), `apps/server/src/services/project-requests.ts` (`loadRequestSummaries`, `loadRequestViews`), `apps/server/src/routes/project-requests.ts` (`requests.update` con `clientId`; `requests.list` con query `clientId`, uuid o `none`)
- Test: `apps/server/src/routes/tasks.write.test.ts`, `apps/server/src/routes/tasks.read.test.ts`, `apps/server/src/routes/project-requests.test.ts`, `apps/server/src/routes/tasks.filter-parity.test.ts`

- [ ] **Step 1: test che falliscono.** `tasks.write.test.ts`: «`clientId` di un altro progetto → 400 `invalid_client`, task invariata» (patch, nuova task, bulk); «cliente archiviato → 400»; «spostare la task in un altro progetto azzera il cliente»; «`clientId: null` lo toglie». `tasks.read.test.ts`: «`clientIds=<id>` filtra», «`clientIds=none` dà le task senza cliente», «la vista porta `client` con `archived`». `project-requests.test.ts`: gli stessi tre casi di scrittura e il filtro `clientId`. `tasks.filter-parity.test.ts`: il criterio `clientIds` dà lo stesso insieme col filtro salvato e con la query.
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/tasks.write.test.ts` → FAIL.
- [ ] **Step 3:** implementa; il cliente si legge con un join nella stessa query della vista (nessuna query per riga).
- [ ] **Step 4:** i quattro file → PASS.
- [ ] **Step 5: commit** `feat(server): cliente su task e richieste`.

### Task 5: MCP alla pari

**Chi:** S. **Aspetta:** Task 4.

**Files:** Modify `packages/mcp/src/tools/tasks.ts` (`update_task` accetta `clientId: string|null`; `list_tasks` accetta `clientIds`; `list_task_fields` elenca i clienti vivi del progetto), `packages/mcp/src/client.ts` (`TaskPatchBody`, `TaskListParams`, `TaskItem.client`); Test `packages/mcp/src/tools/tasks.test.ts`, `packages/mcp/src/tools/update-task.test.ts`; Create `.changeset/clienti-di-progetto-mcp.md` (`@stubwise/mcp` patch, `@stubwise/claude-plugin` patch). Clienti e richieste passano dal catalogo (`clients.*`, `requests.update`, `requests.list`) senza tool curati.

- [ ] **Step 1: test:** `update_task` con `clientId` manda `PATCH /api/tasks/<id>` col campo; `list_tasks` con `clientIds: ["none"]` mette la query; `list_task_fields` mostra «Clienti: Acme (id …)».
- [ ] **Step 2:** `pnpm --filter @stubwise/mcp exec vitest run src/tools/tasks.test.ts src/tools/update-task.test.ts` → FAIL.
- [ ] **Step 3:** implementa e scrivi il changeset.
- [ ] **Step 4:** stesso comando, più `src/server.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(mcp): cliente sulle task`.

### Task 6: Livello finto, seme e livello vero (renderer)

**Chi:** R. **Aspetta:** Task 1 (tipi; il vero solo il contratto).

**Files:**
- Modify: `apps/desktop/src/renderer/data/model.ts` (`ProjectClient`, `ProjectClientContact`, `ClientRef`; `Task.clientId`, `TaskPatch.clientId`, `NewTaskInput.clientId`, `ProjectRequest.clientId`, `RequestPatch.clientId`, `FilterCriteria.clientIds`), `data/store.ts`, `data/api-mutations.ts` (`updateTask`, `bulkUpdateTasks`, `createTask`, `updateRequest`: stesse regole del server), `src/renderer/domain/filters.ts` (`matches` con `clientIds`, `none` compreso), `data/projectSettings/index.ts`, `data/projectSettings/changeTypes.ts`, `data/backend/real/tasks.ts` (`toTask` con `client ?? null`, `PATCHABLE` con `clientId`, `filtersOf`), `data/backend/real/requests.ts`, `data/backend/real/index.ts` (`projectSettings` con `liveProjectClients`)
- Create: `data/projectSettings/clients.ts`, `data/projectSettings/clients.test.ts`, `data/projectSettings/seed.ts` (clienti di AUD: «Acme Srl» con dominio `acme.example` e un'email, «Borsa Spa» archiviato), `data/backend/real/projectClients.ts`, `data/backend/real/projectClients.test.ts`
- Test: `src/renderer/data/mutations.test.ts`, `src/renderer/domain/filters.test.ts`, `src/renderer/data/seed.test.ts`

**Interfaces — Produces:** `api.projectSettings.listProjectClients(projectId, { includeArchived })`, `createProjectClient`, `updateProjectClient`, `archiveProjectClient`, `addProjectClientContact`, `removeProjectClientContact`, tutte `ProjectResult<T>` come le altre sezioni; il finto usa `normalizeClientContact` di `@stubwise/shared` e crea la cartella nel `state.driveFolders` della fetta 1.

- [ ] **Step 1: test** in `clients.test.ts` (gli stessi casi del Task 3, compreso `contacts: null` per chi non gestisce), in `mutations.test.ts` (i casi del Task 4: altro progetto, archiviato, spostamento di progetto), in `filters.test.ts` (`clientIds` e `none`), in `projectClients.test.ts` (rotte e traduzione degli errori), nel seme («ogni cliente ha una cartella del suo progetto con `clientId` uguale», «nessun contatto su dominio pubblico»).
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/projectSettings/clients.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i file sopra più `src/renderer/data/architecture.test.ts`, `src/renderer/data/backend/real/tasks.test.ts`, `src/renderer/data/backend/real/requests.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): clienti di progetto nei dati`.

### Task 7: UI — sezione «Clienti», campo e filtro

**Chi:** R. **Aspetta:** Task 6.

**Files:**
- Create: `apps/desktop/src/renderer/pages/settings/ClientsSettings.tsx`, `pages/settings/ClientDialog.tsx`, `pages/settings/ClientsSettings.test.tsx`, `src/renderer/tasks-ui/ClientMark.tsx`, `apps/desktop/.impeccable/shape/project-clients.md`
- Modify: `data/routes.ts` (`PROJECT_SETTINGS_SECTIONS` + `clients`), `data/adminSections.ts` (`projectSettingsAccess`: `clients` = `writable(member, has("project.settings.manage"), "manageProjectSettings")`), `pages/settings/ProjectSettingsPage.tsx`, `data/integration.ts` (`projectSettings: clients`), `data/queries/projectSettings.ts` (hook `useProjectClients`, `useCreateProjectClient`, …), `pages/task/TaskHeader.tsx` (`MenuField` «Cliente»), `pages/tasks/pickers.tsx` (`ClientOptions`), `pages/task/NewTaskDialog.tsx`, `pages/tasks/BulkBar.tsx`, `tasks-ui/FilterBar.tsx` (criterio `clientIds`), `tasks-ui/TaskRow.tsx`, `pages/requests/RequestDetail.tsx` (`Metadata`), `pages/requests/RequestsPage.tsx` (filtro locale e segno sulla riga), `pages/drive/DriveFolderRow.tsx` (segno «cliente», «archiviato»), `i18n/locales/en.json`/`it.json` (`settings.sections.clients`, ramo `clients`, `changelog.kinds.project.client_*`)
- Test: `src/renderer/pages/settings/ClientsSettings.test.tsx`, `src/renderer/tasks-ui/FilterBar.test.tsx`, `src/renderer/pages/task/TaskDetail.test.tsx`, `src/renderer/pages/requests/RequestDetail.test.tsx`

**Comportamento:** elenco dei clienti vivi (archiviati sotto un interruttore), dialogo con nome, responsabile (membri del progetto), contatti (email o dominio, con l'errore `public_domain` spiegato: «Un dominio di posta pubblico non identifica un'azienda: attribuirebbe a questo cliente la posta di chiunque»), link alla cartella del Drive (`#/p/:code/drive?dir=<rootFolderId>`). Senza `project.settings.manage`: sola lettura (`ViewOnly`), senza contatti.

- [ ] **Step 1: test:** «un Project Lead crea Acme con un dominio e lo vede in elenco»; «`gmail.com` mostra il messaggio del dominio pubblico»; «un Developer vede la sezione in sola lettura senza email»; «scegliere il cliente nell'intestazione della task lo mostra sulla riga»; «il filtro “Cliente: nessuno” nasconde le task con cliente»; «sulla richiesta il campo Cliente si cambia da Metadata».
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/settings/ClientsSettings.test.tsx` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i test sopra più `src/renderer/pages/settings/ProjectSettingsPage.test.tsx`, `src/renderer/layout/Column.test.tsx`, `src/renderer/data/integration.test.ts`, `src/renderer/pages/ComingSoon.test.tsx`, `src/renderer/emptyInstance.test.tsx`, `src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): sezione Clienti e cliente su task e richieste`.

### Task 8: Invariante, rimandi, deploy-log

**Chi:** S. **Aspetta:** Task 4 e 7.

**Files:** Create `docs/invariants/project-clients.md` («I clienti di progetto»: distinti dal committente; contatti normalizzati in UN posto; domini pubblici rifiutati perché attribuirebbero al cliente la posta di chiunque; contatti visibili solo a chi gestisce, perché dati di persone esterne, e mai nel registro delle modifiche; la cartella del cliente nasce col cliente, nella stessa transazione; cliente su task solo dello stesso progetto, azzerato dallo spostamento); Modify `CLAUDE.md` (indice delle invarianti: voce «Clienti di progetto → `docs/invariants/project-clients.md`» con i titoli, e voce dell'indice del deploy-log), `docs/plans/integrazione-registro-rimandi.md` (sezione «Clienti e cartelle del Drive (4 dic 2026)»: «riattiva un cliente archiviato» rimandato; il campo cliente sulle task nell'app mobile non c'è), `docs/operations/deploy-log.md`.

- [ ] **Step 1:** voce di deploy-log **«Clienti di progetto» (fetta 2)**: migrazione 0258 (due tabelle, FK su `drive_folders.client_id`, `client_id` su `tickets` e `backlog_items`). Nessuna env. **Ordine**: backup; `server`; `caddy`. Il worker non cambia. **Rollback**: `caddy` e `server` insieme; le colonne restano e il codice di prima non le legge. ⚠️ Spostare una task in un altro progetto col server di prima fallisce sulla FK composta se la task ha un cliente: prima della discesa `update tickets set client_id = null where client_id is not null;` e lo stesso su `backlog_items` (si perde solo l'etichetta). ⚠️ Il server di prima valida `type` della risposta del registro con `z.enum(CHANGE_LOG_KINDS)` (`changeEntrySchema`): una voce `project.client_*` farebbe fallire la pagina del registro. Prima della discesa: `delete from change_log where type like 'project.client_%';` (si perde la storia delle modifiche dei clienti).
- [ ] **Step 2: commit** `docs: clienti di progetto (invariante, rimandi, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/client-contact.test.ts src/schemas/project-clients.test.ts src/change-log.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/project-clients.test.ts src/reader.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0258.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/project-clients.test.ts src/routes/tasks.write.test.ts src/routes/tasks.read.test.ts src/routes/tasks.filter-parity.test.ts src/routes/project-requests.test.ts src/mcp-parity.test.ts src/auth/route-access.test.ts src/mcp/find-actions-probes.test.ts src/mcp/lotto-fixtures.test.ts`
- `pnpm --filter @stubwise/mcp exec vitest run src/tools/tasks.test.ts src/tools/update-task.test.ts src/server.test.ts`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/projectSettings/clients.test.ts src/renderer/data/backend/real/projectClients.test.ts src/renderer/data/mutations.test.ts src/renderer/domain/filters.test.ts src/renderer/pages/settings/ClientsSettings.test.tsx src/renderer/tasks-ui/FilterBar.test.tsx src/renderer/pages/task/TaskDetail.test.tsx src/renderer/pages/requests/RequestDetail.test.tsx src/renderer/data/seed.test.ts src/renderer/data/architecture.test.ts src/renderer/data/integration.test.ts src/renderer/pages/ComingSoon.test.tsx src/renderer/i18n/parity.test.ts`
- `pnpm lint`
