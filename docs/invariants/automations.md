# Automations (area 7)

Le regole che reggono le Automations di progetto (fetta 1, migrazione 0169).
Il piano è `docs/plans/2026-11-12-integrazione-area7-fetta1-plan.md`; la
specifica è il prototipo (`apps/desktop/src/renderer/data/automations/`) e il
motore condiviso (`packages/shared/src/automations/`).

## Gli eventi nascono nel DATABASE, non nel codice (C1, 13 nov 2026)

- `automation_events` (l'outbox) la scrivono SOLO i trigger della 0169, nella
  transazione della scrittura che li genera: un rollback non lascia l'evento,
  un evento non esiste senza la sua scrittura. Nessun codice applicativo
  inserisce in quella tabella; chi pensa di doverlo fare sta aggiungendo uno
  scrittore che i trigger coprono già.
- I trigger e il loro evento:
  - `tickets` AFTER INSERT → `task_created`, **tranne una task nata in uno
    stato della famiglia `closed`** (0256, «Già fatta»: ciò che nasce già
    fatto non accende automazioni; il filtro è nella funzione, il WHEN non
    legge `project_statuses`);
  - `tickets` AFTER UPDATE quando `status_id` ENTRA nella famiglia `closed`
    (`project_statuses.family`) → `task_closed`. Fra due stati chiusi no;
    riaperta e richiusa sì. Vale per ogni scrittore dello stato (un ruolo con
    `roleUpdate`, o `status_id` scritto: l'enum `tickets.status` non c'è più
    dalla 0245); il filtro sta nel WHEN del trigger, non in `UPDATE OF` (un
    BEFORE trigger, che può riscrivere `status_id`, non conta per `UPDATE OF`);
  - `backlog_items` AFTER INSERT con `merged_into_id IS NULL` e `status <>
    'archived'` → `request_created` (la fusione dell'intake aggiorna una voce
    che c'è: non pubblica; una richiesta nata archiviata — «Già fatta», 0256 —
    nemmeno, e lo stesso vale per il messaggio `request_new` della Chat);
  - `backlog_item_tickets` AFTER INSERT con `role = 'converted_to'` →
    `request_converted` (la conversione di `convertBacklogItem`);
  - `milestones` AFTER UPDATE `open → closed` → `milestone_reached`.
- **Ciò che NASCE già fatto non è un evento — da qualunque porta (1 dic
  2026, decisione del maintainer, CAMBIO DI COMPORTAMENTO).** Una task
  inserita DIRETTAMENTE in uno stato della famiglia `closed` «nasce fatta»,
  chiunque la scriva — «Già fatta» di una proposta, ma anche l'app, l'MCP,
  Claude o ogni scrittore futuro che passi lo stato all'INSERT:
  - niente `task_created` (la funzione della 0256 la salta);
  - niente `task_closed`, né dell'automazione né il messaggio `task_closed`
    della Chat: quei trigger sono AFTER UPDATE quando `status_id` ENTRA in
    `closed`, e una task nata chiusa non ci entra mai;
  - niente lavoro della doc di prodotto dal trigger
    (`tickets_product_doc_closed`, anch'esso sull'UPDATE). Lo accoda solo chi
    lo vuole esplicitamente, con la stessa `product_doc_enqueue`: oggi SOLO
    `createTaskAlreadyDone` (`apps/server/src/services/already-done.ts`).
    Una task creata chiusa dall'app non aggiorna la doc di prodotto.
  Lo stesso per una richiesta inserita `archived`: né `request_created` né il
  messaggio `request_new` della Chat (il WHEN dei due trigger). Un traguardo
  inserito `closed` era già zitto (`milestone_reached` è sull'UPDATE).
  **Cosa cambia per le automazioni esistenti** con inizio «task creata»: fino
  alla 0256 una task creata dall'app direttamente in uno stato chiuso (per
  esempio «Fatto» scelto nel dialogo di creazione) le faceva partire; da lì
  NON più, e non parte nemmeno «task chiusa». Chi vuole che un'automazione
  scatti deve creare la task aperta e poi chiuderla (due eventi: `task_created`
  e `task_closed`). Il segnale è lo STATO della riga all'INSERT, non un flag:
  nessuno scrittore può dimenticarlo, e nessuno lo può aggirare se non
  creando la riga in uno stato aperto. Il prototipo del desktop fa lo stesso
  negli scrittori stessi (`createTaskAs`, `convertRequestAs`, `insertRequest`
  di `apps/desktop/src/renderer/data/api-mutations.ts`), e la classe di
  Claude di un `createTask` chiuso non dice «Avvisa» né «automazione».
  Fissato da `packages/db/src/migration-0256.test.ts` e da
  `me-mail-proposals-already-done.test.ts` sul server, da
  `born-done.test.ts` nel prototipo.
- **L'ordine nella stessa transazione** (Q5: prima la conversione, poi la task
  che ne nasce) lo dà il CONSUMATORE: gli eventi hanno `txid`
  (`txid_current()`), e quelli di una stessa transazione si leggono con
  `request_converted` prima di `task_created`. Il consumatore è UNO alla
  volta (`pg_try_advisory_xact_lock(CONSUMER_LOCK_KEY)`, chi non lo prende
  salta il giro): due consumatori con SKIP LOCKED si dividevano gli eventi
  di una stessa transazione, e l'ordine diventava un caso.
