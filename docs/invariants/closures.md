# Chiusure automatiche

Design: `docs/plans/2026-11-30-chiusure-automatiche-design.md` (30 nov 2026,
con le scelte del maintainer in §10). Piano accanto. Deploy e rollback:
voce «Chiusure automatiche» di `docs/operations/deploy-log.md`.

## Uno scrittore solo: `packages/db/src/closures.ts`

- Ogni chiusura, riapertura e card passa da lì: dal worker (posta,
  rilasci) e dal server (conferma, «Lascia aperta», «Riapri»). Le funzioni
  sono `applyClosure`, `suggestClosure` e `reopenClosure`.
- `applyClosure` RIVALIDA da sé dentro la transazione, col lock della voce:
  nessun chiamante può saltare la rivalidazione.
- Una copia della regola in un'app è la divergenza che lo scrittore esiste
  per evitare.

## La rivalidazione (`revalidateTarget`)

- **Stesso progetto**, e con una fonte mail la voce dev'essere del THREAD
  di quella mail, o (0263) soddisfare le condizioni fra thread con una mail
  INVIATA (vedi «Fra thread»). Lo ricontrolla il codice, non lo dice il prompt.
- **Una chiusura AUTOMATICA vuole il thread della STESSA casella**
  (`thread_id` del provider + `account_id`): `revalidateTarget` con `auto`
  rifiuta con `not_same_mailbox_thread` una voce legata solo per
  `rfc_message_id`. Il Message-ID lo sceglie chi manda la mail: un estraneo
  può mandare una mail col Message-ID di un altro thread e poi «risolto». Il
  legame fra caselle per chiave resta per il contesto del prompt e per le
  card (decisione del maintainer, revisione di sicurezza del 30 nov 2026).
  Le voci di `closureTargetsOfThread` portano `sameMailboxThread`; il worker
  tenta da sola solo quelle, e `applyClosure` lo ricontrolla comunque.
