# Sviluppo prodotti, fetta 4 · Automazioni: traguardo creato, `createTask` ricco, decisioni, «aggiorna task» — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`. Il prototipo (`apps/desktop`, dati finti) è
> la specifica: ogni passo nuovo c'è prima lì, poi nel worker, con lo stesso
> piano condiviso (`plans.ts`), così la prova e l'esecuzione vera falliscono
> allo stesso passo.

**Obiettivo.** Le automazioni sanno fare i due flussi dello sviluppo prodotti del design (§E)
senza codice dedicato:

1. *traguardo creato* → le 9 task fase col loro tipo, le date in catena
   (7/21/14/7/28/45/14/10 giorni), i blocchi (5–9 bloccate dalla 4) e le
   sotto-task standard;
2. *task chiusa* di tipo «Fase · Budget» → trova la «Fase · Approvazione»
   dello stesso traguardo → chiedi una decisione all'approvatore → se
   «Approvato» chiudi l'Approvazione e registra la decisione; se «Non
   approvato» registra la decisione e avvisa l'owner.

Pezzi generici: l'inizio **«traguardo creato»**; i **dati dell'inizio** con
tipo, traguardo, azienda e campi personalizzati, quindi anche nei filtri;
**`createTask` ricco**; i passi nuovi **«trova task»**, **«chiedi una
decisione»**, **«registra decisione»**, **«aggiorna task»**.

**Fuori dalla 4:**

- la cartella Google del traguardo (fetta 5, §F);
- l'assegnazione a Claude da «aggiorna task» e il lavoro senza codice (4b, §J):
  qui «aggiorna task» assegna solo persone;
- le rotte per riga delle tabelle (rimando della 1e, l'app esterna non le ha chieste);
- un inizio «task aggiornata» o «campo cambiato» (non c'è oggi, non lo chiede
  il design).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §E,
decisioni 8 e 9 del maintainer, «Fette», «Correzioni dalla revisione contro il
codice» (le richieste di decisione esistono già; nessun passo cambia lo stato;
i filtri non hanno tipo né traguardo; `wait` aspetta solo task della stessa
esecuzione; serve «trova la task del traguardo con tipo X»; le date del
traguardo sono `timestamp`, quelle delle task `date`). Regole di partenza:
`docs/invariants/automations.md`, `task-blocks.md`, `custom-fields.md`,
`project-clients.md`, e in CLAUDE.md «il registro decisioni non è MAI scritto
dall'AI». Dal registro dei rimandi entrano qui: 1a «Tipi nelle automazioni»;
1c «Valori alla creazione della task» e «Campi nei filtri, nelle automazioni»;
Sviluppo prodotti, fetta 2 «Le date relative e i bloccata da creati dalle automazioni» e «Un
ciclo creato da un legame scritto fuori dalla rotta»; sviluppo prodotti, fetta 3 «Le aziende
nelle automazioni».

## Cosa c'è oggi, letto nel codice

- **Il motore è puro e condiviso** (`packages/shared/src/automations/`):
  `advance(state, input)` → stato, effetti, righe del registro. Un passo
  d'azione (`ActionStep` = i passi con `approval`) passa da progetto →
  approvazione → effetto; l'esito rientra come `effect_result` con i soli
  `codes`. **Un'azione non scrive variabili**: le scrivono solo Claude
  (`fields`) e l'attesa della risposta (`risposta.*`). I riferimenti fra passi
  sono per id del passo (`milestoneRef` → `st.created[stepId]`, `wait.taskClosed`).
- **Gli effetti nel worker** (`apps/worker/src/automations/effects.ts`) sono
  l'unico scrittore, con gli scrittori dei package (`createTicket` di
  `@stubwise/notifications`, `createMilestone`/`createRequestItem` di
  `@stubwise/db`), a nome del proprietario, coi permessi ricontrollati dai
  piani condivisi su un mondo letto dal DB (`loadPlanWorld`). Idempotenza per
  `<run>:<path>:<round>` in `automation_effects`.
- **Gli eventi** nascono dai trigger della 0169 (`automation_event_kind`:
  `task_created`, `task_closed`, `request_created`, `request_converted`,
  `milestone_reached`, più `mail_received` e `source_event`). I campi
  dell'inizio li compone il consumatore dalle righe vere
  (`automationEventFields`, `packages/notifications/src/automation-event-fields.ts`):
  per una task solo codice, titolo, progetto, incaricato, stato.
- **I filtri** sono `Condition` su quei campi (`triggerFields.ts`, statici):
  niente tipo, traguardo, azienda, campi personalizzati.
