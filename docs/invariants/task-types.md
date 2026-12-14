# Tipi di task del progetto (14 dic 2026)

Wilco, fetta 1a (design `docs/plans/2026-12-14-wilco-sviluppo-prodotti-design.md`
§A, piano `docs/plans/2026-12-14-wilco-1a-tipi-task-plan.md`). Migrazione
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
- `taskType` è nell'elenco dei campi pubblici di `tickets_data_event`: un
  cambio di tipo esce come `task.updated` con `changes ⊇ ["taskType"]`. I
  tipi stessi non hanno eventi (registro dei rimandi).