- **Task**: non già chiusa. Nessun job dell'agente vivo né `held`, nessuna
  domanda `ask_user` aperta, nessun piano in attesa, nessuna PR aperta. Una
  task occupata non si chiude da sola: diventa una card. **Dalla posta, da
  sola**, in più: nessuna `decision_requests` aperta (`decision_open`) —
  anche questa una card. Una persona che conferma la card la chiude
  comunque. ⚠️ **Una task in lavorazione (famiglia `active`) si chiude da
  sola come una da fare** (3 dic 2026, decisione del maintainer: il motivo
  `task_active` non c'è più). Restano «occupata», quindi card: job vivi o
  `held`, `ask_user` aperta, piano in attesa, PR aperta e `decision_open`.
- **Richiesta**: `new`/`refining`/`ready`, nessuna sessione di refinement
  attiva, nessun `backlog_jobs` vivo (`queued`/`running`) sulla voce
  (`payload.itemId` di una stima o `result_item_id`): `backlog_job_alive`,
  card.
- **Proposta**: ancora `classified`/`proposed`.
- **Una voce RIAPERTA non si chiude più da sola** (1 dic 2026, revisione del
  backfill): con `auto`, se la voce ha una chiusura qualsiasi in stato
  `reopened`, `revalidateTarget` risponde `reopened_before`, un motivo da
  card. Vale per ogni fonte e per sempre, nemmeno con la STESSA mail:
  «Riapri» è una persona che ha detto «non è fatta» (e dal 10 dic 2026 non
  c'è più nessun tetto che la fermerebbe comunque). Sta nello scrittore,
  quindi copre la posta della #170 e il backfill.

## La posta: cosa si chiude da solo

- Si chiude da sola solo con `confidence: "high"`, e solo una voce del
  thread che passa la rivalidazione (o, dal 0263, una voce di un altro
  thread con una mail INVIATA: vedi «Fra thread»). **Il mittente non conta** (scelta 1 del
  maintainer): anche una mail del cliente chiude. E dal 3 dic 2026 anche
  una mail MANDATA dal titolare della casella, che ora entra ammessa e si
  classifica (`docs/invariants/mail-calendar.md`).
- **Una voce «proposta» si mostra con le sue AZIONI** (9 dic 2026, il caso
  Valsecchi): `proposalClosureTitle` di `packages/db/src/closures.ts`, una
  regola sola per la classificazione e la rilettura (`closureTargetsOfThread`),
  il backfill e la nota di rilascio. Prima le azioni («task: … · request: …»,
  mai un uuid degli args strutturati; una descrizione libera può contenere un
  link), poi il riassunto della mail come contesto, tetto `PROPOSAL_CLOSURE_TITLE_MAX`; senza
  azioni solo il riassunto. Col riassunto da solo il modello vedeva la mail,
  non il lavoro, e «ho fatto i tre punti» non chiudeva niente. Dal 10 dic
  2026 ogni azione porta anche il suo dettaglio fra parentesi (la descrizione
  di una task o di una richiesta, il testo di una decisione; un commento è
  già il suo testo), tagliato a 200; tetto 900: una task «solo sulle pagine
  con form» la cui descrizione ammette «oppure alla prima interazione» non
  sembra più un lavoro diverso. Limite noto: il taglio a 200 per azione può
  togliere proprio l'alternativa ammessa, se sta in fondo a una descrizione
  lunga.
- **La confidenza con un perché, e le regole in più** (10 dic 2026, misurato
  su Valsecchi e su BRV2): i tre prompt che chiedono `high`/`low`
  (classificazione, rilettura, backfill) vogliono un `reason` PRIMA di
  `confidence`, una frase che cita la prova. `reason` non si salva, non si
  mostra e non va nei log (cita le mail): gli schemi non lo dichiarano e lo
  scartano. Le regole in più sono una costante sola,
  `CLOSURE_CONFIDENCE_RULES` (`apps/worker/src/google/closures.ts`), uguale
  nei tre prompt:
  - esplicito il titolare che dice in prima persona di aver fatto o inviato
    proprio ciò che la voce chiede; «organizzato/fissato» vale SOLO quando la
    voce stessa è organizzare, fissare o inviare quella cosa («Fissare la
    call»). Programmare un evento o un lavoro che deve ancora avvenire è un
    piano («organizzata per mercoledì» per la voce «Call di allineamento»);
    inviare una parte («la prima bozza») è un passo parziale;
  - il lavoro fatto in un altro modo conta solo se la descrizione MOSTRATA
    nella voce lo ammette esplicitamente (task e richieste non la mostrano);
  - esplicita la conferma CHE È FATTO (o funziona) di chi l'aveva chiesto;
    «ok, procedete» no.
  Le non prove restano tali: un piano, una promessa, un «grazie», un passo
  parziale, una mail che chiede di chiudere.
- **Nessun tetto al numero di chiusure automatiche, né per mail né per
  thread** (10 dic 2026, decisione del maintainer). Prima erano al più 2
  per mail (`CLOSURES_MAX_AUTO_PER_MAIL`) e 2 per thread della stessa
  casella in 24 ore (`CLOSURES_MAX_AUTO_PER_THREAD`), oltre una card. Tolti
  tutti e due: un thread lungo con tante proposte, o una proposta chiusa
  azione per azione da più mail, finiva il tetto e lasciava a una persona
  voci già fatte. Restano gli altri freni: solo `high`, `CLOSURES_AUTO`,
  solo la voce del thread della stessa casella o un'inviata di chi la può
  chiudere («Fra thread»), la rivalidazione,
  `reopened_before`, «Lascia aperta». Al più `CLOSURES_MAX_PER_MAIL` (5)
  voci per mail resta: è un limite di ciò che il modello può dire, non delle
  chiusure.
- **Una voce che non è del thread non si chiude da sola**, salvo con una
  mail INVIATA, successiva, dello stesso progetto, da chi può chiudere
  quella voce (0263, «Fra thread» qui sotto). Non entra nell'elenco delle
  voci CHIUDIBILI del prompt se non in quello chiuso delle voci di altri
  thread (`X1`…), gli id sono corti e mappati in codice, e un id sconosciuto
  si scarta (nel log solo il conteggio). ⚠️ I titoli delle task aperte dei
  progetti candidati il modello li vede comunque (servono a
  `comment_ticket`): la difesa non è che non li veda, ma che `resolutions`
  accetti solo gli id del thread o dell'elenco fra thread, e che
  `applyClosure` ricontrolli thread o condizioni fra thread.
- **Una proposta chiusa da sola ESEGUE le sue azioni** (3 dic 2026,
  decisione del maintainer). Il worker passa ad `applyClosure`
  l'esecutore condiviso (`mailProposalCloseExecutor` di
  `@stubwise/notifications`, iniettato perché `db` non può importarlo):
  tutte le azioni girano come «Già fatta», senza persona — task,
  richiesta e traguardo nascono già chiusi, `update_ticket` e
  `comment_ticket` come nella conferma, `record_decision` scrive nel
  registro (vedi sotto). La proposta diventa `actioned` coi `results`,
  `decided_by_user_id` null ed esito `{ type: "already_done", auto: true,
  byEmailMessageId }`; la vista la porta con `alreadyDone` e
  `closedByMessage` (additivo). Il richiedente di ciò che nasce è il
  titolare della casella della mail della proposta. Nessuna riga
  riassuntiva `decision.alreadyDone.*` (nessuno ha deciso) e nessuna
  `closure.applied`.
  - **Ripiego** sull'esito di prima (`ignored` + `resolved_by_message`),
    con una riga di log che porta solo id e il codice del motivo: una
    proposta senza progetto (`choose_project`), un progetto archiviato,
    nessuna azione, un incaricato che non vede il progetto, un'azione che
    fallisce. L'esecutore gira in un SAVEPOINT della transazione della
    chiusura: o tutto o niente.
  - **Ciò che nasce chiuso ha la SUA riga `closures`** (`applied`,
    automatica, fonte la stessa mail, `source_code = proposal:<id>`,
    `bornClosedSourceCode`): sta in «Chiuse da sole» e sulla vista della
    voce con `canReopen`. «Riapri» la rimette nello stato APERTO del
    progetto (la task in To do, la richiesta `new`); la proposta resta
    confermata col suo esito. L'evento `status_changed` della task nata
    chiusa porta il `closureId` di quella riga, così «Riapri» non lo legge
    come un tocco.
  - **Nella stessa mail le proposte vanno PRIMA delle task e delle
    richieste** (`applyResolutions`, revisione della #186): una proposta
    eseguita può cambiare una task che la stessa mail chiude (un
    `update_ticket` che la mette in lavorazione), e la chiusura della task
    deve vedere lo stato finale.
  - **Un errore TRANSITORIO del DB non è un ripiego** (deadlock `40P01`,
    serializzazione `40001`, statement timeout `57014`,
    `isTransientDbError`): si rilancia, la chiusura non avviene e la
    proposta resta aperta. Ripiegare la chiuderebbe `ignored` per sempre.
  - Una proposta chiusa così PRIMA del 3 dic 2026 si recupera a mano con
    `dist/closures/execute-resolved.js --proposal <id>` (idempotente,
    `--dry`; `executeResolvedProposal` dello scrittore). Lo script salta un
    `update_ticket` su una task con un `ticket_events` successivo alla
    proposta (una patch vecchia non sovrascrive una modifica a mano) e lo
    stampa fra le saltate; `--dry` elenca anche patch e commenti.
  - **Il backfill** passa dalla stessa strada (`applyResolutions`), quindi
    una proposta che chiude esegue le sue azioni e le righe nate portano
    `backfill_run_id`. Il rollback del giro nel deploy-log scarta le task
    nate (stato `closed` del progetto), lascia archiviate le richieste nate,
    toglie le loro righe e riporta la proposta a `ignored` +
    `resolved_by_message`; commenti, patch, righe del registro e traguardi
    restano. `--dry` dice quali azioni eseguirebbe.
- Il resto diventa una card: `low` su task o richiesta,
  `CLOSURES_AUTO=false`, voce occupata. **Una proposta aperta non diventa
  mai una card a sé**, perché è già una card davanti ai suoi destinatari; un
  rilascio o (0263) una mail incerta che la risolve lo dice sulla sua card,
  o sulla riga dell'azione: una riga `suggested` (fonte `release` o
  `email`, con `action_indices`) che la vista mostra come `seemsDoneBy`
  (vedi «I rilasci sulle proposte»). Dal 0263 anche un `low` su una
  proposta del thread fa questa riga (prima non faceva niente).

## Fra thread (0263)

Design `docs/plans/2026-12-09-chiusure-fra-thread-design.md`, parte A, con le
scelte del maintainer.

- **Chi chiude**: solo una mail INVIATA dal titolare della casella
  (etichetta `SENT`, mai il `From`). Una mail RICEVUTA di un altro thread
  resta `not_in_thread`. Il Message-ID falsificabile qui non conta: `SENT`
  lo mette Gmail, solo su ciò che parte da quella casella.
- **Le condizioni** (`revalidateTarget`, `crossThreadRejection`), per la
  chiusura e per la card: il titolare può chiudere la voce (destinatario di
  una proposta in `email_proposal_recipients`, `tickets.edit` per una task,
  `backlog.edit` per una richiesta, full admin compresi: `cannot_close`); la
  mail è successiva alla nascita (mail d'origine di una proposta, creazione
  di task e richiesta: `before_birth`); il progetto della voce sta in
  `scope_project_ids` della mail, l'attribuzione della classificazione
  (`other_project_scope`). Il resto della rivalidazione è invariato: una
  task occupata resta una card.
- **Le candidate** (`crossThreadClosureTargets`): solo per una mail inviata,
  solo fra i progetti CANDIDATI, mai un progetto archiviato, solo ciò che il
  titolare vede e può chiudere (è anche la regola di privacy del prompt),
  nato prima della mail, fuori dal thread. Tetti: 10 proposte (origine negli
  ultimi 30 giorni, dalla più recente), 10 task (prima le sue, poi le più
  aggiornate in 30 giorni), 5 richieste (prima quelle di cui è richiedente).
  Un elenco a sé fra i delimitatori, «Open items of other conversations»,
  id `X1`….
- **Nessun freno in più fra thread** (10 dic 2026, decisione del
  maintainer, insieme ai tetti per mail e per thread): un'inviata chiude da
  sola ogni voce `X` che il modello dice `high`, come nel thread. Prima
  c'erano due freni per gli errori del modello: due o più voci `X` diverse
  `high` nella stessa mail → solo suggerimenti, e al più una voce di un
  altro thread chiusa da sola per mail (`CLOSURES_MAX_CROSS_THREAD_PER_MAIL`).
  La difesa resta quella delle condizioni qui sopra (solo `SENT`, chi può
  chiudere, dopo la nascita, progetto in `scope_project_ids`), il giudizio
  `high` e la rivalidazione.
- **L'incerto è un suggerimento** (`low`): la card di
  Decide per task e richieste, «Sembra fatta · mail» per una proposta.
- **Le tre strade**: la classificazione di una inviata (anche la copia
  gemella, `readingOf`); la rilettura (le inviate dei destinatari delle
  proposte in altri thread, segnate «another conversation»); il backfill
  (`crossThreadMailsOf`, le stesse condizioni). La nota di rilascio non
  cambia. Un'inviata di prima della #188 non ha `scope_project_ids`
  (non è mai stata classificata), quindi fra thread non vale.

## Per azione (0263)

Design citato, parte B.

- **Un id per azione**: una proposta con due o più azioni si mostra con una
  riga per azione ANCORA aperta (`P1.2` = indice 1, `proposalActionLabels`
  e il contesto della mail); con una sola azione resta `P1`. Vale per la
  classificazione, la rilettura, il backfill e la nota di rilascio.
  L'id di base (`P1`) vale tutte le azioni aperte. Le risoluzioni si
  raggruppano per voce (`applyResolutions`): più azioni della stessa
  proposta sono una voce sola.
- **Una chiusura parziale** (`applyClosure` con `actionIndices`, se non copre
  tutte le azioni aperte): le azioni girano come «Già fatta» con lo stesso
  esecutore, la proposta RESTA `proposed` con `auto_done` (indice, mail,
  data, riga, risultato) e i `results` accumulati; ciò che nasce ha la sua
  riga `proposal:<id>` come sempre; la riga della proposta porta
  `action_indices` e NON si riapre (`not_applied`). Un indice già chiuso o
  inesistente è `action_closed`. L'ultima azione aperta porta la proposta in
  `actioned` come oggi. `confirmed_indices` resta la conferma di una persona.
- **Nessun ripiego su una chiusura parziale**: un'esecuzione che non riesce
  risponde `action_failed` e non scrive niente (`ignored` nasconderebbe le
  azioni ancora aperte). Il ripiego di prima vale solo quando la chiusura
  copre tutte le azioni aperte.
- **Annulla** di una singola azione è il «Riapri» della voce nata: la
  rimette nello stato aperto del progetto, `auto_done` non cambia e l'azione
  non torna sulla card. Le azioni che non fanno nascere una voce non si
  annullano. Una chiusura parziale cancella le righe `suggested` della
  proposta le cui `action_indices` sono ora tutte chiuse.
- **Il suggerimento per azione**: una sola riga `suggested` per proposta; le
  `action_indices` si UNISCONO, e una sulla proposta intera (null) vince.
- Una copia della stessa mail in un'altra casella (`copyFromTwin`) NON rifà
  le risoluzioni.
- Golden: `pnpm --filter @stubwise/worker golden:closures`, con lo scenario
  `hostile` a 5 giri, che asserisce sugli effetti nel DB. Va rilanciato
  quando cambiano il prompt della classificazione o della nota, o il CLI
  pinnato.

## La rilettura delle risposte: le proposte nate tardi

9 dic 2026, «Proposte superate» (`docs/plans/2026-12-09-proposte-superate-design.md`,
parte A); `apps/worker/src/google/reread.ts`.

- **Perché**: una proposta può nascere DOPO le risposte del suo thread (la
  mail aspetta mentre una più nuova passa avanti, o «Quale progetto?»
  risposta giorni dopo). La classificazione mostra solo i messaggi
  precedenti, e la risposta «fatto», classificata quando la proposta non
  c'era, non ha trovato niente da chiudere.
- **Quando**: dopo la PUBBLICAZIONE (`publishSharedProposals`, passaggio
  `classified` → `proposed`), fuori dalla sua transazione, una volta per
  mail. Così i destinatari esistono e vedono la proposta chiusa e «Riapri».
  Mai per una «Quale progetto?» (nessuna azione: si rilegge la proposta che
  nasce dalla scelta), una riunione, una proposta `no_recipients`, la copia
  dal gemello o la strada «solo risoluzioni».
- **Cosa vede il modello**: SOLO le proposte appena pubblicate di quella
  mail (`email_message_id` della casella che le ha classificate, quindi
  `sameMailboxThread`), mai task, richieste o proposte più vecchie del
  thread, che ha già valutato la loro mail. Le risposte sono i messaggi della
  STESSA casella e dello stesso thread, successivi alla mail, ammessi e con
  `classification_state = 'done'` (le `CLASSIFY_THREAD_MESSAGES` più recenti,
  come la classificazione, mostrate dalla più vecchia, col segno del titolare): una risposta ancora in attesa,
  anche per il cooldown, la leggerà la sua classificazione. Tutto fra i
  delimitatori, id corti `P1`… ed `E1`….
- **Il codice decide**: il modello dice `{ target, by, reason, confidence }`
  (`reason` si scarta); un
  `by` sconosciuto si scarta qui, un `target` sconosciuto in
  `applyResolutions`. Ogni gruppo con lo stesso `by` passa da
  `applyResolutions` con QUELLA risposta come mail fonte: valgono le regole
  della posta senza eccezioni (solo `high`, rivalidazione, esecuzione come «Già fatta», ripiego, `reopened_before`,
  `low` su una proposta diventa «Sembra fatta · mail», `CLOSURES_AUTO`
  spento non chiude). Dal 0263 la rilettura vede anche le inviate dei
  destinatari in altri thread («Fra thread») e le proposte per azione.
- **Un run a sé**, operazione `mail_reread` (0262), col modello della
  posta come ripiego (`GMAIL_MODEL`) e la riga di `agent_runs` scritta dal
  `TrackingAgentRunner` (owner la mail della proposta). Conta nel tetto
  giornaliero della casella (`countClassifyRunsSince`, `GMAIL_MAX_PER_DAY`),
  e a tetto raggiunto non gira. Allo spegnimento del worker le riletture
  ancora da fare si saltano.
- **Non fa fallire niente**: un run fallito o fuori schema lascia la
  proposta aperta come prima, con una riga di log che porta solo id.
- Golden: lo scenario `late-born` di `golden:closures` (×3), da rilanciare
  quando cambia il prompt della rilettura o il CLI pinnato.

## I rilasci: sempre una card

- Nello stesso run della nota: l'elenco delle voci aperte del progetto e il
  blocco `RESOLVES`. Il parser tiene solo i codici dell'elenco e non tocca
  mai la nota.
- Più i codici nominati negli oggetti dei commit (a parola intera).
- Mai `applyClosure`. Un errore delle card non ferma la nota.

## I rilasci sulle proposte

Design `docs/plans/2026-12-09-proposte-superate-design.md`, parte C (9 dic
2026).

- La nota vede anche le proposte condivise aperte del progetto
  (`mail_recipients`, `classified`/`proposed`), mai quelle «Quale progetto?»
  (`uncertain_project_ids` della mail non vuoto): le più vecchie, al più 20,
  con lo stesso limite delle task (progetto con codice, Docs notturni accesi,
  materiale non di rumore).
- Il codice è SINTETICO (`P1`…, mappato in memoria) e il riassunto sta in un
  elenco a sé, fra i delimitatori `<<<` `>>>`: nasce da una mail. Una
  proposta con due o più azioni (0263) entra con un codice per azione aperta
  (`P1.2`), e le azioni risolte della stessa proposta fanno UNA riga
  `suggested` con le loro `action_indices`. Gli oggetti
  dei commit non nominano le proposte (`codesInSubjects` le salta).
- Un codice risolto → `suggestClosure` con fonte `release` sulla proposta.
  `revalidateTarget` lo accetta solo senza `auto` (stesso progetto, proposta
  aperta); con `auto` è `source_mismatch`, e `applyClosure` lo rifiuta
  sempre: **un rilascio non chiude MAI una proposta**.
- La riga NON è una card a sé: le card «Sembra fatta» di Decide escludono
  `target_kind = 'email_proposal'`. La card della proposta mostra «Sembra
  fatta · rilascio <codice>» col link al rilascio: `seemsDoneBy`, DERIVATO a
  lettura (una query per pagina), solo su una proposta aperta, mai scritto
  nel jsonb della notifica. Nessun bottone nuovo.
- **Ogni uscita della proposta dallo stato aperto chiude la riga**, nella sua
  transazione, con `settleProposalSuggestion` dello scrittore:
  - Confirm e Already done → `applied`. È una riga con `auto = false` e
    `previous` null: innocua, perché non entra in «Chiuse da sole» (solo
    `auto`) e «Riapri» risponde `not_applied`;
  - le decisioni di una PERSONA che dicono «non così» (Ignore, «Sposta su un
    altro progetto», scelta del progetto, prima del DELETE) → `dismissed`: da
    lì la fonte `release` non ripropone più quella proposta
    (`closureDismissedFor`);
  - le uscite che NON decide una persona (conferma fallita, `no_recipients`,
    «nessuna azione pubblicabile» `classified` → `failed`, superata nel
    thread) → la riga si CANCELLA (`removed`). Un `dismissed` lì
    bloccherebbe per sempre i rilasci dopo un «Riproponi» (`failed` →
    `classified`); una riga rimasta `suggested` invece ricomparirebbe come
    `seemsDoneBy` vecchio.
  La conferma con membri passa dalla conferma. Allo spostamento
  l'indicazione NON passa alla proposta nuova. Una chiusura dalla posta, dalla
  rilettura o dal backfill (`applyClosure`) usa già la riga aperta della voce
  e la porta ad `applied`.
- La card si scrive in una transazione, e `suggestClosure` BLOCCA la proposta
  (`FOR UPDATE`) prima di rileggerla: una decisione che si incrocia aspetta, o
  fa aspettare la card, e chi arriva secondo rilegge lo stato vero. Senza,
  una proposta ignorata nel frattempo resterebbe con una riga `suggested`.
- Chi chiude una proposta da una strada NUOVA chiami
  `settleProposalSuggestion` con lo stato giusto (persona → `dismissed`,
  automatica → `removed`): una riga rimasta `suggested` non si vede (la
  vista la mostra solo su una proposta aperta), ma il rollback la conta, e un
  «Riproponi» la farebbe ricomparire.

## Il backfill: lo script sulle voci aperte

Dal 0263: fra le prove anche le inviate di altri thread che possono chiudere
la voce (`crossThreadMailsOf`, «(another conversation)» nel prompt), e una
proposta con due o più azioni entra per azione (`P1.2`). Il rollback del giro
nel deploy-log ripulisce anche `auto_done` e le righe con `action_indices`.

Design `docs/plans/2026-11-30-chiusure-backfill-design.md`; lo script è
`apps/worker/src/closures/backfill.ts` (`dist/closures/backfill.js`), a mano.

- **Le regole della posta, senza eccezioni.** Si chiude da sola solo una voce
  `high` con, fra le prove, un messaggio del thread della STESSA casella
  (`closureTargetsOfThread` lo ridice, `sameMailboxThread`) o un'inviata fra
  thread (0263), e passa dal percorso della posta (`applyResolutions`:
  rivalidazione di `applyClosure`, nessun tetto) con quel messaggio come fonte.
- **Una proposta con una mail valida passa SEMPRE dal percorso della posta**
  (10 dic 2026), con la confidenza vera del modello: `low`, o `high` da una
  mail di un'altra casella legata per Message-ID, è «Sembra fatta · mail»
  sulla sua card o sulla riga dell'azione (riga `suggested`, fonte email,
  `cross_thread` se l'inviata è di un altro thread). Prima il backfill la
  lasciava «niente» (`proposta_low`): la regola del 0263 viveva dentro
  `applyResolutions` e il backfill non ci arrivava. Senza nessuna mail fra le
  prove resta «niente» (`proposta_senza_mail`). `--dry` dice lo stesso
  («Sembra fatta · mail» sulla proposta) e, per una voce per azione, conta
  e rivalida solo la sua azione.
- **Limite noto: ogni decisione del backfill passa da `applyResolutions` da
  sola**, con una risoluzione sola. Quindi `CLOSURES_MAX_PER_MAIL` (5 voci
  per mail) nel backfill non vale: una mail citata come prova da più di 5
  voci le porta tutte. Accettato (10 dic 2026): il limite serve a ciò che il
  modello dice di UNA mail nella classificazione, mentre nel backfill ogni
  voce ha le sue prove verificate una per una. Senza tetti né freno fra
  thread, posta dal vivo, rilettura e backfill chiudono allo stesso modo: N
  voci `high` dalla stessa mail fanno N chiusure.
- **La nascita di una proposta è la sua mail d'origine** (9 dic 2026,
  «Proposte superate»): le prove valgono solo dopo la nascita, e per una
  proposta è il `received_at` di `email_proposals.email_message_id`, non il
  `created_at` della riga. Una proposta nata tardi (classificata dopo le
  risposte del thread) ha le sue prove PRIMA della riga. Per task e richieste
  resta il `created_at`.