- **Il payload è una fotografia della riga** al momento della scrittura
  (numero, titolo, stato, incaricato; per una richiesta l'urgenza; per un
  traguardo nome e data). I campi completi dell'inizio (`triggerFields.ts`:
  codice, progetto, richiedente, «dal supporto»…) li compone il consumatore,
  perché alcuni (i richiedenti di una voce) si scrivono DOPO la riga, nella
  stessa transazione, e il trigger non li vedrebbe.

## Le due GUC locali alla transazione

- **`stubwise.automation_run_id`** è l'esecuzione che sta scrivendo. La
  imposta SOLO il motore, con `set_config('stubwise.automation_run_id', <id>,
  true)` prima dei suoi effetti; il trigger la copia in `origin_run_id`, e la
  catena (`chainAllows`, `CHAIN_MAX = 3`) si ferma da lì. Una persona o un
  altro processo non la impostano, quindi i loro eventi hanno
  `origin_run_id = null` e non hanno catena. Mai `set_config(…, false)`: una
  sessione del pool la porterebbe nelle transazioni successive di altri.
- **`stubwise.automation_events = 'off'`** spegne la pubblicazione, solo per
  la sua transazione. **Va usata da ogni operazione di massa** che crea o
  chiude task, richieste o traguardi senza essere un gesto di qualcuno: una
  migrazione, un backfill, un import, il riciclo degli stati, un job di
  manutenzione. Senza, ognuna sfornerebbe un evento per riga e le
  automazioni accese partirebbero a migliaia. Nelle migrazioni:
  `SELECT set_config('stubwise.automation_events', 'off', true);` come primo
  statement (il batch è UNA transazione, quindi vale fino alla fine).
  Gli scrittori di massa noti (oggi il trasloco e il cambio di famiglia
  degli stati, `routes/project-statuses.ts`) stanno nell'elenco
  `MASS_WRITERS` di `packages/db/src/automation-triggers-bypass.test.ts`,
  che controlla che aprano con la GUC: chi ne aggiunge uno lo mette lì.
  Le migrazioni di PRIMA della 0169 girano prima che i trigger esistano: una
  base appena migrata non ha eventi (`migration-0169.test.ts`, «nessuna
  valanga»).
- **`data_events` (0260, webhook delle chiavi API) è una SORELLA con la sua
  GUC, `stubwise.data_events`, che usano solo migrazioni e backfill.**
  Spegnere le automazioni NON spegne gli eventi sui dati: uno scrittore di
  massa che apre con `stubwise.automation_events = 'off'` produce comunque i
  suoi `task.updated` (`docs/invariants/api-webhooks.md`).
- **Nessuno aggira i trigger.** La GUC qui sopra è l'unico interruttore:
  nessun codice di app, worker, package o migrazione imposta
  `session_replication_role` né fa `DISABLE TRIGGER` (un evento perso non
  lo ritrova nessuno). L'unica eccezione è il passo di rollback scritto
  nella voce del deploy-log, lanciato a mano. Lo verifica un test sul
  sorgente, `packages/db/src/automation-triggers-bypass.test.ts`.

## Il consumatore

- **Nessun recupero retroattivo**: un evento nato prima che un'automazione
  fosse pubblicata (accesa) non la avvia. Il confronto è fra
  `automation_events.created_at` e la pubblicazione della versione attiva;
  accendere un'automazione non riprende gli eventi vecchi.
- Gli eventi consumati si marcano `consumed_at`; un evento senza automazioni
  che lo ascoltano si consuma lo stesso.

## L'esecutore (`apps/worker/src/automations/executor.ts`)

- **Il server non fa mai avanzare il motore.** Approvazioni, rifiuti, il
  progetto scelto, «Riprova», «Salta», la riaccensione entrano come righe di
  `automation_run_inputs`; le consuma l'esecutore, in ordine, uno alla volta.
- Lo stato vero è la riga `automation_runs` più il suo registro: a ogni giro
  il motore lo riprende con `restoreState`, come il prototipo. Un LEASE per
  esecuzione (`claimed_at`, 5′ rinnovati a ogni input, `SKIP LOCKED`, la
  presa con un gettone che solo chi l'ha presa rilascia); un worker morto la
  libera alla scadenza, un riavvio non perde niente. Gli input consumati si
  tolgono dopo 7 giorni (`pruneConsumedInputs`); il registro resta con la
  sua esecuzione. Coi passi di Claude
  (F3) la lease va ripensata: un passo lungo deve rinnovarla.
- **Gli effetti** (`effects.ts`) sono l'UNICO punto che scrive per
  un'automazione, con le scritture di oggi (`createTicket`, `createMilestone`,
  `createRequestItem` di `@stubwise/db`, le stesse delle persone; e
  `publishNotification`), a nome del proprietario. I piani sono quelli
  condivisi (`plans.ts` di `@stubwise/shared`, gli stessi della prova), col
  mondo (`world.ts`) letto dal DB prima di ogni effetto: i permessi del
  proprietario si ricontrollano a OGNI effetto.
- **Idempotenza**: un effetto per passo e giro (`automation_effects`, chiave
  `<run>:<path>:<round>`), scritto nella transazione della scrittura. Un passo
  rifatto ritrova l'effetto e risponde come la prima volta. Nella fetta 1 il
  giro è sempre 0 (`repeatUntil` è della F2: chi lo porta deve dare al giro
  il suo numero, o un passo ripetuto non scriverebbe più).
- La transazione di un effetto imposta `stubwise.automation_run_id`: gli
  eventi che genera portano l'esecuzione, e la catena si ferma da lì.
- **Pausa**: mai con un effetto in volo; si sospende al confine del passo. Il
  passo appena deciso (approvato, progetto scelto) si esegue lo stesso.
