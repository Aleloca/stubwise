# Sviluppo prodotti, fetta 2 · Data di inizio e blocco vero — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`.

**Obiettivo.**

- **Data di inizio (D):** la colonna `tickets.start_date`, nel dettaglio della
  task, nella Timeline (barra dall'inizio alla scadenza), nelle API e nei
  webhook.
- **Blocco vero (C):** una task con un bloccante NON chiuso, diretto o
  ereditato dal padre, non entra in uno stato `active` né `closed`, da
  qualunque porta. Una sola regola nel DB, più una verifica preventiva nei
  servizi per dare un 409 pulito.

**Fuori dalla 2:**

- le date relative e i «bloccata da» creati dalle automazioni (`createTask`
  ricco, fetta E);
- la data di inizio nei filtri;
- la mobile.

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §C, §D,
«Domande chiuse» (il blocco si eredita; ogni chiusura sblocca, anche
«scartata»; il legame lo toglie chi modifica la task) e «Correzioni dalla
revisione» («Blocco vero, porte»; «API»). Nel registro dei rimandi non ci sono
voci aperte su blocchi o data di inizio.

## Cosa c'è oggi, letto nel codice

- **Lo stato:** c'è solo `tickets.status_id`; la famiglia sta su
  `project_statuses`. Il trigger `tickets_state` (0245) tiene `closed_at` e
  `triaged_at`. Il ruolo legacy si deriva a lettura e si scrive con
  `roleUpdate(role)`.
- **I legami:** `ticket_links` (`blocks`, `relates_to`, `parent`; «source
  blocks target», «source è padre di target»).
  - Si scrivono da `POST/DELETE /api/tickets/:id/links`, senza controllo di
    cicli né di padre unico, e senza trigger.
  - «Ferma per blocco» (`stallOf`, `stallsOf`) guarda solo i bloccanti
    diretti.
  - La vista della task porta solo i legami uscenti.
- **Chi scrive lo stato:**
  - gesti delle persone: `applyTaskPatch` (PATCH task singola e di massa,
    catalogo di Claude e il suo «Annulla»), `patchTicket` (`PATCH
    /api/tickets/:id`, MCP `set_ticket_status`, azione `update_ticket` delle
    proposte della posta), `applyClosure` e `reopenClosure`;
  - fatti di sistema: il webhook delle PR (merge → done, PR chiusa →
    triaged), il worker (piano pronto → in_progress, PR aperta → in_review,
    triage duplicato → closed, intake → closed), la gestione degli stati
    (cancellazione con rimappatura; cambio di famiglia senza toccare
    `status_id`).
  - `startRun` non cambia lo stato. Nessuna automazione cambia lo stato.
- **La scadenza:** `due_date date`. La Timeline del desktop disegna la barra
  dal lunedì della settimana pianificata alla scadenza.

## Scelte da decidere (D1…D12), con la mia raccomandazione

**D1 · Quali transizioni sono bloccate.** *Proposta:* l'ingresso in una
famiglia `active` o `closed` da una famiglia DIVERSA:
- da todo ad active, da todo a closed, da active a closed, da closed ad
  active;
- NON fra due stati della stessa famiglia;
- NON verso todo;
- NON all'INSERT (una task nuova non ha legami).

Un bloccante è aperto se la sua famiglia non è `closed` («ogni chiusura
sblocca»). Eliminare il bloccante sblocca, perché il legame va via in
cascata.

**D2 · Il blocco ereditato.** *Proposta:* una task è bloccata se lei o un suo
ANTENATO (catena dei `parent`) ha un bloccante aperto. Una sola funzione SQL,
`stubwise_open_blocker(ticket) → uuid | null`, con una CTE ricorsiva sulla
catena dei padri. Restituisce il primo bloccante aperto, nell'ordine «prima i
diretti, poi l'antenato più vicino».

**D3 · Dove sta la regola.** *Proposta (corretta da C1):* un trigger nel DB,
`tickets_open_blocker` (AFTER UPDATE FOR EACH ROW, senza lista di colonne),
come AUTORITÀ: con un
bloccante aperto alza un SQLSTATE nostro (`SW409`, nome `blocked_by_open`).
In più, una verifica preventiva con la stessa funzione nei due scrittori
delle persone (`applyTaskPatch`, `patchTicket`) e in `startRun`, per un 409
`blocked_by_open` pulito; un errore `SW409` che sfugge diventa comunque 409
(helper `isBlockedByOpen`).
- Rotte toccate: `PATCH /api/tasks/:id`, `PATCH /api/tasks/bulk` (tutto o
  niente), `PATCH /api/tickets/:id` e `POST /api/tickets/:id/run-ai`, ognuna
  col 409 nello schema e nella nota di `changes.json`.
- Il catalogo di Claude: `blocked_by_open` → `conflict`, anche per il suo
  «Annulla».

**D4 · Le porte che fanno passare un FATTO.** *Proposta:* il trigger si salta
solo con la GUC `stubwise.block_check = 'off'` per la transazione, impostata
da un elenco CHIUSO di scrittori, tenuto da un test sul sorgente come
`stubwise.automation_events`:
- il webhook delle PR (merge → done, review): il merge su GitHub è già
  avvenuto, e rifiutarlo farebbe mentire Stubwise;
- il worker DOPO l'avvio di un lavoro (piano pronto → in_progress, PR aperta
  → in_review): il lavoro è partito prima che il blocco ci fosse;