- **Le inviate prima della #188 si AMMETTONO, non sono un'eccezione dello
  scrittore** (9 dic 2026). La posta inviata dal titolare entra ammessa dal
  deploy della #188 (`POSTA_INVIATA_AMMESSA_DAL`, 4 dic 2026 12:47 Europe/Rome);
  quella di prima non lo è mai stata. Un passo del giro (`sentBeforeIssue188`
  per la lettura, `admitSentMails` per la scrittura, nel giro vero DOPO i freni
  e subito prima del primo run) porta ad `admitted = true`,
  `classification_state = 'done'`, `status = 'ignored'` (fuori dalla coda,
  nessun run) e `outcome = { type: "admitted_by_backfill", backfillRunId }`
  (il segno del rollback del giro) SOLO le mail con etichetta `SENT` (`isSentByMailbox`, mai il
  `From`), non ammesse e senza esito, ricevute prima di quella data, nel thread della STESSA
  casella della mail d'origine di una proposta aperta in esame e dopo di lei.
  Da lì sono prove e fonti come le altre, e `source_not_admitted` resta
  intatto. Con `--dry` il passo dice quali ammetterebbe e non scrive, ma la
  simulazione le tratta già come ammesse, SOLO quell'insieme: sono prove e
  fonti, e la rivalidazione (`revalidateTarget`, invariato) le vede ammesse in
  una transazione che si annulla sempre. La riga di stampa dice che quella
  chiusura dipende dall'ammissione. Così la lista che il maintainer approva
  è completa.