- **Chi approva** si risolve ORA (R-J8): la persona indicata, chi ha il ruolo
  nel progetto (la chiave del preset, o l'id di un ruolo fatto a mano), il
  proprietario di adesso — e solo chi vede il progetto. Nessuno → l'esecuzione
  fallisce con `no_approver` e il proprietario riceve `automation.failed`
  (R-J11).

## Le rotte del server (`apps/server/src/automations/`)

- Leggere vuole il progetto dell'automazione (membro, o full admin);
  scrivere vuole `automations.manage` lì. Nascosto e inesistente rispondono
  uguale: 404. Un'esecuzione la vede anche chi deve decidere su di lei ADESSO.
- La bozza si salva con `expectedRev`: un'altra persona l'ha cambiata dopo →
  409 `stale` col rev attuale (niente fusione silenziosa).
- Pubblicare e accendere: zero errori di configurazione (`configErrorsOf`,
  con la disponibilità della fetta 1: un passo fuori fetta è `not_available`
  e non si pubblica), i permessi del NUOVO proprietario dove il flusso crea;
  chi pubblica o accende diventa il proprietario, e `active_since` dice da
  quando l'automazione ascolta.
- Una decisione vale per il passo che aspetta (`expectedPath`,
  `expectedRound`): un altro passo, un altro giro o una decisione già in coda
  → 409 `stale`; un'esecuzione sospesa → 409 `suspended`. Chi decide si
  risolve ora.
- R-G5 nei flussi (un progetto fisso che chi guarda non vede resta senza id,
  e salvando si riprende dalla versione di prima), R-J12 nel registro.
- La prova (`/examples`) usa gli stessi campi dell'inizio del consumatore
  (`automationEventFields`) e gli stessi piani dell'esecutore: fallisce dove
  fallirebbe la vera. Il contesto non nomina nessuno di un progetto che chi
  prova non vede.

## Le card d'inbox

- I quattro `notification_kind` (`automation.approval`, `automation.failed`,
  `automation.notify`, `automation.paused`) sono `account_owner`: UNA persona
  per pubblicazione, scelta dal motore. Stato, approvatori, anteprima e link
  si DERIVANO dall'esecuzione a lettura (la regola delle card d'inbox, in
  CLAUDE.md), mai dal jsonb dell'evento: il campo `automation` della card
  (`automationCardsFor`, `apps/server/src/services/inbox.ts`) dice se
  l'esecuzione aspetta ancora chi legge (chi decide si risolve ORA) e se
  qualcuno ha già deciso. Nel jsonb restano solo gli id e il passo che
  aspettava alla pubblicazione (`path`).
- ⚠️ Esistendone righe, scendere d'immagine sul server NON è sicuro (500 su
  `/api/inbox`): la voce del deploy-log dice come pulire prima.

## I permessi

- `automations.manage` è di progetto: lo ha il preset Project Lead (e i full
  admin); gli altri preset e i ruoli personalizzati nascono senza.
- I permessi del PROPRIETARIO si ricontrollano a ogni effetto: `createTask` →
  `tickets.create`, `createMilestone` → `tickets.edit`, `createRequest` →
  `backlog.create`; `notify` non scrive, ma i destinatari devono vedere il
  progetto.

## Le tabelle

- `automation_run_log` è append-only: un trigger rifiuta ogni UPDATE.
- `automation_effects.idempotency_key` (`<run>:<path>:<round>`) è unica: un
  passo rifatto (riavvio, ritentativo) non duplica l'effetto.
- Al più UNA bozza per automazione (indice unico parziale su
  `automation_versions` `WHERE published_at IS NULL`).
- Le righe create da un'esecuzione portano `automation_run_id` (task,
  traguardi, voci di backlog; `ON DELETE SET NULL`): l'origine si DERIVA a
  lettura da lì, mai un nome di automazione scritto nella riga.

## L'inizio «email in arrivo» (F2, decisioni del maintainer del 13 nov 2026)

- **Tutte le email ricevute** dalla casella scelta all'accensione fanno
  partire l'inizio, anche quelle che il cancello dell'ammissione rifiuta;
  non quelle MANDATE dalla casella. Si pubblica dal poller Google, prima
  dell'ammissione (un trigger su `email_messages` perderebbe i rifiutati),
  e solo se la casella ha un'automazione accesa con quell'inizio.
- **Mai il botta e risposta**: un messaggio ricevuto in una conversazione
  in cui l'automazione stessa ha mandato un'email (una riga `mail_outgoing`
  con un suo `automation_run_id`, stessa casella, stesso `gmail_thread_id`)
  NON fa partire quell'automazione: sveglia solo le sue attese su quella
  conversazione. Senza questa regola un risponditore automatico o un
  rimbalzo la farebbero ripartire all'infinito, perché un evento della
  posta non ha origine e la catena non lo vede. Piano della F2, C-F2-5.
- **Le nostre email sono marcate, e una marcata non fa partire niente**
  (review F2, C2, decisione del maintainer *(M)*, 13 nov 2026). Ogni email
  di un'automazione porta `Auto-Submitted: auto-generated` (RFC 3834) e
  `X-Stubwise-Automation: <run>`. Un'email in arrivo con `Auto-Submitted`
  diverso da `no`, o da mailer-daemon/postmaster (i rimbalzi), NON fa
  partire automazioni (`isAutomatedMail`), ma sveglia le attese della
  risposta nella sua conversazione. È ciò che ferma due automazioni su due
  caselle che si rispondono: si fermano al primo giro. Le email delle
  persone partono tutte (F2-1): nessun filtro su `Precedence: bulk` o
  `List-Id`, e nessun tetto giornaliero (D2).

