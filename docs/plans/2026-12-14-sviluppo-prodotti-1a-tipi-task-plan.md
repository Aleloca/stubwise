# Sviluppo prodotti, fetta 1a · Tipi di task per progetto — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione nasce da un
> test rosso o da una mutazione rossa. Dopo ogni modifica si lancia il file di
> test intero. Si usano pochi file per volta, con `--no-file-parallelism`, e i
> percorsi si scrivono per esteso.

**Obiettivo.** Un progetto definisce i suoi tipi di task, per esempio «Fase ·
Budget». Una task di tipo «attività» (`type = 'task'`) ne può portare uno. Il
tipo si legge e si scrive da:

- l'app desktop, sia nel livello finto sia in quello vero;
- l'API pubblica;
- l'MCP.

**Architettura.** I tipi stanno in una tabella `project_task_types`. Ogni task
ha una colonna `tickets.task_type_id`, nullable, con FK composta
`(task_type_id, project_id)` come `client_id` (`docs/invariants/project-clients.md`).

La regola «il tipo vale solo con `type = 'task'`» la tiene un trigger
`BEFORE`. Il trigger azzera il valore e non rifiuta nulla, perché triage, PATCH
e `/api/tickets` riscrivono `type`. I servizi fanno una validazione preventiva
e rispondono 400 puliti.