- **Le richieste di decisione** (`decision_requests`,
  `apps/server/src/services/decisions.ts`): `askDecision` (chi decide deve
  vedere la task), `answerDecision` (opzione o testo libero, guardia nella
  WHERE), `withdrawDecision`. Stanno nel server: il worker non le raggiunge.
  La risposta non entra nel registro.
- **Il registro decisioni**: `recordDecision` di `@stubwise/db`, idempotente
  su `(project_id, source_key)`; `source` ha un CHECK
  (`ask_user|plan_review|pulse|manual|email|closure`).
- **Cambiare una task** passa da `applyTaskPatch`
  (`apps/server/src/services/task-writes.ts`): storia, follower, avvisi,
  verifica preventiva del blocco (`assertNotBlocked`); l'autorità del blocco è
  il trigger (`SW409`). Sta nel server.
- **I valori dei campi** si scrivono con `writeFieldValues`
  (`apps/server/src/services/custom-field-values.ts`): lock T → F, verifiche
  di persone e aziende, storia. Usa solo `@stubwise/db`, `@stubwise/shared` e
  `userIdsWithPermission`: spostabile. Apre lei la transazione.
- **I legami** (`ticket_links`, `parent`/`blocks`) si scrivono solo dalla rotta
  `POST /api/tickets/:id/links`; `lockProjectLinks` e `linkWouldCycle` sono già
  in `@stubwise/db`.
- **Webhook**: valori scritti nella transazione che crea la task fanno oggi
  `task.created` **e** `task.updated (customFields)`
  (`custom_field_values_publish`, 0267).
- **La disponibilità** dei passi per build: `AUTOMATION_F4_AVAILABILITY` nel
  server, `featureIntegrated("automations-f4")` nel desktop.

## Scelte (D1…D16) — decise il 16 dic 2026

46 ha approvato D1–D16 come proposte. Le quattro scelte di prodotto **[P]**
le ha decise il maintainer:

- **P1 (D4): sì.** `POST /api/milestones` accetta `customFields` (additivo),
  scritti nella STESSA transazione della creazione, con le regole di scrittura
  dei campi (lock, verifica di persone e aziende, storia).
- **P2 (D5): giorni di calendario.**
- **P3 (D10): SENZA scadenza.** «Chiedi una decisione» non ha `maxDays`:
  l'esecuzione aspetta finché qualcuno risponde, la decisione è ritirata o
  l'esecuzione è fermata. `decisione.arrivata = false` solo se ritirata.
- **P4 (D11): «ha deciso» = la persona che ha risposto**, con l'indicazione
  che la voce l'ha scritta l'automazione.

Il testo sotto è quello della proposta, corretto dove le risposte lo cambiano.

- **D1 · Due PR, non una.**
  - Consiglio: **4.1** = dati dell'inizio e filtri, «traguardo creato»,
    `createTask` ricco, i dati in uscita dei passi (D2). Basta al flusso 1.
    **4.2** = «trova task», «chiedi una decisione», «registra decisione»,
    «aggiorna task». Basta al flusso 2. Ognuna col suo prototipo, worker,
    server, builder, invariante, voce di deploy-log. Il nome «4b» resta a
    Claude senza codice (§J).
  - Alternativa: una PR sola (troppo grande da rivedere: motore, worker,
    server, builder e due migrazioni).

- **D2 · I passi si citano coi DATI, non con l'id del passo.**
  - Consiglio: un passo «crea task» e un «trova task» hanno un nome facoltativo
    `as` (come `forEach`), e scrivono `<as>.id`, `<as>.codice`, `<as>.titolo`,
    `<as>.inizio`, `<as>.scadenza`, `<as>.traguardo.id`; «trova task» anche
    `<as>.trovata` (booleano). Padre, «bloccata da», task di una decisione o
    di un aggiornamento, ancora di una data: tutti **una chiave di dato**
    (`fase4.id`, `task.id`, `traguardo.id`). Una regola sola, che vale anche
    per l'evento (la task dell'evento è `task.id`). Il motore riceve i campi
    con l'esito (`effect_result.fields`), li mette nelle variabili con il
    prefisso `as`; `scopeAt`/`outputsOf` li offrono ai passi dopo. Un passo
    rifatto risponde con gli stessi campi (letti dalla riga creata).
    `milestoneRef` resta com'è (compatibilità coi flussi pubblicati).
  - Alternativa: altri riferimenti per id di passo (`parentRef`, `blockedByRefs`):
    non arrivano alla task dell'evento né a quella trovata.