## L'email di un passo (F2)

- **L'eccezione dichiarata al mittente della Posta.** Fino all'area 7 il
  worker mandava un'email SOLO perché una persona aveva premuto Invia. Dalla
  F2 (Q4 = b) un'automazione accesa da una persona manda email da sola: il
  consenso è l'accensione (la casella scelta lì, `mailbox_account_id`) più
  l'approvazione del passo, se c'è. **Una riga di `mail_outgoing` nasce
  dall'Invia di una persona (con la sua bozza) O da un passo di
  un'automazione accesa da lei, dalla sua casella (senza bozza, con
  `automation_run_id`); nessun altro percorso automatico ne scrive.** Lo
  verifica l'elenco chiuso di `packages/db/src/mail-outgoing-writers.test.ts`
  (chi inserisce, chi cambia lo stato): un file nuovo lì è un modo nuovo di
  mandare posta, e va deciso.
- **La chiave è nella transazione del cursore.** L'esecutore scrive la riga
  (`queued`, `send_at` adesso: nessun «Annulla» dei 10 secondi, F2-2) e
  l'effetto `email` con la chiave `<run>:<path>:0` insieme. Il mittente la
  manda senza bozza (`users.messages.send`); il passo aspetta l'esito
  (`inFlight` nel cursore). `sent` → ok col messaggio nel registro;
  `failed` (anche `interrupted`) → il passo fallisce, e NESSUNO la rimanda
  da solo: solo «Riprova» del passo, che toglie la chiave dell'invio fallito.
  La Posta non annulla, riprova né elimina una riga d'automazione (409
  `automation_email`).
- **La posta di un'esecuzione è della SUA casella** (review F2, C1):
  `automation_runs.mailbox_account_id`, scritta quando la run nasce. Da
  quella manda, su quella si sveglia (e solo se l'automazione è ancora del
  proprietario della casella), e il contenuto della posta (R-J13, R-J16) lo
  legge il proprietario di QUELLA casella (`google_accounts.user_id`), non
  chi possiede l'automazione adesso: ripubblicare con un'altra casella non
  passa a un altro la posta di prima. `automations.listens_mail` dice se
  l'automazione ascolta la posta: una che manda soltanto non fa leggere
  niente.
- **Sempre e solo dalla casella del proprietario** (`automationMailboxOf`,
  la stessa regola per l'accensione, la prova e l'esecutore): una casella
  non più sua, disabilitata o senza `gmail.modify` fa fallire il passo
  (`mailbox_*`) e mette l'automazione in pausa (`mailbox_lost`, F2-4 = a).
- **Il tetto**: 20 email per esecuzione, contate sulla CATENA intera; la
  stessa conversazione per le email allo stesso indirizzo nella stessa
  esecuzione.
- **Le attese** (`waiting_event`): la scadenza è `due_at`; la risposta la
  sveglia SOLO un messaggio ricevuto nella stessa conversazione e nella
  stessa casella (`waiting_thread`), la task chiusa SOLO quella creata dal
  passo nella stessa esecuzione (`waiting_ticket_id`). Un input arrivato in
  pausa resta in coda e vale alla ripresa (F2-6 = a). Il testo della
  risposta lo vede solo il proprietario (`hideReplies`, R-J16); di
  un'esecuzione partita da un'email, mittente, oggetto e testo pure (R-J13).
- **Gli inizi a orario** scattano una volta per automazione e giorno locale
  (Europe/Rome) per il vincolo di `automation_schedule_fires`, e non
  recuperano i giorni persi.

## I passi di Claude (F3) e l'eccezione Q8

- **L'unica eccezione all'invariante delle serie (Q8 = a *(M)*).**
  Un'automazione PUÒ avviare un passo di Claude senza un umano (da un
  evento, a orario, da un'email). Alle condizioni, tutte in
  `apps/worker/src/automations/claude-step.ts`: il passo non esegue azioni
  (nessuno strumento, nessun MCP, un turno; le azioni sono i passi del
  flusso coi permessi del proprietario); il budget mensile si controlla
  prima di OGNI passo (D1, `aiBudgetState`, anche dentro un «per ogni» e a
  metà di un'esecuzione partita col budget); ogni passo passa dal runner che
  traccia con `automation_step`; l'input di fuori è non fidato e delimitato.
  Nessun altro percorso automatico (serie del calendario, pulse, brief, giro
  notturno) prende questa eccezione: lo controllano
  `apps/worker/src/automations/q8-exception.test.ts` (il passo lo importa
  solo l'esecutore; `calendar-auto.ts` non nomina esecutori di agenti) e
  `decisions-never-ai.test.ts` (il registro decisioni resta fuori).
- **Il budget in un posto** (`aiBudgetState`, `@stubwise/notifications`):
  esaurito, il passo non chiama il modello e l'esecuzione resta `running`
  con `aiWaiting: monthly_budget`, ripassa ogni 15′ e riparte dal passo; un
  errore del provider aspetta allo stesso modo. Solo una risposta arrivata e
  fuori forma fa fallire (`unknown_outcome`/`bad_field`/`too_many` del
  motore, `claude_invalid` se non è JSON); mai un ramo.
- **Il risultato si salva prima del ramo**, col cursore: una ripresa dopo il
  commit non richiama il modello (un crash prima del commit sì: costo
  accettato).
- **La prova** (`POST …/test/claude`) la lancia solo chi gestisce, rifà il
  budget, usa lo STESSO prompt (`buildClaudePrompt` di shared) e scrive solo
  la riga dei consumi (owner `automation_id`, senza run). La stima
  (`…/test/estimate`) è gratuita.
- **Chi legge la motivazione**: per chi non è il proprietario della posta,
  una riga di Claude su un dato tinto perde `reason` e i campi di testo
  (`reasonHidden`, C-F3-7), oltre a R-J13 e R-J16.


## Le generali, il webhook in arrivo e la catena (F4, 13 nov 2026)

- **Una generale è nascosta = inesistente** a chi non ha
  `automations.general.manage` d'istanza (la chiave è distinta da
  `automations.manage`, che resta di progetto: il catalogo vieta una chiave a
  due livelli). La regola sta in `seesAutomation`/`canManage`
  (`apps/server/src/automations/model.ts`) e la usano elenco, dettaglio,
  esecuzioni, «Da decidere», inbox, ricerca. Una generale ascolta gli eventi
  di Stubwise di ogni progetto che il proprietario vede, e OGNI effetto
  ricontrolla il permesso d'istanza del proprietario (`generalLost` →
  `permission_lost` → pausa, D5). Nella sezione di un progetto le sue
  esecuzioni aperte arrivano a ogni membro solo con codice e stato.