- la gestione degli stati (cancellazione con rimappatura). Il cambio di
  famiglia di uno stato non passa da `status_id`, quindi il trigger non lo
  vede: è dichiarato esente, perché è la definizione del flusso, non il
  progresso di una task;
- `reopenClosure`, che rimette lo stato di prima: è un «Annulla»
  dell'automatico.

Sono SOGGETTI alla regola, e la gestiscono senza errori:
- `applyClosure` (automatica e confermata): una ragione nuova di
  `revalidateTarget`, `blocked`. L'automatica diventa una card o niente;
  la conferma dà 409 `changed`, con ragione `blocked`;
- triage (duplicato → closed) e intake (chiusura dell'origine): con un
  bloccante aperto la task resta aperta, con una riga nel log;
- l'azione `update_ticket` delle proposte della posta: l'azione fallisce come
  le altre azioni rifiutate.

*Alternativa:* niente GUC, e il webhook di merge lascia la task com'è (con
una voce nella storia «merge con un bloccante aperto»). Più puro, ma lo stato
non dice più la verità.

**D5 · La pipeline di Claude.** *Proposta:*
- `startRun` rifiuta un lavoro su una task bloccata (409 `blocked_by_open`),
  sia dal bottone e dall'MCP sia dall'assegnazione a Claude, che oggi non fa
  fallire l'assegnazione: il lavoro non parte e la task lo dice;
- il worker ricontrolla al CLAIM: un job di una task bloccata va `held` con
  una ragione nuova, `blocked`, e riparte quando il bloccante si chiude;
- i passi dopo l'avvio sono fatti (D4).

*Da confermare:* una ragione `held` nuova vuole un valore nuovo di un CHECK o
di un enum (`heldReasonSchema`). Se pesa, l'alternativa è `skipped` con un
messaggio.

**D6 · Padre unico e niente cicli.** *Proposta:*
- **un solo padre:** un indice UNICO parziale su `ticket_links(target)` dove
  `kind = 'parent'`. Prima della migrazione va lanciata la query dei
  duplicati (la scrivo nella voce del deploy-log); se ce ne sono, si
  sistemano a mano;
- **niente cicli:** nella rotta dei legami, sotto un advisory lock per
  progetto, si rifiuta (400 `link_cycle`) un legame che crea un ciclo nel
  grafo «aspetta» (B aspetta A se A blocca B o un suo antenato) o nella
  catena dei padri. Una figlia che blocca il proprio padre è un ciclo. La
  stessa query, prima della migrazione, cerca i cicli esistenti;
- il trigger non cerca cicli: le scritture dei legami passano da quella rotta
  sola.