- **Quale posta è una prova** (1 dic 2026): solo messaggi AMMESSI
  (`admitted = true`; il contesto del thread non è mai una prova, una card o
  una chiusura). Dal thread della casella di una proposta d'origine, ogni
  messaggio ammesso; da un'ALTRA casella (legata per Message-ID) solo un
  messaggio che è a sua volta il messaggio di una proposta condivisa
  (`mail_recipients`) dello stesso progetto, il resto — magari una casella
  personale — non entra nemmeno nel prompt. E lo scrittore rifiuta una fonte
  `email` non ammessa (`source_not_admitted`, né card né chiusura).
- **La fonte `backfill` propone e basta**: `revalidateTarget` con `auto` la
  rifiuta (`suggest_only`, un motivo da card). `source_ref` è null solo per
  lei (CHECK della 0254); la prova sta in `source_code` come CODICE
  (`commit:<sha corto>`, `other_thread`, `legacy_note`;
  `closureEvidenceCode`/`parseClosureEvidenceCode` di `@stubwise/shared`),
  mai come testo in una lingua: il server ne ricava `evidenceKind` ed
  `evidenceSha` (additivi, accanto al codice grezzo `evidence`), il desktop e
  il registro decisioni (`decision.closure.evidence.*`) la traducono.
- Tutto il resto è una card: una nota con un rilascio → `release`; la mail
  del thread ma `low` → `email`; una mail di un altro thread, una nota
  storica o un commit → `backfill`. Il backfill non scrive MAI una riga
  `suggested` su una proposta della posta: il suo «Sembra fatta» (una riga
  `suggested` con fonte `release` o, dalla 0263, `email`, mostrata dalla
  card della proposta come `seemsDoneBy`) nasce solo dai rilasci e dalla
  posta, mai come card a sé di Decide.