- **Il webhook è una porta pubblica.** Il segreto si salva come sha256 ed
  esce in chiaro solo da creazione e rigenerazione; rigenerare invalida
  subito il vecchio. Il tetto (scelto per automazione da chi la gestisce,
  F4-2 = c) non supera MAI il massimo d'istanza
  (`AUTOMATION_WEBHOOK_MAX_PER_*`), e si conta in Postgres
  (`automation_source_hits`), non in memoria. Il corpo è controllato coi
  campi della sorgente (`checkEventFields` di shared, la stessa regola della
  prova e del prototipo) e nell'outbox entra solo la PROIEZIONE sui campi
  dichiarati: le chiavi in più non arrivano ai passi. I campi restano non
  fidati (`taint.ts`, F3-1). 404, 413 e 429 non scrivono negli eventi
  recenti (un 429 aggiorna solo il contatore della sua finestra, che si
  conta in una transazione a sé prima del parse, così un errore dopo non lo
  annulla). Le chiavi `__proto__`, `constructor`, `prototype` non diventano
  MAI campi né percorsi (`sourceFields.ts`), e un esempio che le contiene si
  rifiuta: il corpo è pubblico, e seguirle scriverebbe su `Object.prototype`
  del processo. Il segreto è redatto nei log delle richieste
  (`PATH_TOKEN_PREFIXES` in `app.ts`). «Un webhook per automazione» si
  controlla sotto il lock della riga della sorgente.
- **Il cliente sceglie solo fra le righe della tabella.** La chiave è
  `clientKeyOf` di shared (trim + minuscole) in scrittura E in ricerca (un
  CHECK la tiene così nel DB). Una riga verso un progetto che il
  proprietario non vede vale come fuori tabella (R-G5), e chi gestisce le
  integrazioni non tocca (né reindirizza, né toglie) una riga verso un
  progetto che non vede: 404. «Remember for
  <client>» scrive la tabella solo con `integrations.manage`: senza, 403 e
  non si sceglie niente.
- **«Avvia un'altra» passa da `planStartAutomation` di shared**, a ogni
  effetto: esiste e il proprietario la vede, la può gestire (R-J21), è
  accesa, non è nella catena, la catena non è a `CHAIN_MAX`. La figlia
  riceve l'evento della madre e porta `parent_run_id`; un passo rifatto non
  crea una seconda figlia (effetto `run`).
- **R-J13 lungo la catena**: una figlia di un'esecuzione partita da
  un'email porta la casella d'ORIGINE in `mail_origin_account_id`, e la posta
  la legge solo il proprietario di quella casella, anche se la figlia è di
  un altro. Non si unifica con `mailbox_account_id`: quella è la casella da
  cui l'esecuzione MANDA (C1 della F2), questa quella di cui l'evento PORTA
  la posta.
- **La tinta segue l'evento lungo la catena**: la figlia di una madre il cui
  inizio porta dati di fuori (sorgente, email, richiesta dal supporto) — o
  che era a sua volta non fidata — nasce con `event_untrusted`. Ogni campo
  del suo inizio è allora un ingresso da fuori (`TaintOptions.eventUntrusted`):
  l'esecutore gira col flusso di `forceApprovalForUntrusted` e la vista
  nasconde ciò che Claude ne ricava. Origine della posta e segno si decidono
  dall'INIZIO della madre, mai dalla forma dell'evento (un webhook può avere
  un campo `email`).

## Il budget e i passi tenuti (area 9, F4, 16 nov 2026)

- **Un passo tenuto per il budget riparte da solo quando il budget torna**
  (mese nuovo o tetto alzato), al giro del consumatore. Diverso dal
  `budget_held` dei job delle task, che resta com'è.

## Claude scrive solo BOZZE (area 10, 19 nov 2026)

- Le voci del catalogo di Claude sulle automazioni sono tre:
  `createAutomation`, `saveAutomationDraft` e `deleteAutomationDraft`, e
  solo di progetto (`projectId` obbligatorio).
- **Mai nel catalogo** (`claude-actions-never.test.ts`): pubblicare,
  accendere, mettere in pausa, duplicare, avviare un'esecuzione, approvarla o
  rifiutarla.
- Per questo una bozza creata da Claude è A. Nasce spenta e senza
  proprietario, quindi non avvisa e non fa partire niente. Il suo
  «Annulla» è `deleteAutomationDraft`, che su un'automazione mai pubblicata
  la cancella tutta.
