# Task: il blocco vero e la data di inizio (15 dic 2026)

Sviluppo prodotti, fetta 2, piano `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md` (decisioni
D1–D12 approvate da 46, con le correzioni C1–C5).

## La regola

- Una task ha un **bloccante aperto** se una riga `ticket_links` di tipo
  `blocks` la punta (`source` blocca `target`) e la famiglia dello stato del
  `source` non è `closed`. **Ogni chiusura sblocca**, anche «scartata»
  (decisione del maintainer); eliminare il bloccante sblocca (il legame va via
  in cascata).
- **Il blocco si eredita**: una task è bloccata se lei o un suo ANTENATO
  (catena dei `parent`) ha un bloccante aperto. Una sola funzione,
  `stubwise_open_blocker_of(ticket)` (0270), dà il primo bloccante (prima i
  diretti, poi l'antenato più vicino) e l'antenato da cui eredita.
- Una task bloccata non **ENTRA** in una famiglia `active` o `closed` da
  un'altra famiglia. Verso `todo` e fra due stati della stessa famiglia resta
  libera; all'INSERT non c'è controllo (una task nuova non ha legami).
- **Il legame lo toglie chi modifica la task**, come prima (decisione del
  maintainer): il blocco si aggira togliendo il legame, e resta la traccia
  nella storia (`relation_removed`). L'anti-obiettivo «un blocco aggirabile da
  una porta» vale per i cambi di STATO.

## Dove sta

- **L'autorità è il DB**: il trigger `tickets_open_blocker` (0270), **AFTER
  UPDATE FOR EACH ROW senza lista di colonne** (correzione C1 di 46). Guarda lo
  `status_id` FINALE, dopo ogni trigger BEFORE: anche uno statement che non
  nomina la colonna (il cambio di progetto, dove `tickets_state` rimappa per
  ruolo). Alza `SW409` (`blocked_by_open`, DETAIL = il bloccante).
- **La verifica preventiva** nei servizi, con la stessa funzione
  (`blockerOfTransition`, `openBlockerOf` di `@stubwise/db`), dà un 409
  `blocked_by_open` pulito: `applyTaskPatch` (PATCH task singola e di massa,
  catalogo di Claude e il suo «Annulla»), `patchTicket` (`PATCH
  /api/tickets/:id`, MCP `set_ticket_status`, azione `update_ticket` della
  posta), `startRun`. Un `SW409` che sfugge (una corsa) diventa comunque 409
  (`asBlocked`).
- **Il 409 nomina il bloccante solo a chi lo vede** (`visibleBlockerCode`); la
  vista porta `blockedBy` con `taskId` null se il bloccante è invisibile.

## Le porte che fanno passare un FATTO (elenco chiuso)

Il trigger si spegne per UNA transazione con `allowBlockedTransitions(tx)`
(la GUC `stubwise.block_check = 'off'`), e solo da qui; lo tiene
`apps/server/src/block-check-writers.test.ts`, sul sorgente:

- il webhook delle PR (`routes/webhooks.ts`): il merge o la chiusura su GitHub
  è già avvenuta, e rifiutarla farebbe mentire lo stato;
- il worker DOPO l'avvio di un lavoro (`pipeline/fix.ts`: piano pronto →
  in_progress, PR aperta → in_review): il claim ha già guardato il blocco;