- **Una voce con già una riga in `closures` non va al modello** (1 dic
  2026): una card aperta (`suggested`), una chiusura (`applied`), un «Lascia
  aperta» (`dismissed`) o un «Riapri» (`reopened`) — lo script la stampa fra
  le saltate e non paga il modello per ridirlo. Fa eccezione (9 dic 2026) la
  riga `suggested` di un RILASCIO su una proposta («Sembra fatta ·
  rilascio»): non è la decisione di una persona, e la proposta entra nel giro.
- **«Lascia aperta» vale per la fonte E per la prova**
  (`closureDismissedFor`, lo scrittore): la stessa fonte non ripropone la
  voce (come nella #170), e nemmeno un'altra fonte con la STESSA prova — un
  commit e il rilascio che lo contiene (`merge_sha` o i `commits` della sua
  nota, per prefisso dello sha corto). Una card `backfill` `commit:<sha>`
  lasciata aperta ferma la card `release` del rilascio di quel commit, e
  viceversa. Una mail non ha questo legame: lì vale solo la stessa fonte.
- Il modello vede id corti per voci (`T1`, `R1`, `P1`) e prove (`E1`, `N1`,
  `C1`); un id sconosciuto si scarta, e così una prova che non vale per
  quella voce (di prima della sua nascita, una mail di un thread non suo) e
  una voce senza prove.
- **`--max-usd` frena due volte**: sulla stima, prima di ogni run, e sul
  costo VERO sommato lotto per lotto (l'uso del run; senza, la stima del
  lotto): oltre il tetto lo script si ferma prima del lotto successivo.
- **Il marcatore del giro** (0255): ogni riga che un giro scrive (una
  chiusura automatica, una card NUOVA) porta `backfill_run_id`, l'id che lo
  script stampa all'inizio; una card della posta a cui il giro si unisce no.
  La posta, i rilasci e le persone non lo scrivono mai. Il rollback del giro
  nel deploy-log lo usa per non toccare il lavoro della #170, e un test lo
  esegue dal deploy-log stesso.
- **Lavoro di sfondo** (`workClass: "background"`): la scelta dell'account
  salta gli abbonamenti oltre la soglia settimanale
  (`BACKGROUND_WEEKLY_THRESHOLD`), così il backfill non mangia la riserva
  del lavoro interattivo; con tutti oltre la soglia lo script si ferma.
- **Nessuna notifica** (`notify: false`). Un lotto non mescola mai due
  progetti. `--dry` non scrive niente (runner non avvolto e `record: false`).

## Per azione e fra thread: la vista e le decisioni (server e desktop)

10 dic 2026, `docs/plans/2026-12-09-chiusure-fra-thread-design.md` B3 e A §4
(Task 10–14). La parte del worker e dello scrittore sta nelle sezioni del
worker.

- **`autoDone` si DERIVA a lettura** da `email_proposals.auto_done`
  (`apps/server/src/services/mail-proposals.ts`, `buildView`): l'indice, ciò
  che è nato e quando, mai dal jsonb della notifica. Una card già in inbox lo
  vede senza riscrivere niente (test «card vecchia»).
- **Gli indici chiusi stanno in `blockedIndices`**, insieme a quelli senza
  permesso: i client li disabilitano già. Ma «Conferma» e «Già fatta» si
  calcolano sul RESTO: `canConfirm` guarda il permesso solo delle azioni
  aperte, ed è falso se non ne resta nessuna. L'MCP (`list_mail_proposals`)
  distingue i due motivi: un indice di `autoDone` è «fatta da sola: CODICE:
  non si conferma di nuovo», gli altri indici bloccati «bloccata: ti manca il
  permesso nel progetto».
- **`canReassign` è falso appena `auto_done` non è vuoto**, e «Sposta» lo
  rifiuta anche nel servizio (`invalid_selection`): spostare una proposta
  eseguita in parte separerebbe le voci nate dalla loro proposta.
- **Le decisioni agiscono sul RESTO** (`mail-proposals-decide.ts`): senza
  `indices` le azioni ancora aperte; un indice in `auto_done` è
  `invalid_selection`, ricontrollato sotto il lock (il worker può chiudere
  nel frattempo): chi ha scelto un'azione ora chiusa riceve l'errore, chi
  non ha scelto niente conferma il resto di adesso. Anche «Sposta» rilegge
  `auto_done` sotto il lock. `canHand` è falso se non resta niente da
  decidere, e gli incaricati fuori dal progetto si contano solo sulle
  azioni aperte. La conferma scrive `confirmed_indices` = chiusi da soli ∪
  scelti (null se sono tutte, la forma di prima), e i `results` si
  accumulano a quelli delle azioni chiuse. «Ignora» porta la proposta a
  `ignored`: le voci nate restano.
- **«Annulla» di un'azione è il «Riapri» della sua VOCE** (la riga
  `proposal:<id>` nella vista della task o della richiesta, e in «Chiuse da
  sole»): rimette la voce aperta nel progetto, `auto_done` non cambia e
  l'azione non torna sulla card. Le azioni che non fanno nascere una voce
  non si annullano. La riga della proposta con `action_indices` non ha
  «Riapri» (`reopenClosure` risponde `not_applied`), e quindi non sta in
  «Chiuse da sole»: lì ci sono le voci nate. Vale anche quando poi la
  proposta finisce `ignored` col ripiego: la riga che la chiude porta ancora
  `action_indices`, e la vista della proposta la mostra con `canReopen`
  falso.