- Chi aggiungesse «e accendila» renderebbe Claude capace di agire a nome
  del proprietario di un'automazione. È un cambio di prodotto, non una voce
  in più.
- La prova di una bozza creata da Claude la fa il renderer, sugli esempi
  (`GET …/examples`) e col motore condiviso, e segna la bozza provata
  (`POST …/tested`, come la prova a mano: decisione dell'orchestratrice, 19
  nov 2026) a nome di chi l'ha chiesta. Non chiama il modello:
  `…/test/estimate` e `…/test/claude` restano fuori dal catalogo.

## Sviluppo prodotti, fetta 4.1: «traguardo creato», i dati nuovi, il «crea task» ricco (16 dic 2026)

Piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`, migrazione 0272.

- **«Traguardo creato» (`milestone_created`)** nasce nel DB come gli altri: il
  trigger `milestones_automation_created`, AFTER INSERT, **tranne un
  traguardo nato chiuso** (la regola della 0256). La GUC
  `stubwise.automation_events` lo spegne come gli altri. Il prototipo
  segnala allo stesso modo (`createMilestoneAs`, mai per un nato chiuso).
- **I dati dell'inizio si confrontano per id**: `task.id`, `task.tipo.id`,
  `task.traguardo.id`, `task.azienda.id` (con `nome` accanto e
  `task.azienda.ruoli`), `task.inizio`, `task.scadenza`, `traguardo.id`,
  `traguardo.data`, e i campi personalizzati confermati del bersaglio
  (`task.campi.<chiave>`, `traguardo.campi.<chiave>`; una tabella è un elenco
  di celle). Li compone il consumatore dalle righe vere
  (`automationEventFields`), il prototipo con la stessa regola
  (`taskHappening`). Sono fidati come titolo e stato: non entrano nella tinta.
  La validazione li conosce dai campi del progetto
  (`automationCustomFieldsOf` sul server, `automationCustomFieldsFrom` nel
  desktop): un `task.campi.<chiave>` che il progetto non ha è `unknown_ref`.
- **I dati in uscita di un passo** (`as`, solo «crea task» in 4.1): il motore
  scrive `<as>.id`, `<as>.codice`, `<as>.titolo`, `<as>.inizio`,
  `<as>.scadenza`, `<as>.traguardo.id` dall'esito dell'effetto
  (`effect_result.fields`). I passi dopo citano una task, un traguardo o
  un'ancora di data per CHIAVE di dato, mai per id di passo (`milestoneRef`
  resta per i flussi di prima). **Un passo rifatto ridà gli stessi dati**:
  l'esecutore li rilegge dalla task creata (`taskOutputs`), non li ricorda.
- **Il «crea task» ricco è UNA transazione** (worker): la task col tipo,
  l'azienda e le date nell'INSERT, i legami con lo scrittore unico
  `insertTicketLink` di `@stubwise/db` (lock dei legami del progetto, un
  padre solo, nessun ciclo; lo usa anche la rotta dei legami), i valori con
  `writeFieldValuesTx`. Un rifiuto dopo la task (un valore, un legame) la
  annulla con tutto il resto (`Refused` in `effects.ts`). Il prototipo
  controlla i valori PRIMA di creare (`planNewTaskValues`) e trattiene i
  segnali finché legami e valori non ci sono.
- **Le date relative contano giorni di CALENDARIO** (P2): un giorno vale com'è,
  un istante (la data di un traguardo) il suo giorno a Europe/Rome
  (`dateRules.ts`, lo stesso fuso della settimana). Un'ancora vuota è
  `bad_date`, l'inizio dopo la scadenza `start_after_due`.
- **Tipo, azienda fissa e valori sono id di UN progetto** (D8): validi solo in
  un'automazione di progetto e col progetto `own` (`project_only`
  altrimenti). Padre, bloccanti e traguardo devono essere del progetto della
  task e visibili al proprietario (`task_not_found`, `milestone_not_found`).
- **Review della #222 (16 dic 2026):**
  - **Valori e legami vogliono `tickets.edit`** del proprietario nel progetto,
    come dalle rotte (`checkEditTasks` nel mondo dei piani): un «crea task»
    con valori, padre o bloccanti e un proprietario che crea soltanto è
    `permission_lost`, e la task non nasce. Nessuna scalata.
  - **La tinta copre padre, bloccanti, traguardo, azienda e le persone dei
    valori**: un dato di fuori lì chiede sempre l'approvazione
    (`untrusted_target`), e l'anteprima di chi approva mostra tipo, padre,
    bloccanti, azienda, inizio, scadenza e valori.
  - **Un orologio solo per le date di un passo**: senza regole `dueInDays`
    resta com'era (i flussi pubblicati non cambiano); con una regola sul passo
    anche `dueInDays` conta il giorno a Roma.
  - **Bloccanti senza doppioni e senza il padre**; una task di un altro
    progetto è `task_other_project`.
  - **Il nome dei dati (`as`) ha il suo problema, `bad_name`**: lettere,
    cifre e «_»; mai una radice dell'inizio (`task`, `traguardo`,
    `richiesta`, `email`, `risposta`, `avvio`, `decisione`), l'elemento di un
    «per ogni» o un campo di Claude; unico, salvo due passi nei rami
    alternativi di una condizione (o in uscite diverse di Claude).
  - **Un tipo archiviato o un campo che il tipo non ha più** sono
    `unknown_ref` (`ValidateContext.taskTypeFields`); il costruttore li
    mostra «non più disponibili» e li fa togliere.
  - Nel prototipo legami e valori si controllano PRIMA di creare la task
    (`automationLinksRefusal`, `planNewTaskValues`) e si scrivono senza il
    permesso della task padre o bloccante: vale quello del progetto, come nel
    worker.


## Sviluppo prodotti, fetta 4.2: «trova task», le decisioni, «aggiorna task» (17 dic 2026)

Piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md` (D9–D12 e le scelte
della v1), migrazione 0273.

