# Proposte superate: chi le chiude quando nascono tardi

9 dic 2026. Segnalazione del maintainer: in Home, in Decide, 12 proposte della
posta risultano aperte anche se le mail inviate o i rilasci le avevano già
risolte. Regole di partenza: `docs/invariants/closures.md`,
`docs/invariants/mail-calendar.md`.

## Cosa è successo (dati di produzione, 9 dic 2026)

Delle 12 proposte aperte (`email_proposals.status = 'proposed'`):

1. **Risposte mandate prima della #188.** Valsecchi (`c5532ddc`) e le due
   Meeting Hub (`e1778c8a`, `6d371972`): le risposte del titolare sono del
   3 dic, prima che la #188 (deploy del 4 dic 2026, ore 12:47) ammettesse la
   posta inviata. Sono ancora `admitted = false` e `classification_state`
   null: nessuno le ha mai lette.
2. **Proposte nate tardi.** La mail di origine si classifica DOPO le
   risposte successive dello stesso thread. Succede in due modi:
   - la mail aspetta mentre una più nuova del thread passa avanti. Di un
     thread si classifica l'ultima in attesa, e le precedenti restano in
     coda se l'ultima non propone niente (`classifyV2Tick`);
   - «Quale progetto?» risposta giorni dopo: la mail si riclassifica.

   `classifyOne` mostra al modello solo i messaggi PRECEDENTI del thread
   (`lt(receivedAt)`), quindi la proposta nasce già superata. La risposta
   «fatto» era stata classificata quando la proposta non esisteva ancora, e
   non ha trovato niente da chiudere. Nessuna mail successiva arriverà.
   Casi:
   - follow-up Brevia (`26085c7b`): mail delle 13:22 classificata alle 17:31;
     la risposta del titolare delle 13:37 era stata letta alle 16:20;
   - Accessi novex (`628bdb35`), riclassificata il 7 dic dopo la scelta del
     progetto: la risposta del 4 dic sera era già stata letta;
   - `6d371972`, anche nel caso 1.

   Lo script di backfill delle chiusure non le recupera, per due motivi:
   - come prove prende solo messaggi con `received_at` successivo alla
     NASCITA della voce (`created_at` della proposta);
   - prende solo messaggi ammessi.
3. **I rilasci non toccano le proposte.** La nota di rilascio propone card
   solo su task e richieste (`loadOpenItems` di `nightly/release.ts`), e
   `revalidateTarget` rifiuta una proposta con fonte `release`
   (`source_mismatch`).

Restano fuori, e restano aperte anche dopo questo lavoro:
- una risposta in un ALTRO thread (`2b6f9c4a`, un inoltro);
- una mail in arrivo non ammessa (`92628e62`);
- le proposte senza seguito nel thread.

Per queste vale «Already done» o «Ignore» a mano, oppure la parte C se un
rilascio le risolve.

## Le scelte del maintainer (9 dic 2026)

- **A — Rileggere le risposte.** Quando una mail si classifica e nel thread
  ci sono già risposte successive, Stubwise le rilegge subito per decidere se
  la proposta appena nata è già fatta. Se sì, la chiude da sola come «Già
  fatta» (la strada di oggi delle chiusure dalla posta: esegue le azioni, con
  «Riapri»). Un'analisi in più, solo in questi casi.
- **B — Recupero automatico delle 12.** Si corregge il backfill e lo si lancia
  prima in prova (`--dry`): il maintainer vede cosa chiuderebbe, poi il giro
  vero.
- **C — Anche i rilasci sulle proposte.** La nota di rilascio considera anche
  le proposte aperte del progetto. Se una sembra fatta, la card della
  proposta lo dice. ⚠️ Cambia l'invariante «una proposta aperta non diventa
  mai una card» (vedi C.3).

## A. La rilettura delle risposte (worker)

**Quando**: in `classifyOne`, dopo una classificazione vera che ha fatto
nascere almeno una proposta. Sono esclusi:
- la strada «solo risoluzioni» (`readingOf`);
- la copia dal gemello (`copyFromTwin`): la rilettura la fa la mail che
  guida, nella sua casella.

Condizione: la STESSA casella e lo stesso `thread_id` hanno messaggi con
`received_at` successivo alla mail, ammessi e già classificati
(`classification_state = 'done'`).
- Quelli ancora in attesa li leggerà la loro classificazione, che vede le
  voci aperte del thread come oggi.
- Una risposta ancora in coda per il cooldown del thread NON aspetta: se è
  in attesa, non è «già letta».

**Cosa**: un run del modello, con:
- operazione e `UsageTag` a sé, per esempio `mail_reread`, con un modello in
  `ai_model_settings` come le altre;
- le voci APERTE del thread fra i progetti candidati, con la stessa
  `closureTargetsOfThread` e `shortIdsFor` della classificazione;
- le risposte successive, al più `CLASSIFY_THREAD_MESSAGES`, le più vecchie
  prima, ognuna con un id corto (`E1`…), il mittente e il segno «(the
  mailbox owner)» come il contesto di oggi. Testo NON FIDATO fra i
  delimitatori di sempre.