La gestione dei tipi è una sezione «Task types» nelle impostazioni del
progetto, con `project.settings.manage`. Sono rotte con `config.mcp`, quindi
diventano azioni MCP e parte dell'API pubblica da sole.

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`. Valgono
§A, «Domande chiuse», «Correzioni dalla revisione contro il codice» e «Fetta
1, divisa».

**Modello del codice:** la PR #193, cioè i clienti di progetto (`git diff
39169d485^1 39169d485`). La 1a ne ricalca quasi tutti i punti: tabella, FK
composta, validazione «vivo e dello stesso progetto», filtro e restrizione nei
filtri salvati, sezione delle impostazioni, campo nel dettaglio, BulkBar, MCP.

## Vincoli

- Niente funzioni oltre quelle elencate qui. Restano fuori:
  - i campi custom (1b–1e);
  - le automazioni (fetta E);
  - le azioni di Claude sui tipi, per lo stesso motivo dei campi custom
    («Domande chiuse»);
  - la ricerca;
  - il mobile.
- Sopra i 900px resta tutto com'è, salvo le aggiunte. La sezione nuova e il
  campo nuovo devono passare `check:compact` (44px) sotto i 900px.
- API pubblica: solo cambi additivi. La copia congelata si aggiorna con `pnpm
  api:snapshot`, con la `note` in `docs/api/changes.json`. I test delle rotte
  toccate si lanciano con `STUBWISE_STRICT_RESPONSES=1`.
- Ogni campo nuovo che il desktop legge da una risposta va difeso dove lo
  legge (`?? null`, `?? []`). La fixture del test che lo copre resta SENZA quel
  campo (regola del web in CLAUDE.md).
- Il trigger `tickets_data_event` deve listare il campo pubblico nuovo
  (`docs/invariants/api-webhooks.md`).
- Non tocco CLAUDE.md né il deploy-log: li scrive 46 sul ramo. Scrivo io
  l'invariante e la voce nel registro dei rimandi.

## Cosa si decide qui (proposte; vedi «Domande per 46»)

1. **Il trigger azzera e non rifiuta.** La funzione `tickets_task_type`
   (`BEFORE INSERT OR UPDATE OF type, task_type_id`) mette `NEW.task_type_id :=
   NULL` quando `NEW.type <> 'task'`. Copre triage, `PATCH /api/tickets`,
   pipeline, intake e qualunque scrittore futuro. Una task `review` si mostra
   come attività ma non porta un tipo di progetto, perché la regola è su
   `type = 'task'`.
2. **Il server dà 400, non un azzeramento silenzioso.** Su `POST/PATCH
   /api/tasks`, `POST/PATCH /api/tickets` e sul bulk:
   - `taskTypeId` di un tipo non vivo o di un altro progetto risponde 400
     `invalid_task_type`;
   - `taskTypeId` non nullo insieme a un `type` esplicito diverso da `task`
     risponde 400 `invalid_task_type`;
   - `taskTypeId` non nullo senza `type` scrive anche `type = 'task'`, nello
     stesso UPDATE. In questo modo un selettore unico («Fase · Budget») è una
     scrittura sola. → **D1**
   - rimandare il tipo che la task ha già, anche se nel frattempo archiviato,
     non è un cambio e non si rivalida (come il cliente).
3. **Tipo archiviato.**
   - Resta sulle task che lo hanno. Nelle risposte è
     `taskType: { id, name, archived: true }`.
   - Sparisce dalle scelte di creazione e modifica, cioè dialogo, dettaglio e
     BulkBar.
   - Resta nel filtro, marcato «archiviato», come i clienti in `list_tasks`.
     Così si possono ancora trovare le task che lo portano.
   - Nessun «Riattiva», come per i clienti: se servirà, si farà per entrambi
     insieme. → **D2**
4. **Eliminare un tipo usato.** Proposta: in v1 non si elimina, si archivia
   soltanto, come i clienti. La FK resta comunque `ON DELETE SET NULL
   (task_type_id)` come rete. La cascata del progetto porta via tipi e task
   insieme. → **D3**
5. **Il tipo nelle viste salvate.** Le viste salvate cambiano così:
   - il criterio nuovo `taskTypeIds` (con `none`) è una RESTRIZIONE come
     `clientIds`;
   - un tipo di un progetto che chi legge non vede non esce in lettura e torna
     in esecuzione con `savedFilterId`;
   - `SCOPE_KEYS` diventa `taskTypeIds` (`services/task-filters.ts`);
   - `groupBy` ha il valore nuovo `taskType`. È un enum in risposta
     (`savedFilterViewSchema`), quindi additivo;
   - un client vecchio che legge `taskType` cade su «none» col parse
     tollerante di `routes.ts`. Va verificato nel Task 6.
6. **Unicità e ordine.**
   - Il nome è unico fra i tipi VIVI del progetto, senza distinguere le
     maiuscole (indice parziale su `lower(name)`, come `project_clients`).
     Altrimenti 409 `name_taken`.
   - `position` dà l'ordine. Si riordina con
     `PUT /api/projects/:id/task-types/order { ids }`, che deve contenere
     esattamente i vivi.
7. **Registro delle modifiche.** Ogni scrittura della sezione lascia una
   voce: `project.task_type_created`, `_updated` (rinomina),
   `_archived` e `_reordered`.
8. **Storia della task.** Proposta: un cambio di tipo di progetto scrive
   `type_changed`, come oggi il cambio bug/funzionalità/attività. Il payload
   prende in più `fromTaskType`/`toTaskType` (nome del tipo, o null). La
   lettura mostra il nome quando c'è. Non serve un valore nuovo dell'enum
   `ticket_event_kind`. → **D4**
9. **Eventi webhook.** `tickets_data_event` mette `taskType` in `changes`
   quando cambia `task_type_id`. Sul filo la task ha:
   - `taskType: TaskTypeRef | null` in lettura, che è il ref come `client`;
   - `taskTypeId` in scrittura.

   I tipi stessi non hanno eventi webhook: fuori ambito, come i clienti.

## Domande per 46 (scelte di prodotto) — risposte del 14 dic 2026

Decise da 46: D1 sì; D2 niente «Riattiva», archiviati nel filtro con
l'etichetta; D3 solo archiviare; D4 sì; D5, D6, D7 come proposto.

- **D1.** Un `taskTypeId` senza `type` porta la task ad «attività»? Consiglio
  sì, è il gesto del selettore unico. L'alternativa è un 400 se la task non è
  già `task`.
- **D2.** Come si comporta il filtro con i tipi archiviati, e c'è «riattiva»?
  Consiglio: nel filtro con l'etichetta «archiviato», e riattiva sì perché
  costa una riga. I clienti però non hanno «riattiva» (registro dei rimandi):
  se vuoi la stessa forma, lo tolgo.
- **D3.** Si elimina un tipo? Consiglio: solo archiviare, in v1. Alternativa:
  eliminare se nessuna task lo usa (409 `in_use` altrimenti).
- **D4.** Il cambio di tipo va nella storia della task? Consiglio sì, come
  sopra.
- **D5. NewTaskDialog** oggi NON ha un campo tipo: le task nascono attività.
  Proposta: un campo «Tipo», mostrato solo se il progetto ha tipi vivi, con
  «Attività» (nessun tipo) e i tipi del progetto. Bug e funzionalità restano
  fuori dal dialogo, come oggi. L'alternativa è il campo completo con
  bug/funzionalità/attività più i tipi, ma aggiunge una scelta che il dialogo
  non aveva.
- **D6. Come si mostra il tipo nella lista.** Proposta:
  - la colonna «Tipo» mostra il NOME del tipo di progetto, vuota per le task
    senza tipo di progetto (oggi bug/funzionalità/attività non hanno colonna);
  - è ordinabile;
  - cade con la larghezza come le altre: sparisce sotto i 760px del
    contenitore;
  - il raggruppamento «Tipo» fa un gruppo per tipo di progetto, nell'ordine di
    `position`, più «Nessun tipo» in fondo;
  - su un filtro salvato che copre più progetti, i gruppi sono per id con
    «Nome · CODICE».

  Alternativa: colonna e gruppi sul tipo MOSTRATO (Bug, Funzionalità,
  Attività o il tipo di progetto).
- **D7. Il filtro «Tipo» della FilterBar.** Proposta: dentro un progetto, alla
  sezione Tipo si aggiungono i tipi del progetto, sotto bug/funzionalità/
  attività, più «Nessun tipo». Fuori da un progetto non si aggiungono, come
  gli stati.

## File

- **DB:**
  - `packages/db/drizzle/0265_project_task_types.sql`;
  - `packages/db/drizzle/meta/_journal.json`;
  - `packages/db/src/schema.ts` (tabella e colonna);
  - test `packages/db/src/migration-0265.test.ts`.
- **Shared:**
  - `packages/shared/src/schemas/task-type-ref.ts` (foglia, come
    `client-ref.ts`);
  - `packages/shared/src/schemas/project-task-types.ts` (vista, elenco e
    corpi);
  - `schemas/task-view.ts` (`taskType` con `.nullable().default(null)`);
  - `schemas/task-filter.ts` (`taskTypeIds`, `groupBy` `taskType`);
  - i corpi di task e ticket (`taskTypeId` opzionale);
  - `change-log.ts`;
  - `index.ts`.
- **Server:**
  - `services/project-task-types.ts`, `routes/project-task-types.ts`,
    `app.ts`;
  - `services/project-task-type-refs.ts` (foglia: valida e legge i ref, per
    il perimetro del catalogo di Claude come `project-client-refs.ts`);
  - `services/task-writes.ts` (crea, patch, bulk);
  - `routes/tasks.ts`, `routes/tickets.ts`;
  - `services/task-view.ts` (ref e filtro), `services/task-filters.ts`;
  - `services/task-activity.ts`;
  - `packages/notifications/src/ticket-patch.ts` (payload di
    `type_changed`);
  - `mcp/find-actions-probes.test.ts`.
- **API:** `docs/api/openapi-public.json` e `docs/api/changes.json`, solo da
  `pnpm api:snapshot`.
- **api-client:**
  - `packages/api-client/src/endpoints/project-task-types.ts`;
  - `endpoints/tasks.ts`, `client.ts`.
- **MCP:**
  - `packages/mcp/src/client.ts`;
  - `tools/tasks.ts` (`list_task_fields`, `list_tasks`, `update_task`);
  - `tools/write.ts` (`create_ticket`);
  - `.changeset/sviluppo-prodotti-1a-tipi-task.md` (`@stubwise/mcp` e
    `@stubwise/claude-plugin`).
- **Desktop, modello e finto:**
  - `data/model.ts` (`ProjectTaskType`, `Task.taskTypeId`, `NewTaskInput`,
    `TaskPatch`, `GroupBy`);
  - `data/projectSettings/taskTypes.ts`, il suo test e `seed.ts`;
  - `data/store.ts`, `data/api-mutations.ts` (la regola del trigger copiata
    nel finto: `type ≠ task` → `taskTypeId = null`);
  - `data/routes.ts` (sezione `task-types`, `GROUP_BYS`);
  - `data/adminSections.ts`, `data/integration.ts`;
  - `domain/filters.ts`;
  - un progetto del seme con tre tipi.
- **Desktop, vero:**
  - `data/backend/real/projectTaskTypes.ts` e il suo test;
  - `backend/real/tasks.ts`, `backend/real/filters.ts`, `backend/real/index.ts`;
  - `data/queries/projectSettings.ts`.
- **Desktop, UI:**
  - `pages/settings/TaskTypesSettings.tsx` e il suo test;
  - `ProjectSettingsPage.tsx`;
  - `pages/task/TaskHeader.tsx`, `NewTaskDialog.tsx`;
  - `pages/tasks/TaskList.tsx`, `grouping.ts`, `BulkBar.tsx`;
  - `tasks-ui/TaskRow.tsx`, `tasks-ui/FilterBar.tsx`;
  - `pages/admin/ChangeEntry.tsx`;
  - `layout/compact/` (la sezione come prima pagina, nell'elenco delle
    impostazioni);
  - `scripts/check-compact.mjs` (la rotta nuova);
  - `i18n/locales/{en,it}.json`.
- **Doc:**
  - `docs/invariants/task-types.md`;
  - `docs/plans/integrazione-registro-rimandi.md`.

## Task

### Task 1 — DB: tabella, colonna, trigger

- **Tabella `project_task_types`**, con le colonne:
  - `id uuid pk`;
  - `project_id` → `projects` `ON DELETE cascade`;
  - `name text NOT NULL` (CHECK `btrim(name) <> ''`, ≤ 80);
  - `position int NOT NULL`;
  - `archived_at timestamptz`;
  - `created_by_user_id` → `users` `SET NULL`;
  - `created_at`, `updated_at`.

  Vincoli: `UNIQUE (id, project_id)` e indice unico parziale
  `(project_id, lower(name)) WHERE archived_at IS NULL`.
- **Colonna `tickets.task_type_id uuid`**:
  - FK `tickets_task_type_fk (task_type_id, project_id)` →
    `project_task_types (id, project_id)` `ON DELETE SET NULL (task_type_id)`;
  - indice parziale `WHERE task_type_id IS NOT NULL`.
- **Trigger `tickets_task_type`** (BEFORE INSERT OR UPDATE OF `type`,
  `task_type_id`): con `NEW.type <> 'task'`, `NEW.task_type_id := NULL`.
- **`CREATE OR REPLACE FUNCTION tickets_data_event`**: la funzione della 0260
  con in più la riga `task_type_id` → `'taskType'`.
- **Test** `migration-0265.test.ts`:
  1. Un tipo di un altro progetto dà 23503, all'INSERT e all'UPDATE.
  2. Triage o patch a `bug` azzera `task_type_id`.
  3. `review` azzera `task_type_id`.
  4. Il passaggio da `task` a `task` lo tiene.
  5. Due vivi con lo stesso nome (maiuscole diverse) danno 23505. Un
     archiviato non blocca il nome.
  6. Eliminare il tipo azzera solo `task_type_id`.
  7. Il cambio di tipo con un webhook acceso produce `task.updated` con
     `changes` ⊇ `taskType`, mentre un cambio che il trigger azzera insieme a
     `type` dà sia `type` sia `taskType`.
  8. Eliminare il progetto porta via tutto.
- **Il trigger e la guardia dello stato:** `ticket-status-guard.test.ts` deve
  restare verde.
- **Commit:** `feat(db): tipi di task per progetto`.

### Task 2 — Shared: schemi e registro

- `taskTypeRefSchema` `{ id, name, archived: boolean.default(false) }`, in una
  foglia.
- `projectTaskTypeSchema`:
  - `{ id, name, position, archivedAt: iso|null, taskCount }`. `taskCount`
    serve alla sezione («usato da N task»). Se non serve, lo tolgo nel
    review del piano;
  - elenco e corpi: `create { name }`, `update { name?, archived? }`,
    `order { ids: uuid[] }` (`update` porta solo `name`).
- `task-view.ts`: `taskType: taskTypeRefSchema.nullable().default(null)`.
- Corpi di creazione e patch di task, bulk e ticket: `taskTypeId:
  z.uuid().nullable().optional()`.
- `task-filter.ts`: `taskTypeIds` nei criteri e in `LIST_ITEMS`; `taskType` in
  `taskGroupBySchema`.
- `change-log.ts`: le quattro voci.
- **Test:**
  - lo schema della vista parsa una risposta SENZA `taskType`;
  - `parseCriteria` tiene `taskTypeIds`;
  - `load-isolated.test.ts` (dopo `pnpm --filter @stubwise/shared build`).
- **Commit:** `feat(shared): tipi di task`.

### Task 3 — Server: sezione dei tipi

- **Rotte** sotto `/api/projects`:
  - `GET /:projectId/task-types?archived=include`, con accesso `member` e
    azione `taskTypes.list`;
  - `POST`, `PATCH /:taskTypeId`, `POST /:taskTypeId/archive` e
    `PUT /order`, con `project.settings.manage` e azioni `taskTypes.create`,
    `.update`, `.archive`, `.reorder`;
  - un tipo di un altro progetto nell'URL risponde 404;
  - nessun `DELETE` (D3).
- Ogni scrittura scrive la sua voce del registro, nella transazione.
  `position` di un tipo nuovo = max + 1.
- **Test** `routes/project-task-types.test.ts`:
  - a due utenti: membro senza gestione → 403 sulle scritture, non membro →
    404;
  - `name_taken`, il riordino con insieme sbagliato → 400, l'archivia
    (niente riattiva, D2);
  - le voci del registro;
  - lanciato con `STUBWISE_STRICT_RESPONSES=1`.
- Il probe in `find-actions-probes.test.ts`, più `route-access.test.ts`.
- **Commit:** `feat(server): sezione dei tipi di task`.

### Task 4 — Server: il tipo sulle task

- `project-task-type-refs.ts` (foglia):
  - `liveTaskTypeInProject(db, id, projectId)`;
  - `taskTypeRefsOf(db, ids)`.
- `task-writes.ts`: la regola 2 in creazione, patch e bulk.
  - Codice d'errore `invalid_task_type`, con il messaggio in `routes/tasks.ts`.
  - Bulk: valido per il progetto di OGNI task. Il tipo uguale su tutte non si
    rivalida.
- `routes/tickets.ts`: `taskTypeId` in POST e PATCH, stessa funzione.
- `task-view.ts`:
  - il ref nella vista;
  - il filtro `taskTypeIds` (con `none`);
  - l'ordinamento non c'è lato server.
- `task-filters.ts`: `taskTypeIds` in `SCOPE_KEYS`.
- `ticket-patch.ts` e `task-activity.ts`: il payload di `type_changed` (D4).
- **Test** (in `routes/tasks.write.test.ts`, `tasks.filter-parity.test.ts`,
  `saved-filters-strangers.test.ts` e nei test dei ticket):
  1. Tipo vivo dello stesso progetto, archiviato o di un altro progetto.
  2. `taskTypeId` con `type: 'bug'` → 400 e nulla scritto.
  3. `taskTypeId` su un bug → la task diventa attività (D1).
  4. PATCH `type: 'bug'` via `/api/tickets` → il tipo sparisce.
  5. Il bulk su due progetti.
  6. Il filtro `none`.
  7. Restrizione e ritorno con `savedFilterId`.
  8. Storia.
  9. Lanciati con `STUBWISE_STRICT_RESPONSES=1`.
- `claude-actions-effects.test.ts` («sul sorgente») deve restare verde.
- `pnpm api:snapshot`, con la nota «tipi di task del progetto; `taskType` su
  task; `taskTypeIds` e `groupBy=taskType` nei filtri».
- **Commit:** `feat(server): il tipo di task su task, filtri e API`.

### Task 5 — api-client e MCP

- `endpoints/project-task-types.ts` e `listProjectTaskTypes` nel client MCP.
- `list_task_fields`: la sezione «Tipi di task» (vivi, con id). Un server senza
  la rotta dà «non disponibili su questo server», come i clienti.
- `list_tasks`:
  - la riga mostra `tipo: <nome>`;
  - un filtro `taskTypes` per nome o id, archiviati compresi, con `none` e con
    la nota se un nome vale più tipi (stessa forma dei clienti).
- `update_task`: `taskType` (nome o id di un tipo vivo, `none`).
- `create_ticket`: `taskType` (porta `type` a `task`).
- Test in `tools/tasks.test.ts`, `update-task.test.ts`, il test di
  `write.ts`, `read.test.ts`.
- Changeset.
- **Commit:** `feat(mcp): tipi di task`.

### Task 6 — Desktop: modello, seme e livello finto

- I tipi nel modello.
- Le funzioni del finto: `taskTypesOf`, `createTaskType`, `updateTaskType`,
  `archiveTaskType`, `reorderTaskTypes`, con gli stessi errori e le stesse
  voci del registro.
- `createTaskAs`, `patchTask` e bulk con la regola 2, e il trigger copiato.
- Il criterio nei filtri (`domain/filters.ts`), `GROUP_BYS` + `taskType`.
- Un progetto del seme con tre tipi e alcune task.
- **Test:**
  - `projectSettings/taskTypes.test.ts`, `mutations.test.ts`,
    `domain/filters.test.ts`;
  - `seed.test.ts` e `architecture*.test.ts` (da `apps/desktop`);
  - `ComingSoon.test.tsx`, `integration.test.ts`;
  - `routes.test.ts` (`group=taskType` e un valore sconosciuto → `none`).
- **Commit:** `feat(desktop): tipi di task nel livello finto`.

### Task 7 — Desktop: livello vero

- `backend/real/projectTaskTypes.ts`.
- `tasks.ts` mappa `taskType` (`?? null`, con una fixture senza il campo).
- `filters.ts` passa `taskTypeIds` e `groupBy`.
- Le query delle impostazioni.
- **Test:** `projectTaskTypes.test.ts`, `backend/real/tasks.test.ts`,
  `filters.test.ts`.
- **Commit:** `feat(desktop): tipi di task sul server`.

### Task 8 — Desktop: UI

- **`TaskTypesSettings`**, sul modello di `ClientsSettings` e
  `ProjectStatusesSettings`:
  - elenco nell'ordine, ognuno con il conteggio delle task;
  - aggiungi, rinomina e archivia;
  - riordino con la maniglia sopra i 900px e con «Sposta su/giù» nel
    compatto, come gli stati;
  - in sola lettura per chi non gestisce (`ViewOnly`).
- **`TaskHeader`**: il menu «Tipo» elenca Bug, Funzionalità, Attività, poi un
  separatore e i tipi vivi del progetto. Il valore mostrato è il tipo di
  progetto se c'è.
- **`NewTaskDialog`** (D5).
- **Lista** (D6):
  - la colonna «Tipo», con `SortKey` `taskType`;
  - il raggruppamento «Tipo»;
  - `BulkBar` «Tipo» (solo i tipi vivi del progetto, quindi solo quando le
    selezionate sono di un progetto).
- **`FilterBar`** (D7) e `ChangeEntry`.
- I testi it/en.
- **Test:**
  - `TaskTypesSettings.test.tsx`, `TaskDetail.test.tsx`,
    `NewTaskDialog.test.tsx`;
  - `TaskList.test.tsx`, `FilterBar.test.tsx`, `grouping` (nel test della
    lista);
  - `src/renderer/i18n`;
  - `CompactSectionList.test.tsx`.
- `check:compact` con la rotta della sezione.
- **Commit:** `feat(desktop): tipi di task nelle impostazioni e nelle task`.

### Task 9 — Doc e chiusura

- **`docs/invariants/task-types.md`:**
  - il trigger azzera e non rifiuta, con la ragione;
  - la FK composta;
  - chi sposta una task di progetto azzera anche `task_type_id`, nello stesso
    UPDATE;
  - archiviato e non eliminato;
  - la restrizione nei filtri;
  - `taskType` nell'elenco del trigger dei webhook.
- Le voci rimandate nel registro dei rimandi:
  - eventi dei tipi;
  - azioni di Claude;
  - automazioni;
  - mobile.
- Il README del desktop, se elenca le sezioni.
- **Giro finale:**
  - tsc ed eslint;
  - i test toccati, a pochi file;
  - `pnpm --filter @stubwise/mcp test`;
  - `check:compact`;
  - `pnpm api:snapshot` senza cambi.

## Cosa può mordere (da tenere d'occhio nel review)

1. **Il riordino concorrente.** Due persone riordinano in parallelo. Il `PUT`
   rifiuta un insieme che non è esattamente quello dei vivi (400).
2. **Il bulk su task di progetti diversi** con un tipo di uno solo dei
   progetti: va rifiutato per intero e non deve scrivere a metà.
3. **Una task `review`** si mostra come «Attività», ma non può portare un tipo
   di progetto. Se si sceglie un tipo dal menu, la task diventa `task`.
4. **Il numero della migrazione.** Se main ne prende un'altra prima del merge,
   si rinumera (`0265`).
5. **Un client vecchio con `groupBy=taskType`** in un filtro salvato non deve
   rompere la pagina.