- **La sveglia di una decisione nasce nel DB** (D10): il trigger
  `decision_requests_wake_run` mette in `automation_run_inputs` l'input
  `{ kind: "event", payload: { kind: "decision", decisionId, arrivata,
  risposta, da } }` quando una richiesta con `automation_run_id` riceve la
  risposta, viene ritirata, o sparisce aperta con la sua task (la cascata vale
  come ritiro). Vale per ogni porta (app, API, MCP) senza che il server tocchi
  il motore. **Tace su un'esecuzione che non c'è più o già finita.** Il
  prototipo fa lo stesso col segnale `decision_closed` (`answerDecision`,
  `withdrawDecision`, `taskDelete`).
- **L'attesa di una decisione non ha scadenza** (P3): il motore la aspetta con
  `awaiting.kind = "decision"` e `waitingUntil` null; il tempo non la muove.
  L'esecutore scrive `waiting_decision_id` e **`due_at` a NULL** (con un valore
  vecchio `claimRuns` la riprenderebbe a ogni giro). Le attese senza scadenza
  non contano nel tetto delle esecuzioni aperte, come un `wait`.
- **I dati `decisione.*` si riscrivono a ogni attesa** (come R-J2): con la
  risposta `arrivata = true`, il testo dell'opzione (o quello libero) e chi ha
  risposto; ritirata o sparita `false` e i dati vuoti. Mai la decisione di
  prima.
- **La fine ritira**: un'esecuzione finita, fallita o annullata con una
  decisione aperta la ritira, DOPO aver scritto la fine (la sveglia tace, niente
  in coda). «Riprova» su un'attesa la cui decisione si è chiusa a esecuzione
  ferma: una risposta si rimette in coda, un ritiro apre una richiesta nuova.
  Una risposta arrivata mentre l'esecuzione è sospesa resta in coda e vale alla
  ripresa.
- **Chi decide**: una persona vera (mai Claude) che vede la task
  (`canDecideOn`, la regola di `canSeeTicket`); chiedere vuole `tickets.comment`
  del proprietario, come la rotta. Lo scrittore è uno,
  `insertDecisionRequest` di `@stubwise/notifications` (il server lo
  ri-esporta).