Il modello risponde solo
`resolutions: [{ target: "P1", by: "E2", confidence }]`.

**Il codice decide**:
- un `target` o un `by` sconosciuto si scarta;
- la fonte della chiusura è la mail `by`;
- si passa da `applyResolutions` con quella mail come `emailMessageId`, quindi
  valgono senza eccezioni le regole di oggi:
  - solo `high` chiude da sola;
  - tetti per mail e per thread;
  - `sameMailboxThread`;
  - una proposta chiusa da sola esegue le azioni (`mailProposalCloseExecutor`);
  - ripiego, errori transitori, `reopened_before`;
  - `low` su una proposta non fa niente.
- **Va raggruppato per `by`**: `applyResolutions` lavora per UNA mail.

**Non fa**:
- non cambia il prompt né l'esito della classificazione;
- non riapre nulla;
- non tocca le proposte di altri thread.

Un fallimento del run (provider, parse) non fa fallire la classificazione:
la proposta resta aperta come oggi, con una riga di log che porta solo id.

**Golden**: lo scenario `closures` del worker ha già un harness. Si aggiunge
uno scenario «nata tardi» (una mail vecchia classificata dopo una risposta
«fatto» del titolare) che asserisce sul DB. Si rilancia come dice
l'invariante.

## B. Il backfill sulle proposte nate tardi (worker, script)

In `apps/worker/src/closures/backfill.ts`, solo per le voci
`email_proposal`:
- **la nascita** è il `received_at` della mail di origine
  (`email_proposals.email_message_id`), non il `created_at` della proposta.
  Per task e richieste resta il `created_at`;
- **prove in più**: le mail inviate dal titolare della casella (etichetta
  `SENT`, `isSentByMailbox`, mai il `From`) nello stesso thread della stessa
  casella, ricevute prima del deploy della #188, anche se
  `admitted = false`. È la sola eccezione all'«ammessi soltanto», ed è
  chiusa nel tempo: una costante con la data, il 4 dic 2026 ore 12:47
  (Europe/Rome), con un commento che dice perché.

Il resto non cambia: la strada della posta (`applyResolutions`), i tetti, il
`--dry`, le righe con `backfill_run_id`, il rollback del giro nel deploy-log.

**Uso**:
1. `--dry` in produzione e lista per il maintainer;
2. dopo il suo sì, il giro vero (`--project` se serve).

## C. I rilasci sulle proposte (worker + server + app)

### C.1 Worker: la nota di rilascio

- `loadOpenItems` aggiunge le proposte condivise da decidere del progetto
  (`mail_recipients`, `classified`/`proposed`, `project_id` = il progetto).
  Ognuna ha un codice SINTETICO per il prompt (`P1`…, mappato in codice,
  come le altre voci senza codice) e come titolo il riassunto della
  classificazione (come `closureTargetsOfThread`). Il testo viene da una
  mail: nel prompt va fra i delimitatori.
- `codesInSubjects` non vale per le proposte: un oggetto di commit non le
  nomina.
- Per i codici risolti: `suggestClosure` con target `email_proposal` e fonte
  `release`. Mai `applyClosure`, come oggi per i rilasci.

### C.2 Lo scrittore

In `revalidateTarget`, la fonte `release` su un `email_proposal`:
- con `auto` resta rifiutata (`source_mismatch`): un rilascio non chiude
  MAI da solo;
- senza `auto`, cioè una card, passa con lo stesso controllo di progetto
  (`other_project`) e lo stato «proposta ancora aperta».

`backfill` su `email_proposal` resta com'è.

### C.3 La card: nessuna card nuova, un'indicazione sulla proposta

Una riga `closures` `suggested` su una proposta NON diventa una card «Sembra
fatta» a sé in Decide: la proposta è già una card davanti ai suoi
destinatari. La card della proposta mostra «Sembra fatta · rilascio
<codice>», con il link al rilascio.

- **Si deriva a lettura** (invariante in CLAUDE.md sui campi delle card): la
  vista della proposta prende un campo additivo `seemsDoneBy` (codice e id
  del rilascio, o null) dalla riga `closures` `suggested` di quella proposta.
  Non si scrive mai nel jsonb della notifica.
- Gli elenchi delle card «Sembra fatta» (`services/closures.ts` e dove si
  leggono) escludono `target_kind = 'email_proposal'`.
- **Decidere la proposta chiude la riga `suggested`**, nella stessa
  transazione della decisione:
  - Confirm o Already done → `applied`;
  - Ignore → `dismissed`.
  Nessun bottone nuovo: decidono i tre di oggi.
- Il permesso è quello della proposta: chi la vede vede l'indicazione.
- Nuova regola in `docs/invariants/closures.md`: «Una proposta aperta non
  diventa mai una card a sé; un rilascio che la risolve lo dice sulla sua
  card».

### C.4 App