**D7 · Concorrenza.** *Proposta:* niente lock in più. Il trigger guarda il
bloccante nella fotografia della transazione, e una corsa (il bloccante
riaperto mentre la task passa ad active) equivale all'ordine «prima la task,
poi il bloccante»: la regola riguarda le transizioni, non lo stato
permanente. Va scritto nell'invariante.

**D8 · Un bloccante che chi agisce non vede.** *Proposta:*
- il 409 dice «bloccata da una task aperta», col codice del bloccante SOLO
  se chi agisce lo vede;
- nella vista della task un campo nuovo, additivo, `blockedBy: { taskId:
  string | null, viaParentId: string | null } | null`: `taskId` null se il
  bloccante è invisibile, `viaParentId` l'antenato da cui eredita (null se
  il bloccante è diretto);
- «ferma per blocco» (`stallOf`) guarda anche l'ereditato, dalla stessa
  funzione.

**D9 · La data di inizio.** *Proposta:*
- **colonna:** `tickets.start_date date` nullable, con il CHECK
  `start_date IS NULL OR due_date IS NULL OR start_date <= due_date`;
- **scrittura:** `startDate` nella PATCH della task (singola e di massa) e in
  `POST /api/tasks`. Un ordine sbagliato dà 400 `start_after_due` prima del
  CHECK, anche quando cambia solo la scadenza;
- **vista e storia:** `startDate` nella vista (`.nullable().default(null)`) e
  nella storia (`start_date_changed`, come la scadenza);
- **webhook:** `startDate` nei campi pubblici di `tickets_data_event`;
- **MCP:** dal catalogo (`tasks.update`, `tasks.create`). Il tool dedicato
  `update_task` resta com'è: niente changeset (voce nel registro);
- **automazioni:** le date relative di inizio arrivano con la fetta E.

**D10 · La Timeline.** *Proposta:*
- inizio e scadenza: la barra dall'inizio alla scadenza compresa;
- solo l'inizio: un punto «inizia»;
- senza inizio: come oggi, con la settimana pianificata come ripiego;
- un inizio fuori dall'asse si taglia al bordo.

La settimana pianificata resta per il Planning.

**D11 · Desktop.** *Proposta:*
- la data di inizio nel dettaglio della task, accanto alla scadenza;
- una task bloccata dice da chi («Blocked by ACQ-12», o «da una task che non
  vedi», o «tramite il padre ACQ-3»);
- nel selettore dello stato le voci active e closed sono spente, con il
  motivo; il trascinamento sulla board dà il messaggio del 409;
- il finto applica la stessa regola, con le funzioni condivise;
- seme: in MKX una «Approvazione» aperta che blocca due fasi, una delle quali
  ha una sotto-task.

**D12 · Migrazione 0270.** Contiene:
- `start_date` col CHECK;
- l'indice del padre unico;
- la funzione `stubwise_open_blocker`;
- il trigger `tickets_open_blocker`;
- `tickets_data_event` ridefinita con `startDate`.

Prima del deploy, le query dei duplicati di `parent` e dei cicli.

Rollback d'immagine: il server di prima non conosce il 409 né `startDate`,
ma il trigger resta e un suo PATCH bloccato diventerebbe un 500. È sicuro
solo togliendo prima il trigger (`DROP TRIGGER tickets_open_blocker`); la
colonna e l'indice possono restare. Lo scrivo per la tua voce.

## Correzioni di 46 all'approvazione (15 dic 2026)

D1–D12 approvate, con queste correzioni:

- **C1 (D3), il trigger è AFTER UPDATE FOR EACH ROW, senza lista di
  colonne.** Confronta la famiglia di OLD.status_id e di NEW.status_id
  FINALI, dopo tutti i trigger BEFORE, e alza `SW409`.
  - Nota: l'enum `status` e `tickets_status_sync` non ci sono più (la 0245 li
    ha tolti). Resta però uno scrittore che non nomina `status_id` nel SET: il
    cambio di progetto, dove `tickets_state` rimappa lo stato per ruolo. Il
    test usa quello (un `UPDATE … SET project_id` che porta la task in una
    famiglia diversa), più un trigger BEFORE di prova che riscrive
    `status_id`.