- **«Registra decisione» e il registro mai scritto dall'AI** (D11): i testi
  sono i modelli di chi costruisce coi dati del flusso; un campo di Claude (anche
  dentro i suoi rami e negli elementi di un «per ogni» su un suo elenco), nei
  testi o in «ha deciso», è `claude_in_decision` e il flusso non si pubblica.
  Il dato si segue anche attraverso un altro passo (review PR #225): i dati di
  un «crea task» o di un «chiedi una decisione» che ci SCRIVE un testo di
  Claude (titolo, descrizione, valori, date; domanda, opzioni) sono TUTTI di
  Claude (conservativo). Una SCELTA di Claude (chi decide, la task,
  l'incaricato, il padre, i bloccanti, il traguardo, l'azienda; il traguardo di
  «trova task») no (ritocco dopo la #225): i dati restano scritti da persone o
  dal database, ma sono NON fidati, e un testo che li cita chiede
  l'approvazione (sotto). La divisione sta in `passThrough` (`texts` e
  `picks`); le scelte di Claude da dati fidati stanno in un insieme a sé della
  tinta, non in `taintedKeys`: non vengono da fuori e non nascondono niente a
  chi guarda una run. Contano i passi che POSSONO girare prima
  (`reachingSteps`, review della #227), senza inseguire la precisione: l'intero
  sottoalbero di ogni fratello precedente a ogni livello (un ramo può essere
  stato preso), i passi che contengono e, per un giro, l'intero corpo (gira
  già nel giro prima). Una task creata dalla risposta di un «chiedi» di Claude
  resta di Claude anche se dopo c'è un altro «chiedi». Solo `decisione.*`
  citata DIRETTAMENTE dal passo vale la risposta dell'ultimo «chiedi» prima
  (`lastAsks`: l'ultimo, più quelli nei sottoalberi dei fratelli dopo di lui e,
  in un giro, tutti quelli del corpo). Accettato, conservativo: una radice
  ricavata da `decisione` resta di Claude anche quando, all'esecuzione, la
  risposta che legge è quella di un «chiedi» fisso venuto dopo quello di
  Claude. **Il passaggio dal database** (review della #227, D1): se prima di
  un «trova task» può girare un «crea task» (anche senza nome) o un «aggiorna
  task» che scrive un TESTO di Claude (titolo, descrizione, date, valori), la
  task trovata può essere quella: le uscite del «trova task» sono di Claude
  (`taskTexts`). **E le uscite di «trova task» sono SEMPRE non fidate**
  (verifica della #227, decisione dell'orchestratrice): la task trovata può
  portare un testo scritto da fuori o da Claude in un'esecuzione precedente o
  da un'altra automazione, che nessuna analisi del flusso vede. Un testo del
  registro o di una domanda che le cita chiede l'approvazione
  (`untrusted_target`), qualunque cosa ci sia prima. Per ogni testo letto dal
  database la difesa è l'approvazione di una persona, come per una bozza
  pubblicata. Limite dichiarato: i dati dell'evento (`task.*`, `traguardo.*`)
  sono il contenuto dell'oggetto così com'è nel progetto, e restano fidati
  come prima. Conservativo e accettato (review della #227): un valore di un campo
  personalizzato di «crea task» è un TESTO anche quando il campo è
  un'azienda, quindi un'azienda scelta da Claude lì dà `claude_in_decision`,
  non l'approvazione.
  **Decisione del maintainer (17 dic 2026): un testo FISSO scritto da Claude
  in una bozza di automazione va bene** — la bozza la pubblica una persona, e
  il testo conta come suo. Restano vietati due casi: i dati che Claude produce
  IN ESECUZIONE (`claude_in_decision`, il flusso non si pubblica) e i dati non
  fidati senza approvazione: un testo di «registra decisione» (titolo,
  decisione, contesto, conseguenze) o la domanda e le opzioni di «chiedi una
  decisione» che citano un dato non fidato (email, webhook, sorgente, una
  richiesta dal supporto, o un dato ricavato da loro attraverso un passo)
  chiedono l'approvazione (`untrusted_target`, forzata dal costruttore).
  `source = 'automation'`, `source_key = automation:<run>:<path>:<round>`
  (idempotente), `source_ref` con l'esecuzione. «Ha deciso» è chi ha risposto
  (P4); vuole `decisions.record` del proprietario. Lo verifica
  `decisions-never-ai.test.ts`.
- **L'origine si deriva a lettura**: «chiesta dall'automazione `CODE #n`» su
  richiesta, card `decision.requested` e decisione nella task, «registrata
  dall'automazione…» nel registro, da `automation_run_id` e da `source_ref`
  (`automationOriginsOf`). Mai scritta nell'evento: vale anche per le card di
  prima.
- **«Aggiorna task»** (D12) scrive con `applyTaskPatch` (spostata in
  `@stubwise/notifications`) e `writeFieldValuesTx`, in UNA transazione,
  attore il proprietario, con `tickets.edit`; la storia porta
  `automationRunId`. **Il blocco vale** (nessuna GUC): una chiusura su una task
  bloccata è `blocked_by_open`, e il motivo nomina il bloccante solo se il
  proprietario lo vede. Un campo assente o null resta com'è (v1). Mai Claude
  come incaricato (arriva con la 4b) — **dalla 4b (18 dic 2026) Claude sì**,
  solo su una task di un tipo «analisi», col `runs.start` del proprietario,
  e il lavoro di analisi si accoda nella transazione dell'effetto
  (`enqueueAnalysisRun`); un rifiuto lascia l'assegnazione e lo dice nel
  registro. Anche «crea task» (`{ claude: true }`, con un tipo «analisi»).
  Regole in `docs/invariants/task-analysis.md`.
- **«Trova task»** (D9) non scrive: la task col numero più basso fra quelle che
  il proprietario vede, nel traguardo e del tipo; più di una → la prima e una
  riga d'avviso; nessuna → `<as>.trovata = false` e il flusso prosegue. Un
  passo rifatto ridà la stessa task (l'effetto la ricorda).
- **Solo nelle automazioni di progetto** «trova task» e «aggiorna task»
  (`project_only`); una task di un altro progetto è `task_other_project`. Una
  chiave che sceglie la task o la persona da un dato di fuori chiede
  l'approvazione (tinta); la task trovata in un traguardo che Claude ha
  ricavato da un dato di fuori è scelta da Claude (F3-1), e aggiornarla chiede
  l'approvazione.
- **Una persona disattivata** (`users.deactivated_at`) non è incaricata né
  decide, e non conta fra chi ha un ruolo: «crea task» e «aggiorna task»
  falliscono `assignee_deactivated` (review PR #225).
- Un worker vecchio risponde `not_available` sui quattro passi: non scrive
  niente.

## Sviluppo prodotti, fetta 5: «crea cartella Google» (18 dic 2026)

Piano `docs/plans/2026-12-18-sviluppo-prodotti-5-drive-plan.md` (D3, S5).

- **Il passo `createDriveFolder`** crea la cartella Google del traguardo della
  chiave (`traguardo.id` dell'evento, o un traguardo creato prima) col service
  account dell'istanza, con la STESSA funzione del bottone
  (`createMilestoneFolder`, `docs/invariants/drive.md`) e la chiave
  dell'effetto come chiave d'idempotenza: un passo rifatto ridà la stessa
  cartella. Solo nelle automazioni di progetto (`project_only`); il
  proprietario deve avere `drive.manage` nel progetto, ricontrollato prima
  dell'effetto (`driveManageLost`).
- **Senza approvazione di suo** (decisione del maintainer): non tocca la
  casella di nessuno. Resta la regola F3-1: un traguardo scelto da un dato di
  fuori (Claude che legge un'email) chiede l'approvazione.
- **Scrive `cartella.url` e `cartella.nome`** per i passi dopo (un'email col
  link): `cartella` è una radice fissa e riservata, come `decisione`, e vale
  l'ultimo passo. Un traguardo che ha già la cartella: il passo riesce ed
  espone quella.
- **Un errore della madre o del service account fa fallire il passo** col
  motivo (`driveFolder`, il codice in `params.error`), senza creare niente.
- **Il registro** lo scrive il worker con `recordFolderCreatedByAutomation`
  (l'unica eccezione allo scrittore del server, `change-log.md`), con
  `via: automation`. Un worker senza `ENCRYPTION_KEY` passato all'esecutore
  risponde `not_available`.
- **Il token delle app** (fetta 6) non crea né modifica automazioni (D11):
  il passo è raggiungibile solo da un'automazione accesa da una persona.