Nel renderer desktop, sulla card della proposta (Home/Decide e dove la card
compare), una riga sotto l'intestazione: «Seems done · release <code>» /
«Sembra fatta · rilascio <codice>», con il link al rilascio. Nel seme del
prototipo c'è un caso. L'app mobile no.

### C.5 Contratto

- `seemsDoneBy` è additivo, nullable;
- se la rotta è pubblica, si rigenera la copia congelata
  (`pnpm api:snapshot`);
- l'MCP, se elenca le proposte, lo porta così com'è.

## Non obiettivi

- Non si cambia la regola del thread: una risposta in un altro thread non
  chiude.
- Nessuna rilettura retroattiva oltre il backfill: A vale per le
  classificazioni da qui in avanti.
- Nessun cambio all'ammissione della posta.

## Deploy

Nessuna migrazione prevista: `closures` ha già `target_kind`
`email_proposal`. Da confermare nel piano: se l'indice unico parziale delle
`suggested` o un CHECK limitano il tipo, la migrazione si aggiunge.

Ordine:
1. `server`, che legge e chiude le righe;
2. `worker` (A, C.1), senza lavoro vivo;
3. `caddy`.

Poi B, a mano, con `--dry` prima. Voce nuova nel deploy-log, con il rollback:
- prima della discesa del server, le righe `suggested` su proposte vanno
  `dismissed`, altrimenti il server di prima le mostrerebbe come card a sé;
- per B, il rollback del giro di oggi.

## Scelte dopo la revisione del design (9 dic 2026, scelte dell'orchestratore)

La revisione ha confrontato il design col codice. Queste scelte VINCONO sulle
sezioni sopra dove le contraddicono. Il maintainer le vede nel riassunto
dell'approvazione.

1. **B: le mail inviate prima della #188 si AMMETTONO, non si fa
   un'eccezione nello scrittore.** `revalidateTarget` rifiuta una fonte
   email non ammessa (`source_not_admitted`, `packages/db/src/closures.ts`),
   e l'invariante «il contesto non è mai una fonte» resta intatta.
   - Il backfill ha un passo preliminare, ristretto alle sole mail con
     etichetta `SENT` (`isSentByMailbox`), `received_at` prima della costante
     della #188, nei thread della stessa casella di una proposta aperta.
   - Porta queste mail ad `admitted = true` e `classification_state =
     'done'`, con `status` che non le rimette in coda: non entrano nella
     classificazione e non si pagano.
   - Con `--dry` il passo stampa quali mail ammetterebbe e non scrive.
   - Dopo il passo, quelle mail sono prove e fonti come le altre.
2. **A: la rilettura gira DOPO la pubblicazione**, al passaggio `classified`
   → `proposed` (`publishSharedProposals`), quando i destinatari esistono.
   Così «Riapri» e la proposta chiusa sono visibili a chi deve. La card può
   comparire per un attimo e poi chiudersi: accettato. Una proposta
   `no_recipients` non si rilegge.
3. **A: il modello vede e può chiudere SOLO le proposte inserite davvero da
   questa classificazione**, nella casella che le ha classificate
   (`sameMailboxThread` vero). L'elenco non viene da
   `closureTargetsOfThread` per intero: si filtra sugli id inseriti (gli
   insert con `onConflictDoNothing` che non inseriscono non contano).
   Task, richieste e proposte più vecchie restano fuori: le ha già valutate
   la loro mail.
4. **B ignora le righe `suggested` con fonte `release` su una proposta**
   nel salto `alreadyDecided`: una card di rilascio non è una decisione di
   una persona. Le altre righe continuano a far saltare la voce.
5. **C.1: stesso limite delle task.** Le proposte entrano nella nota solo dove
   ci entrano già le voci: progetto con codice, Docs notturni accesi,
   materiale non di rumore. Oggi lo sono 16 progetti su 18 (non lo sono
   ricrescita.example.net e Valsecchi). Le proposte «Quale progetto?» (con
   `uncertain_project_ids` non vuoto) sono escluse.
6. **C.3: ogni uscita della proposta dallo stato aperto chiude la sua riga
   `suggested`.** Si chiude con una funzione sola dello scrittore,
   chiamata da ogni strada:
   - Confirm e Already done → `applied`;
   - tutte le altre → `dismissed`: Ignore, conferma fallita, «Sposta su un
     altro progetto», scelta del progetto (prima del DELETE), conferma con
     membri, decisione legacy, superata nel thread, `no_recipients`.

   Allo spostamento l'indicazione NON passa alla proposta nuova. La UI
   mostra `seemsDoneBy` solo su una proposta aperta, quindi un'orfana è
   comunque innocua. Il rollback le conta con `target_kind` e `state`.
7. **Operazione nuova `mail_reread` con migrazione**:
   - CHECK `agent_runs_operation_chk` e `ai_model_settings_operation_chk`;
   - `packages/shared/src/ai-operations.ts`;
   - default in `apps/worker/src/config.ts`.

   Il deploy resta server prima di worker. Per C non serve migrazione: indice
   e CHECK di `closures` accettano già `email_proposal` con `release` e
   `suggested`.