- **C2 (D4), le altre porte.**
  - Automazioni: oggi nessun effetto (`effects.ts`) cambia lo stato. La
    regola per il futuro va nell'invariante, con un test sul sorgente:
    `SW409` da un effetto diventa un fallimento del passo con la ragione
    leggibile (`blocked_by_open`), senza ritentativi.
  - Trasloco di progetto: nessuna rotta oggi; il trigger `tickets_state`
    rimappa per ruolo. Con l'AFTER trigger, una rimappatura nella stessa
    famiglia non è una transizione; in un'altra famiglia è soggetta alla
    regola.
  - «Già fatta»: crea task NATE chiuse (INSERT, nessun legame), non chiude
    voci esistenti. Se un giorno chiuderà una voce esistente, sarà soggetta
    alla regola come `applyClosure` (invariante).
- **C3 (D5), `held_reason = 'blocked'`.** È un valore nuovo dell'enum
  `held_reason` (`ADD VALUE` in uno statement a sé) e di `heldReasonSchema`.
  Rollback: prima della discesa si contano e si chiudono i job `held`
  `blocked` (query nella voce del deploy-log).
- **C4 (D6).** Le query dei duplicati di `parent` e dei cicli esistenti sono
  andate a 46, che le lancia in produzione prima del merge.
- **C5 (D4).** `reopenClosure` è esente perché è l'ANNULLAMENTO di una
  chiusura: rimette lo stato di prima, che la task aveva già. Va scritto
  nell'invariante.

## Scostamenti in esecuzione (decisi da me, segnalati a 46)

- **Storia della data di inizio:** il server non scrive voci per la scadenza,
  e quindi nemmeno per l'inizio (servirebbe un valore nuovo di
  `ticket_event_kind`); il prototipo le mostra tutte e due. Voce nel registro.
- **`POST /api/tasks`:** non prende la scadenza, e quindi nemmeno l'inizio.
  Voce nel registro.
- **Chiusure:** `blocked` sta fra le `CLOSURE_BUSY_REASONS`, quindi una
  chiusura automatica di una task bloccata diventa una CARD (che una persona
  conferma quando il bloccante si chiude), come `job_alive` e `pr_open`.

## Struttura dei file (indicativa)

- **DB:** `packages/db/drizzle/0270_*.sql`, `schema.ts`, `migration-0270.test.ts`
  (CHECK, padre unico, trigger diretto ed ereditato, GUC), helper
  `openBlockerOf` e `isBlockedByOpen`.
- **Shared:** `startDate` e `blockedBy` negli schemi della task; `stallOf` con
  l'ereditato; il codice `blocked_by_open`.
- **Server:**
  - `task-writes.ts`, `ticket-patch.ts`, `jobs.ts` (`startRun`), rotte di
    task e ticket coi 409, rotta dei legami (cicli e padre unico),
    `task-view.ts` (`blockedBy`, stall);
  - le porte di D4 con la GUC;
  - closures (`blocked`);
  - catalogo di Claude;
  - `changes.json` e `api:snapshot`;
  - test sul sorgente della GUC.
- **Worker:** il claim con `held: blocked`; triage e intake che non chiudono
  una bloccata; i passi del fix con la GUC.
- **Desktop:** modello, finto, vero, seme, dettaglio, selettore dello stato,
  board, Timeline, i18n, `check:compact`.
- **Docs:** l'invariante nuova `docs/invariants/task-blocks.md`, una riga in
  `tasks.md`, il registro dei rimandi.

## Review focus

- Una porta che cambia lo stato senza passare da `applyTaskPatch`,
  `patchTicket` o il trigger.
- Il «Annulla» di Claude che rimette uno stato active su una task che
  intanto si è bloccata.
- Una catena di padri lunga, o un ciclo esistente in produzione (la query
  prima della migrazione).
- Il 409 che rivela un bloccante invisibile.
- La GUC accesa fuori dall'elenco.