- la rimappatura di uno stato cancellato verso uno stato della STESSA famiglia
  (`routes/project-statuses.ts`; review della #220, B4): il flusso, non il
  progresso di una task. Verso un'altra famiglia decide il trigger, e la rotta
  risponde 409 `blocked_by_open`. Il cambio di FAMIGLIA di uno stato non tocca
  `status_id` e il trigger non lo vede: esente;
- «Riapri» una chiusura (`reopenClosure`, `packages/db/src/closures.ts`, C5):
  ANNULLA una chiusura e rimette lo stato che la task aveva già.

## Le porte SOGGETTE, che non falliscono

- **Chiusure** (`applyClosure`): `revalidateTarget` dà la ragione `blocked`;
  la chiusura automatica diventa una card (è fra le `CLOSURE_BUSY_REASONS`),
  la conferma un 409 `changed` con quella ragione.
- **Triage** (duplicato → closed) e **intake** (chiusura dell'origine): con un
  bloccante aperto la task resta aperta, con una riga nel log.
- **Azione `update_ticket` della posta**: fallisce (`blocked_by_open`) come le
  altre azioni rifiutate.
- **Lavoro di Claude**: `startRun` rifiuta (409, anche dall'inbox); il worker
  al CLAIM mette il job `held` con `held_reason = 'blocked'` e lo riaccoda da
  solo quando la task non è più bloccata (`resumeUnblockedJobs`, a ogni tick);
  se nel frattempo la task si è chiusa, il job va `skipped` (B6); il job di una
  correzione si chiude INSIEME alla correzione (`completeCorrection`, stessa
  transazione), poi si promuovono le richieste in attesa del ticket.
- **Triage e intake** guardano il blocco PRIMA: con un bloccante aperto non
  scrivono né il commento («duplicato di», «spostato nel backlog») né il
  legame d'origine, e lo dice il log del job (B5).
- **Automazioni** (C2): oggi nessun effetto cambia lo stato. Un effetto che lo
  farà tratta `SW409` (`isBlockedByOpen`) come un fallimento del passo con la
  ragione `blocked_by_open`, senza ritentativi (test sul sorgente).
- **«Già fatta»** crea task NATE chiuse (INSERT): se un giorno chiuderà una
  voce esistente, sarà soggetta alla regola come `applyClosure`.

## La massa (review della #220, B2, decisione di 46)

`PATCH /api/tasks/bulk` applica le righe in ordine TOPOLOGICO (bloccanti e
padri prima), poi per id. Un arco X→Y fra due task dell'insieme c'è quando X
è il padre di Y, oppure quando X blocca Y o un suo ANTENATO, risalendo i padri
anche fuori dalla selezione (verifica della #220): il blocco si eredita, quindi
chi blocca il padre si chiude prima della figlia anche se il padre non è
nell'insieme. Ogni riga si valuta sullo stato già aggiornato delle precedenti: «Done» su un
bloccante e la sua bloccata passa sempre; «In progress» su tutte e due resta
409 (il bloccante non si chiude). Tutto o niente. Il finto fa lo stesso.

## I legami

- **Un solo padre** per task: l'indice unico `ticket_links_one_parent` (0270);
  la rotta risponde 409 `second_parent`.
- **Niente cicli**: nella catena dei padri, e nel grafo «aspetta» (X aspetta Y
  se Y blocca X o un suo antenato; una figlia che blocca il proprio padre è un
  ciclo). La rotta dei legami guarda SOLO il legame nuovo (`linkWouldCycle`,
  review della #220, B1: una visita lineare, prima dell'inserimento, sotto
  l'advisory lock del progetto): un ciclo preesistente altrove non blocca un
  legame estraneo. Un ciclo è 400 `link_cycle`; un secondo padre, anche per
  il vincolo, 409 `second_parent`.

## Concorrenza (D7)

Nessun lock in più sul cambio di stato. Il trigger guarda il bloccante nella
fotografia della transazione: una corsa (il bloccante riaperto mentre la task
passa ad active) equivale all'ordine «prima la task, poi il bloccante». La
regola riguarda le TRANSIZIONI, non lo stato permanente: una task già active
non torna indietro se un bloccante si riapre o un legame nasce dopo.

## La data di inizio

`tickets.start_date` (una DATA, come la scadenza), mai dopo la scadenza
(CHECK `tickets_start_before_due_chk`; il server risponde prima 400
`start_after_due`, anche quando cambia solo la scadenza). Nella vista, nei
campi pubblici del webhook (`startDate`), nella Timeline del desktop (la barra
dall'inizio alla scadenza). Come la scadenza, non ha voci nella storia del
server. Le date relative nelle automazioni arrivano con la fetta E.

## Rollback

Il server di prima non conosce il 409, e il trigger farebbe uscire un 500: si
scende solo dopo `DROP TRIGGER tickets_open_blocker ON tickets;`. I job `held`
`blocked` si chiudono prima (query nella voce del deploy-log).
