# Tipi di task del progetto (14 dic 2026)

Sviluppo prodotti, fetta 1a (design `docs/plans/2026-12-14-sviluppo-prodotti-design.md`
§A, piano `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`). Migrazione
`packages/db/drizzle/0265_project_task_types.sql`, regola delle scritture
`packages/notifications/src/task-types.ts`, servizio
`apps/server/src/services/project-task-types.ts`, rotte
`apps/server/src/routes/project-task-types.ts`, test
`apps/server/src/routes/project-task-types.test.ts`,
`apps/server/src/routes/tasks.task-type.test.ts`,
`packages/db/src/migration-0265.test.ts`.

## Un tipo di progetto è un sottotipo dell'attività, e lo tiene un trigger che AZZERA

- `tickets.task_type_id` vale solo con `type = 'task'`. Il trigger
  `tickets_task_type` (BEFORE INSERT o UPDATE di `type`, `task_type_id`) lo
  mette a NULL quando `type` è un altro valore, `review` compresa (che l'app
  mostra come attività).
- **Non è un CHECK, apposta.** Triage, `PATCH /api/tickets`, pipeline e intake
  riscrivono `type` senza sapere del tipo di progetto: un CHECK li farebbe
  fallire. Chi «stringe» il trigger in un CHECK rompe quelle porte.
- Le porte di scrittura danno errori puliti prima del DB, con UNA regola:
  `taskTypeWrite` di `@stubwise/notifications`, usata da `/api/tasks`
  (singola e di massa) e da `/api/tickets` (POST e PATCH). Un tipo VIVO dello
  STESSO progetto, altrimenti 400 `invalid_task_type`; un tipo insieme a un
  `type` esplicito che non è `task` è 400; un tipo scritto senza `type` porta
  la task a `task` nello stesso UPDATE (decisione di 46, D1). Rimandare lo
  stesso tipo che la task ha già, anche se archiviato nel frattempo, non è un
  cambio e non si rivalida. Il livello finto del desktop ne tiene una copia
  (`taskTypeRule` in `data/api-mutations.ts`): chi cambia la regola cambia
  entrambe.
- **La validazione si ripete DENTRO la transazione che scrive la task**, con
  la riga del tipo bloccata in condivisione (`FOR SHARE` in
  `liveTaskTypeInProject`, review della #215): `createTask`, `updateTask`,
  `bulkUpdateTasks` e `POST`/`PATCH /api/tickets`. Un'archiviazione è un
  UPDATE della stessa riga: aspetta il commit di chi scrive la task, e chi
  scrive dopo la vede archiviata (400). Il controllo PRIMA della transazione
  resta, per rispondere presto.
- **Il tipo sta nell'INSERT** (`taskTypeId` di `createTicket`/
  `insertTicketRow`): una task nata con un tipo fa UN evento, `task.created`,
  e le automazioni lo vedono già lì. Non con un UPDATE dopo la creazione, che
  farebbe uscire anche un `task.updated`.

## FK composta sul progetto, come il cliente

- `(task_type_id, project_id) → project_task_types (id, project_id)` con
  `ON DELETE SET NULL (task_type_id)`: un tipo di un altro progetto non entra
  (23503).
- **Chi aggiunge un percorso che sposta una task di progetto azzera
  `task_type_id` nello STESSO UPDATE che cambia `project_id`**, come
  `client_id` (`docs/invariants/project-clients.md`): senza, la FK lo rifiuta.

## Si archivia, non si elimina e non si riattiva

- Nessun DELETE né «riattiva» (decisioni di 46, D2 e D3: se servirà, insieme
  ai clienti). La FK `SET NULL` è solo la rete (la cascata del progetto porta
  via tipi e task insieme).
- Un tipo archiviato resta sulle task che lo hanno (`taskType.archived`),
  sparisce dalle scelte (dettaglio, task nuova, azioni di massa, MCP) e resta
  nel filtro con l'etichetta «archiviato». Il suo nome torna libero: l'unicità
  (senza maiuscole) vale fra i VIVI del progetto.
- Il riordino (`PUT …/task-types/order`) vuole ESATTAMENTE i tipi vivi del
  progetto, bloccati prima del confronto: un elenco scritto su una pagina
  vecchia è 400 `invalid_order`, mai un ordine applicato a metà.

## Il chip «Type»: tipo base e tipo di progetto in OR

- Nel filtro delle task `types` (bug, funzionalità, attività) e `taskTypeIds`
  (con `none`) stanno nello stesso chip e valgono in **OR** (decisione di 46,
  review della #215): passa la task col tipo base fra `types` OPPURE col tipo
  di progetto fra `taskTypeIds`. Fra gli altri criteri resta l'AND.
- **`none` in `taskTypeIds` vuol dire «un'ATTIVITÀ senza tipo di progetto»**
  (`type = 'task'` e `task_type_id` nullo, decisione di 46), non «nessun tipo
  di progetto»: altrimenti prenderebbe anche tutti i bug e le feature, e
  `types=[bug]` più `none` varrebbe quanto «solo none». Da solo, nel chip
  insieme a `types` e nei filtri salvati. Nel finto è un'attività
  (`activity`) senza `taskTypeId`; l'etichetta è «Activity without a type».
  Una `review`, che l'app mostra come attività, sul server non rientra in
  `none` (la regola è su `type = 'task'`). La regola
  sta nella WHERE di `/api/tasks` (`services/task-view.ts`, quindi anche
  ferme, conteggi ed esecuzione dei filtri salvati) e in `matches` del finto
  (`domain/filters.ts`); `tasks.filter-parity.test.ts` le tiene pari. L'MCP
  manda solo `taskTypeIds` (`list_tasks` non ha un filtro per tipo base): la
  regola la applica il server.
- I tipi di progetto sono di UN progetto: quando il filtro passa a più
  progetti la FilterBar toglie `taskTypeIds` (come gli stati), così non resta
  un criterio attivo e invisibile.

## Il conteggio delle task di un tipo conta solo ciò che chi guarda vede

- `taskCount` usa `visibleTasksCondition` (review della #215): senza
  `tickets.view_all` si contano solo le task chieste da sé, come in ogni
  elenco (`docs/invariants/permissions.md`). Il finto fa lo stesso.

## Nei filtri salvati il tipo è una restrizione

- `taskTypeIds` (con `none`) sta in `SCOPE_KEYS` di
  `services/task-filters.ts`: un tipo di un progetto che chi legge non vede
  non esce in lettura e torna in esecuzione con `savedFilterId`, come i
  clienti e i traguardi.
- `groupBy = taskType` è un valore nuovo del CHECK di `task_filters.group_by`
  (0265) e dell'enum dell'API.

## Storia e webhook

- Il cambio di tipo di progetto è un `type_changed` (D4), con in più
  `fromTaskType`/`toTaskType` (il NOME, scritto all'evento): la storia mostra
  il nome. Si confronta la riga prima e dopo l'UPDATE (`addTaskTypeChange`),
  perché l'azzeramento del trigger si vede solo lì.
- **Limite accettato**: quando triage, pipeline o intake riscrivono `type`
  fuori dalle porte (senza `addTaskTypeChange`), il trigger azzera il tipo e
  il webhook esce (`taskType` in `changes`), ma nella storia il `type_changed`
  non ha `fromTaskType`: si legge come un cambio del solo tipo neutro.
- `taskType` è nell'elenco dei campi pubblici di `tickets_data_event`: un
  cambio di tipo esce come `task.updated` con `changes ⊇ ["taskType"]`. I
  tipi stessi non hanno eventi (registro dei rimandi).