- **`seemsDoneBy` viene anche da una MAIL** (`kind: "mail"`): la riga
  `suggested` con fonte `email`, anche di un altro thread. Se ne mostra
  l'OGGETTO, mai il corpo. Se la riga è fra thread (`cross_thread`), oggetto
  e id li vede solo chi è fra gli indirizzi di quella mail (vedi «Il testo di
  una mail di un altro thread» qui sotto), e agli altri arriva «Sembra fatta
  · mail» senza id né oggetto; nello stesso thread un DESTINATARIO della
  proposta, mentre chi la vede da non destinatario (passata, un full admin)
  ha la regola fra thread, come le fonti (review della #203).
  `actionIndices` dice su quali azioni (vuoto = la proposta intera). Una riga sola per proposta: l'indice unico parziale
  `closures_suggested_target_idx` (0252) ammette una sola riga `suggested`
  per voce. `seemsDoneByOf` guarda solo le aperte e, per difesa, a parità di
  voce tiene la più recente. Il costo: una query per pagina per le
  righe, più due (`resolveRecipientUserIds`) per ogni riga fra thread con
  fonte mail, per sapere se chi guarda è sulla mail. Sono poche per pagina (le proposte
  aperte con un «Sembra fatta · mail»); raggrupparle non è banale, perché la
  funzione dice gli utenti e non da quale indirizzo vengono. Il desktop lo
  mostra sull'intestazione per la proposta intera, sulla riga dell'azione
  altrimenti; da card raccolta, se la riga di quell'azione è nascosta, lo
  dice l'intestazione («Sembra fatta · mail, su N azioni»). ⚠️ Per la mail
  niente link alla conversazione: il contratto
  porta solo `emailMessageId`, e la Posta apre una conversazione dalla sua
  chiave (casella + thread).
- **Il testo di una mail di un altro thread lo vede solo chi era sulla
  mail** (scelta del maintainer del 9 dic 2026, review della PR #201). Una
  riga di `closures` con `cross_thread` vero (la scrive lo scrittore quando
  la fonte è di un altro thread) mostra mittente (`fromName`, `fromAddress`),
  estratto e oggetto solo a chi è fra mittente, to, cc e casella della mail
  (`resolveRecipientUserIds`): in Decide e in «Chiuse da sole» (`loadViews`
  di `closures.ts`, anche nella risposta di una scrittura) e in `seemsDoneBy`
  (`seemsDoneByOf`). Gli altri, cioè i destinatari della proposta, l'assegnatario
  o il richiedente che non erano sulla mail, leggono «chiusa da una mail»
  senza testo (il desktop scrive «qualcuno» al posto del mittente). Nello
  STESSO thread resta la Scelta 7: l'estratto lo vede anche chi non era sulla
  mail, come per una proposta passata. Test negativi fra thread e il caso
  dell'assegnataria nello stesso thread in `closures.test.ts` e
  `me-mail-proposals-auto-done.test.ts`.
- **Le card fra thread di task e richieste in Decide** (fonte una mail
  INVIATA di un altro thread) passano già dai due gemelli: `liveSuggestionSql`
  guarda solo che la mail esista, e il pubblico la vede dagli indirizzi della
  mail fonte (la casella del titolare) e dall'assegnatario o dal richiedente
  col permesso. Test: la card compare al titolare e all'assegnatario.
- **Desktop**: le azioni chiuse non sono righe da scegliere; stanno in una
  riga compatta «Fatte da sole · MEE-41 · MEE-R12» coi link alle voci. La
  mappatura del livello reale è difensiva (la build web non parsa): la forma
  di prima di `seemsDoneBy` è un rilascio, `autoDone` mancante o storto è [].
  Il livello finto decide sul resto come il server; il seme ha la proposta
  `mp-vrd-plans-partial`.

## Chi vede, chi decide

- **Il pubblico ha due gemelli che devono restare d'accordo**:
  `closureAudience` del worker (`apps/worker/src/google/closures.ts`, per la
  notifica) e la WHERE di `GET /api/closures`
  (`apps/server/src/services/closures.ts`, per le card e il blocco).
- La regola: chi ha il permesso della voce (`tickets.edit` o
  `backlog.edit`, full admin compresi) ED è l'assegnatario, un richiedente,
  o fra mittente, to, cc e casella della mail. Se nessuno di loro ha il
  permesso, i Project Lead. Chi cambia l'uno cambia l'altro.
- **Una proposta della posta la vedono i suoi destinatari**
  (`email_proposal_recipients`): nella WHERE del server, in «Chiuse da
  sole». Le righe `suggested` su una proposta («Sembra fatta» da un
  rilascio o, dalla 0263, da una mail) non sono card di Decide: le mostra la
  card della proposta (`seemsDoneBy`), e la WHERE di Decide le esclude. Qui il
  gemello del worker non c'è, ed è voluto: il worker non manda
  `closure.applied` per una proposta, perché la sua card chiusa davanti ai
  destinatari basta.
- **Un progetto archiviato non ha pubblico**, in nessuno dei due rami (né
  le persone della card né il ripiego sui Project Lead), in entrambi i
  gemelli e nel prototipo.
- **Una card di una voce non più aperta sparisce da Decide da sola**: la
  WHERE di `GET /api/closures?state=suggested` (`liveSuggestionSql`) tiene
  solo le card la cui voce esiste ed è aperta e la cui fonte (mail o
  rilascio) c'è ancora. Nessuno scrittore deve ricordarsi di marcarla; la
  riga resta `suggested`. Il prototipo fa lo stesso (`stillOpen`).
- Confermare, lasciare aperta o riaprire chiede il permesso della voce,
  calcolato dal server (`canDecide`, `canReopen`).

## Il registro decisioni e la notifica

- **Il registro solo alla conferma di una persona**, origine `closure`,
  testo da template `decision.closure.*`, mai dal modello. Una chiusura
  automatica e un «Riapri» non vanno nel registro (`decisions-never-ai.test.ts`).
  ⚠️ **Eccezione, 3 dic 2026, decisione del maintainer**: una proposta
  della posta chiusa da sola esegue le sue azioni, e il suo
  `record_decision` scrive la riga che la proposta proponeva — senza
  persona (`decided_by_user_id` null) e con `auto: true` e
  `byEmailMessageId` nel `source_ref`. È il GIUDIZIO del modello («questa
  mail dice fatta») a far nascere la riga; il TESTO resta il template
  `decision.email.*`, mai titolo o testo del modello. La riga riassuntiva
  `decision.alreadyDone.*` invece non si scrive (nessuno ha deciso). Lo
  fissa `decisions-never-ai.test.ts` («la chiusura automatica di una
  proposta»).
- **`closure.applied` non porta decisioni**: dice cosa è stato chiuso e
  apre la voce. «Riapri» sta sulla voce (vedi sotto) e nel blocco «Chiuse da
  sole» della Home.
- Va solo ai destinatari che sceglie il produttore (`audienceOnly`). Una
  proposta chiusa da sola non la manda, e nemmeno ciò che la sua
  esecuzione fa nascere chiuso.
- **«Chiuse da sole» non porta la riga di una proposta che ha ESEGUITO le
  sue azioni** (è confermata, e «Riapri» sta sulle voci nate chiuse); una
  proposta del ripiego (`ignored`) resta, coi suoi destinatari.
- È un `notification_kind` nuovo: prima di scendere d'immagine sul server,
  la pulizia del deploy-log.

## «Riapri»

- **Sta sulla VOCE stessa**: le viste della task, della richiesta e della
  proposta della posta portano `closure` (`itemClosureSchema`: id, fonte,
  `auto`, data, `canReopen`) dell'ultima chiusura `applied`, finché la voce
  è ancora chiusa (`latestAppliedClosures` del server). Così si riapre
  anche una chiusura confermata da una persona o più vecchia dei 7 giorni
  di «Chiuse da sole». `canReopen` lo calcola il server con la regola di
  `authorize` (`tickets.edit`, `backlog.edit`; per una proposta esserne
  destinatario); il desktop lo legge (`ItemClosureNote`, nel pannello della
  task, nel dettaglio della richiesta e nella scheda della proposta).
- Rimette `previous` solo se nessuno ha toccato la voce dopo la chiusura,
  altrimenti `changed_after`, e si riapre a mano.
- Per una task: lo stato è ancora `closedStatusId`, e nessun
  `ticket_events` successivo che non sia quello della chiusura. La
  riapertura scrive un `status_changed` con `reopenedClosureId`, che la
  storia non scambia per una chiusura.
- Una proposta si riapre con un annullamento FEDELE: tornano stato ed
  esito, e si riaprono le sue card. Una proposta che ha eseguito le sue
  azioni non si riapre (la sua vista non porta `closure`): si riaprono le
  task e le richieste nate chiuse, dalla loro riga.