- **D3 · I dati nuovi dell'inizio, per id.**
  - Task (tutti gli inizi con `task.*`): `task.id`, `task.tipo.id`,
    `task.tipo.nome`, `task.traguardo.id`, `task.traguardo.nome`,
    `task.azienda.id`, `task.azienda.nome`, `task.azienda.ruoli` (elenco),
    `task.inizio`, `task.scadenza`, e `task.campi.<chiave>` per i campi
    confermati (mai le bozze).
  - Traguardo (`milestone_created` e `milestone_reached`): `traguardo.id`,
    `traguardo.nome`, `traguardo.data`, `traguardo.progetto`,
    `traguardo.campi.<chiave>`.
  - I confronti si fanno sull'**id** (tipo, opzione, azienda, persona): un nome
    cambiato non rompe un filtro. Il builder mostra il nome e scrive l'id, come
    fa oggi per le persone.
  - Tipi dei campi: testo → `text`, numero → `number`, data → `date`, persona →
    `person`, scelta → `text` (id dell'opzione), azienda → `text` (id),
    tabella → `list` con `of` = le colonne (si usa in un «per ogni»). Il
    builder elenca i campi del progetto per il bersaglio (tutti i gruppi dei
    tipi di task per `task.campi.*`, il gruppo dei traguardi per
    `traguardo.campi.*`); due tipi con la stessa chiave danno una chiave sola.
  - Tutti questi dati sono **fidati** come titolo e stato (dati del progetto),
    non entrano nella tinta.

- **D4 · L'inizio «traguardo creato» (`milestone_created`).**
  - Consiglio: valore nuovo di `automation_event_kind` (uno statement a sé, mai
    usato nello stesso batch), trigger `milestones` AFTER INSERT, **tranne un
    traguardo nato chiuso** (la regola della 0256). Payload: nome, data. I
    campi si compongono al consumo, come gli altri.
  - **I valori dei campi alla creazione (P1, deciso: sì).** `POST
    /api/milestones` accetta `customFields` (additivo), scritti nella stessa
    transazione della creazione con lo scrittore dei campi (lock M → F,
    verifica di persone e aziende, storia in `milestone_events`): l'inizio li
    vede sempre. Un valore non valido fa fallire la creazione intera (400
    coi codici di oggi). Documentato nell'invariante.

- **D5 · Date relative.**
  - Consiglio: `startDate` e `dueDate` di «crea task» e «aggiorna task»
    diventano `{ from: <chiave data> | "now", days: number } | null`. Ancora
    una `date` → quella; un `timestamp` (la data del traguardo) → il giorno a
    Europe/Rome (la stessa regola della settimana). `dueInDays` resta (vuol
    dire `{ from: "now", days }`). Inizio dopo la scadenza → il passo fallisce
    `start_after_due`, come la rotta. Un'ancora vuota → `bad_date`.
  - **Giorni di calendario (P2, deciso).** I lavorativi, se serviranno, come
    opzione del passo in un'altra fetta.

- **D6 · `createTask` ricco, in UNA transazione e UNO scrittore.**
  - Campi nuovi del passo: `as`, `taskTypeId` (un tipo del progetto),
    `parentKey`, `milestoneKey` (in alternativa a `milestoneRef`),
    `blockedByKeys[]`, `clientKey` o `clientId` (un'azienda del progetto,
    viva), `startDate`/`dueDate` (D5), `fields[]` (valori iniziali: chiave del
    campo + modello di testo, persona `PersonTarget`, opzione fissa, azienda da
    chiave o fissa; **non le tabelle** in v1).
  - Nella stessa transazione: `createTicket` (tipo, cliente, date
    nell'INSERT), i legami con un **nuovo scrittore unico**
    `insertTicketLink(tx, …)` in `@stubwise/db` (lock del progetto, un solo
    padre, `linkWouldCycle`, l'INSERT) usato anche dalla rotta (chiude il
    rimando della fetta 2 dello sviluppo prodotti), i valori con lo scrittore spostato (D7). Un
    errore qualunque annulla tutto: niente task a metà.
  - Webhook: **un evento solo** alla creazione (rimando della 1c).
    `custom_field_values_publish` tace se la task ha già un `task.created` in
    questa transazione (il `data` si costruisce all'invio, quindi porta già i
    valori). Lo stesso controllo per i legami, se oggi fanno un `task.updated`
    (si verifica nel Task 4.1-3).
  - Gli automatismi della task restano quelli di oggi: `source:
    "automation"`, `task.created_by_automation` all'incaricato, niente
    `task.assigned`.

- **D7 · Gli scrittori che il worker deve usare vanno nei package.**
  - Consiglio: (4.1) la parte di scrittura di `custom-field-values.ts`
    (`writeFieldValues` col lock, le verifiche, la storia; anche bozze,
    conferma, scarto, che userà la 4b) va in `@stubwise/notifications` con una
    variante che prende la transazione; il server la ri-esporta, nessuna rotta
    cambia. (4.2) `applyTaskPatch` con `updatesFor`, `diffTicketEvents`, le
    notifiche della task e `assertNotBlocked` va in `@stubwise/notifications`;
    il server la ri-esporta. Spostamenti puri: i test del server restano
    verdi senza toccarli.
  - Alternativa: scrittori ridotti nel worker. No: due scrittori della stessa
    cosa divergono (la storia, gli avvisi, il blocco).

- **D8 · Tipo, stato, campi e «trova task» solo nelle automazioni di progetto.**
  - Consiglio: sono id di UN progetto. Nelle generali i passi «trova task»,
    «aggiorna task» e i campi `taskTypeId`/`fields`/`clientId` di «crea task»
    sono un errore di configurazione `project_only`; in un'automazione di
    progetto «crea task» con quei campi vale solo col progetto `own`. Una task
    trovata o dell'evento di un altro progetto (non succede in una di
    progetto) fallisce `task_other_project`.

- **D9 · «Trova task» (`findTask`).**
  - Passo d'azione senza scrittura: traguardo (una chiave, es.
    `task.traguardo.id`), tipo (`taskTypeId`), «solo aperte» (sì di default),
    `as`. Fra le task che il **proprietario** vede, quella col numero più
    basso; più di una → la prima e una riga d'avviso nel registro; nessuna →
    `<as>.trovata = false` e gli altri dati vuoti, il flusso prosegue (la
    condizione dopo decide). Un passo che poi usa una chiave vuota fallisce
    `task_not_found`. L'effetto si registra (`find`, idempotente).

- **D10 · «Chiedi una decisione» (`askDecision`).**
  - Passo: task (chiave), a chi (`PersonTarget`, mai Claude, deve vedere la
    task: si risolve ORA come chi approva), domanda e opzioni (modelli),
    approvazione facoltativa come ogni azione. **Nessuna scadenza** (P3).
  - Effetto: una riga `decision_requests` con `asked_by` = il proprietario e
    la colonna nuova `automation_run_id` (`ON DELETE SET NULL`); gli avvisi di
    oggi (`decision.requested`, follower). Lo scrittore di `askDecision` va
    in `@stubwise/notifications` (il design lo dice), il server lo ri-esporta.
  - Attesa: l'esecuzione va in `waiting_event` sulla decisione (colonna
    `waiting_decision_id`, come `waiting_ticket_id`). **La sveglia nasce nel
    DB**: un trigger AFTER UPDATE su `decision_requests`, quando `answered_at`
    o `withdrawn_at` passano da null a un valore e c'è `automation_run_id`,
    inserisce l'input in `automation_run_inputs`. Vale per ogni porta (app,
    API, MCP) senza che il server tocchi il motore.
  - Dati scritti a ogni attesa (come R-J2): `decisione.arrivata` (booleano),
    `decisione.risposta` (il testo dell'opzione o il testo libero),
    `decisione.da` (persona). Ritirata: `false` e vuoti (l'unico caso).
  - **L'attesa senza scadenza (P3), controllata contro tetti e pulizie:**
    - `due_at` dell'esecuzione va a **NULL** (non resta il valore di prima):
      `claimRuns` prende le `waiting_event` con `due_at < adesso`, quindi un
      `due_at` vecchio la farebbe riprendere a ogni giro, in un ciclo senza
      fine. Con NULL la muovono solo gli input (la risposta, il ritiro, i
      controlli). Nel motore l'attesa non ha `until`: l'input `time` la ignora.
    - Il tetto di 100 esecuzioni aperte per automazione (`MAX_ACTIVE_RUNS`,
      consumatore e «avvia un'altra») conta `running`, `waiting_approval`,
      `waiting_project`, `suspended`: **non** `waiting_event`. Un'attesa
      infinita non lo consuma (come oggi un `wait`). Nessun cambio.
    - Le potature non la toccano: `pruneFinishedRuns` solo le finite da 90
      giorni, `pruneConsumedInputs` solo gli input consumati, gli eventi
      consumati dopo 7 giorni. La lease (5′) vale solo mentre si muove.
    - **Un buco da chiudere**: `decision_requests.ticket_id` è `ON DELETE
      CASCADE`. Eliminare la task cancella la decisione senza
      `withdrawn_at`, e l'esecuzione aspetterebbe per sempre. Il trigger della
      sveglia scatta anche AFTER DELETE di una riga aperta con
      `automation_run_id`, e vale come ritiro (`arrivata = false`).
    - Chi deve decidere viene disattivato o lascia il progetto: la decisione
      resta aperta, come oggi per una fatta da una persona. Il proprietario la
      ritira o ferma l'esecuzione; la pagina dell'esecuzione dice chi aspetta.
  - Un'esecuzione annullata, fallita o finita con una decisione aperta la
    **ritira** (stessa transazione del cambio di stato nell'esecutore).
  - La card d'inbox e la decisione nella task dicono «chiesta
    dall'automazione `<codice> #n`»: si **deriva a lettura** da
    `automation_run_id` (la regola delle card), mai scritto nell'evento.

- **D11 · «Registra decisione» (`recordDecision`).**
  - Passo: titolo, decisione, contesto, conseguenze (modelli con `{{…}}`),
    task (chiave, facoltativa), chi ha deciso (`PersonTarget` o nessuno;
    consiglio di default `decisione.da` se c'è un «chiedi» prima).
  - Scrive con `recordDecision` di `@stubwise/db`, `source = 'automation'`
    (CHECK allargato), `source_key = automation:<run>:<path>:<round>`
    (idempotente), `source_ref` con run e automazione. Permesso del
    proprietario: `decisions.record` nel progetto.
  - **Il registro resta mai scritto dall'AI**: i testi sono modelli scritti da
    una persona (chi costruisce l'automazione) con dati del flusso. Un
    riferimento a un **campo di un passo Claude** (o a un dato dentro un suo
    ramo che venga da lui) è un errore di configurazione `claude_in_decision`.
    `decisions-never-ai.test.ts` guadagna il caso «registra decisione» e un
    test sul sorgente che il passo non importi esecutori.
  - Nel registro si legge «registrata dall'automazione `<codice> #n`» (derivato
    da `source_ref`).
  - **Chi «ha deciso» (P4, deciso):** la persona che ha risposto
    (`decided_by_user_id`), con l'indicazione che la voce l'ha scritta
    l'automazione (derivata da `source = 'automation'` e `source_ref`).

- **D12 · «Aggiorna task» (`updateTask`).**
  - Passo: task (chiave), e uno o più fra stato (uno stato del progetto, per
    id), incaricato (persona o ruolo; **non Claude** qui: arriva con la 4b),
    inizio e scadenza (D5), valori dei campi (come «crea task»).
  - Scrive con `applyTaskPatch` spostata (D7) e lo scrittore dei valori, in
    una transazione, attore = il proprietario; nella storia `payload` porta
    `automationRunId` (vero solo alla scrittura: si scrive) e la pagina dice
    «via automazione». Permesso: `tickets.edit`.
  - **Il blocco vale**: nessuna GUC `block_check`. Una chiusura su una task
    bloccata fallisce `blocked_by_open` (la verifica preventiva e, se sfugge,
    il `SW409` del trigger), e il motivo nomina il bloccante solo se il
    proprietario lo vede.
  - Chiudere una task da qui fa nascere `task_closed`: la catena (`origin_run_id`)
    vale come per «crea task».

- **D12 · Scelte della v1 (4.2, approvate da 46 il 17 dic 2026).**
  - «Aggiorna task»: un campo assente o null **resta com'è**; nella v1 non si
    svuota una data né l'incaricato.
  - Tutti e quattro i passi nuovi hanno l'**approvazione facoltativa**, anche
    «trova task» (che non scrive), per uniformità con le altre azioni.
  - La sveglia della 0273 tace anche su un'esecuzione già finita; l'esecutore
    ritira la decisione aperta DOPO aver scritto la fine (nella transazione per
    la fine dal motore, subito dopo per «Annulla» e il fallimento interno).
  - «Riprova» su un'attesa la cui decisione si è chiusa a esecuzione ferma: una
    risposta si rimette in coda, un ritiro (o una decisione sparita) apre una
    richiesta nuova.
  - «Registra decisione» in una generale vuole la task (il progetto della voce).
  - Nel registro dell'esecuzione «chiedi una decisione» scrive una riga
    `waiting` (con la richiesta) e una `ok` all'arrivo; per il tetto dei 200
    effetti conta una volta.
  - I valori dei campi di «aggiorna task» (review 12): se il tipo della task è
    noto al costruttore (la task dell'evento col filtro dell'inizio su
    `task.tipo.id`, o quella di un «crea task»/«trova task» col nome e col
    tipo), il modulo offre solo i campi di quel tipo. Se non è noto, offre i
    campi di tutti i tipi del progetto (una volta per chiave), e all'esecuzione
    un campo che il tipo della task non ha fa fallire il passo con
    `unknownTaskField` (nessun valore scritto a metà).
  - La prova (review 7): i quattro passi girano coi piani dell'esecutore e non
    scrivono; «chiedi una decisione» si ferma e chi prova risponde (a nome di
    chi deciderebbe) o la ritira. Nella build app il contesto della prova non
    porta le task: «trova task» non cerca e dice «nessuna task trovata».

- **D13 · Le aziende nelle automazioni** (rimando della fetta 3 dello sviluppo prodotti).
  - Filtri: `task.azienda.id` e `task.azienda.ruoli` (con `contains`); «crea
    task» con l'azienda (D6); i valori dei campi «azienda» con la verifica di
    oggi (viva, stesso progetto, ruolo della colonna).

- **D14 · Disponibilità e build.**
  - `AUTOMATION_W4_AVAILABILITY` = F4 + `findTask`, `askDecision`,
    `recordDecision`, `updateTask` + `stubwise:milestone_created` (in 4.1 solo
    l'inizio; i passi in 4.2, quindi due costanti o una che cresce). Il server
    la usa; il desktop con `featureIntegrated("automations-w4")`.
  - Un worker vecchio risponde `not_available` sui passi nuovi (già oggi il
    `default` di `executeEffect`): nessuna scrittura a metà.

- **D15 · Claude che scrive bozze di automazione** (`claudeGuide.ts`).
  - Consiglio: la guida di Claude conosce i passi e l'inizio nuovi, perché una
    bozza fatta da Claude possa usarli (resta una bozza: pubblicare non è nel
    catalogo). Nel giro dei test anche `claude-actions-effects.test.ts`.

- **D16 · Limiti.**
  - Restano quelli di oggi: 200 effetti per esecuzione (il flusso dello sviluppo prodotti ne usa
    ~20), 50 giri per «per ogni». Nessun limite nuovo.

## Struttura dei file

**4.1**

- `packages/db/drizzle/0272_automation_milestone_created.sql` (+ journal con
  `when` più grande dell'ultimo su main): `ADD VALUE 'milestone_created'`
  (statement a sé), funzione e trigger AFTER INSERT su `milestones`,
  `custom_field_values_publish` che tace dopo un `task.created` della stessa
  transazione. Test `migration-0272.test.ts`.
- `packages/db/src/ticket-links.ts`: `insertTicketLink`; la rotta dei legami lo usa.
- `packages/shared/src/automations/`: `types.ts` (trigger, campi di
  `createTask`, `as`, `DateRule`), `triggerFields.ts` (campi nuovi; i campi
  personalizzati da un contesto), `fields.ts` (`outputsOf` con `as`,
  `triggerFields` col contesto dei campi), `engineInputs.ts`
  (`effect_result.fields`), `preview.ts` (`describe` di `createTask`),
  `plans.ts` (`planTask` con tipo, date, legami, valori), `validate.ts`
  (`project_only`, chiavi, `ValidateContext.customFields`), `availability.ts`.
- `packages/notifications/src/automation-event-fields.ts` (campi nuovi,
  `milestone_created`), `custom-field-writes.ts` (spostato), `load-plan-world`
  (tipi, stati, aziende, campi del progetto).
- `apps/worker/src/automations/effects.ts` (`createTask` ricco), `consumer.ts`.
- `apps/server`: `custom-field-values.ts` ri-esporta; `automations/model.ts`
  (disponibilità), `examples.ts` (esempi di `milestone_created`); `POST
  /api/milestones` con `customFields` (P1) e
  `docs/api/changes.json`.
- `apps/desktop`: `data/automations/` (prototipo: effetti, piani, esempi,
  eventi del traguardo creato), `pages/automations/builder/` (inizio, campi
  dei filtri con i selettori di tipo/opzione/azienda, sezione «crea task»
  ricca con `as`), i18n en/it.
- Docs: `docs/invariants/automations.md` (inizio nuovo, dati in uscita,
  createTask in una transazione), rimandi chiusi nel registro.

**4.2**

- `packages/db/drizzle/0273_automation_decisions.sql`:
  `decision_requests.automation_run_id`, `automation_runs.waiting_decision_id`
  (indice), trigger di sveglia, CHECK di `project_decisions.source` con
  `automation`. Test `migration-0273.test.ts`.
- `packages/notifications`: `decision-requests.ts` (`askDecision` spostata),
  `task-patch.ts` (`applyTaskPatch` spostata).
- `packages/shared/src/automations/`: i quattro passi in `types.ts`,
  `engineLoop.ts`/`engineInputs.ts` (l'attesa della decisione, i dati
  `decisione.*`), `restore.ts` (la ripresa di quell'attesa), `plans.ts`
  (`planFind`, `planAskDecision`, `planRecordDecision`, `planUpdateTask`),
  `validate.ts` (`claude_in_decision`), `triggerFields.ts`
  (`DECISION_FIELDS`).
- `apps/worker/src/automations/`: `effects.ts`, `executor.ts` (ritiro della
  decisione aperta alla fine), `waits.ts`.
- `apps/server`: `services/decisions.ts` ri-esporta; viste di decisione, card
  d'inbox e registro con l'origine derivata; `automations/runs.ts` (la vista
  dell'attesa).
- `apps/desktop`: prototipo (decisioni finte con l'automazione, registro),
  builder (quattro form), registro dell'esecuzione, card e pagina della
  decisione, registro decisioni, i18n.
- Docs: invariante (decisioni, registro, blocco), `CLAUDE.md` no (lo scrive 46).

## Task

### 4.1

1. **Migrazione 0272 e `insertTicketLink`.** Test prima: `milestone_created`
   all'INSERT, non per un traguardo nato chiuso, `origin_run_id` dalla GUC;
   valori nella transazione di un `task.created` → un evento solo; un ciclo e
   un secondo padre rifiutati dallo scrittore; la rotta dei legami invariata
   (i suoi test).
2. **Motore: dati in uscita.** `effect_result.fields`, `as`, `outputsOf`,
   `DateRule`; test del motore (anche la ripresa con `restoreState`) e di
   `scopeAt`. Validazione: chiavi sconosciute, `project_only`, tipo di
   un'ancora non data.
3. **Campi dell'inizio.** `automationEventFields` con tipo, traguardo,
   azienda, date, campi confermati (mai bozze) e `milestone_created`; test con
   righe vere e col ripiego sulla fotografia. Filtri: test del consumatore che
   un filtro su `task.tipo.id` e su `task.campi.<chiave>` fa partire o no.
4. **Lo scrittore dei valori nel package.** Spostamento puro + variante con la
   transazione; i test del server sui campi verdi senza modifiche.
5. **`createTask` ricco nel worker e nel piano condiviso.** Test: la catena
   delle date (7/21/… dal giorno del traguardo, fuso compreso), il padre, i
   «bloccata da», il tipo, l'azienda, i valori; un errore a metà non lascia
   niente; un passo rifatto non duplica e ridà gli stessi dati; permessi persi
   → `permission_lost`.
6. **Prototipo e builder.** Il flusso 1 dello sviluppo prodotti come test del prototipo (dalla
   creazione del traguardo alle 9 task con date e blocchi); il builder: inizio
   nuovo, filtri coi selettori, sezioni di «crea task». Giro filtrato del
   desktop con seed, architecture, i18n, ComingSoon, integration.
7. **Server e docs.** Disponibilità, esempi, `customFields` su `POST
   /api/milestones` (se sì), `api:check`/`api:snapshot`, invariante, rimandi.

### 4.2

1. **Migrazione 0273.** Test: la sveglia sulla risposta, sul ritiro e sulla
   cancellazione della task (cascata), e niente per una decisione senza
   esecuzione; il CHECK con `automation`; lo schema di prima che rifiuta una
   voce `automation` (la prova del rollback).
2. **Spostamenti** di `askDecision` e `applyTaskPatch`: i test del server
   verdi senza modifiche.
3. **Motore**: l'attesa della decisione, i dati `decisione.*` a ogni attesa,
   scadenza, ritiro, ripresa; `claude_in_decision`.
4. **Worker**: i quattro effetti, il ritiro alla fine dell'esecuzione;
   `blocked_by_open` su una chiusura bloccata; idempotenza di ognuno.
5. **Letture**: origine derivata su card, decisione, registro; test che una
   card vecchia senza campi la riceve lo stesso.
6. **Prototipo e builder**: il flusso 2 dello sviluppo prodotti (Approvato e Non approvato) come
   test del prototipo; le quattro form; il registro dell'esecuzione.
7. **Docs e regole**: invariante, `decisions-never-ai.test.ts`, guida di
   Claude (D15), rimandi.

## Rilascio e rollback

**4.1** — migrazione 0272 additiva (un valore di enum, un trigger, una
funzione ridefinita). Backup, **server → worker → caddy**, worker subito dopo
il server; non pubblicare automazioni con «traguardo creato» o `createTask`
ricco prima che il worker sia nuovo (un worker vecchio farebbe `not_available`
o ignorerebbe i campi nuovi). Nessuna env. Changeset dell'MCP solo se cambia
il pacchetto (oggi no: le automazioni passano dal catalogo).
Rollback: **non sicuro finché ci sono automazioni accese che usano i pezzi
nuovi** — prima metterle in pausa (query sui `flow` delle versioni pubblicate
con `milestone_created`, `as`, `taskTypeId`, `fields`, `startDate`,
`blockedByKeys`); poi consumare gli eventi `milestone_created` pendenti; poi
worker, server e caddy insieme. Il valore dell'enum resta (non si toglie); la
funzione dei webhook ridefinita è compatibile col server vecchio.

**4.2** — migrazione 0273 (due colonne, un trigger, un CHECK allargato).
Backup, nessuna esecuzione dei passi nuovi in corso, **server → worker →
caddy**.

Rollback: **NON sicuro finché esistono voci `source = 'automation'`**.
Verificato nel codice di oggi (16 dic 2026), cioè quello del server a cui si
tornerebbe:

- `GET /api/projects/:projectId/decisions` (`apps/server/src/routes/projects.ts`)
  risponde con `z.array(projectDecisionSchema)`, e `source` è
  `decisionSourceSchema`, uno `z.enum` CHIUSO
  (`packages/shared/src/schemas/project.ts`), senza `readerSchema`.
- In produzione il serializzatore è `serializerCompiler` di
  `fastify-type-provider-zod` 6.1.0: fa `safeParse` della risposta e, se
  fallisce, lancia `ResponseSerializationError`. L'error handler la risponde
  500 generico.
- Quindi **basta UNA voce `automation` in un progetto perché tutto il registro
  di quel progetto vada in 500** sul server vecchio: pagina del registro,
  MCP (`list_decisions`, azione `decisions.log`), e ogni lettura che passa da
  quella rotta. Il filtro `?source=automation` sarebbe un 400, il meno.
- Il Task 4.2-1 lo fissa con un test: una riga `automation` parsata con lo
  schema di prima fallisce, con quello nuovo passa.

La query di conteggio, prima di scendere:

```sql
select p.code, count(*) as voci
from project_decisions d join projects p on p.id = d.project_id
where d.source = 'automation'
group by p.code order by p.code;
```

Se il conteggio non è zero, le strade sono due (sceglie 46 nella voce del
deploy-log): tenere il 500 sul registro di quei progetti per la durata del
rollback, oppure riscrivere quelle voci come `manual` (il testo resta,
`source_ref` conserva l'origine) e rimetterle `automation` dopo la risalita:

```sql
update project_decisions set source = 'manual'
where source = 'automation';  -- source_ref.automationRunId resta: la risalita le ritrova
```

Inoltre, prima di scendere: pausa delle automazioni coi passi nuovi; le
esecuzioni in attesa di una decisione si annullano (le decisioni aperte si
ritirano con loro). Conteggio:

```sql
select count(*) from automation_runs where waiting_decision_id is not null
  and status in ('waiting_event', 'suspended');
```

Un worker vecchio con un'esecuzione ferma su un passo nuovo risponde
`not_available` e la fa fallire: non scrive niente. Le voci del deploy-log le
scrive 46; queste sono le query.

## Review focus

1. Un passo rifatto (riavvio dopo il commit) dà gli stessi dati in uscita, o
   un passo dopo cita una task diversa.
2. Date: un traguardo alle 23:30 UTC del 31 marzo è il 1° aprile a Roma; la
   catena parte da lì.
3. Una decisione risposta mentre l'esecuzione è in pausa: l'input resta in
   coda e vale alla ripresa; una risposta su un'esecuzione annullata non fa
   niente.
4. «Aggiorna task» chiude una task il cui bloccante il proprietario non vede:
   il motivo non nomina il bloccante.
5. «Registra decisione» con un modello che cita un campo di Claude dentro un
   ramo `forEach` di un passo Claude: deve essere `claude_in_decision`.
