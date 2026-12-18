# Campi personalizzati: definizioni e valori (14 dic 2026)

Sviluppo prodotti, fetta 1b (design `docs/plans/2026-12-14-sviluppo-prodotti-design.md`
§B, piano `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`). Migrazione
`packages/db/drizzle/0266_custom_fields.sql`, schemi e regole condivise
`packages/shared/src/schemas/custom-fields.ts`, servizio
`apps/server/src/services/custom-fields.ts`, rotte
`apps/server/src/routes/custom-fields.ts`, test
`apps/server/src/routes/custom-fields.test.ts` e
`packages/db/src/migration-0266.test.ts`.

I VALORI sulle task sono della fetta 1c (piano
`docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`): migrazione
`packages/db/drizzle/0267_custom_field_values.sql`, regola condivisa
`packages/shared/src/schemas/custom-field-values.ts`, servizio
`apps/server/src/services/custom-field-values.ts`, rotte
`apps/server/src/routes/custom-field-values.ts`, test
`apps/server/src/routes/custom-field-values.test.ts` e
`packages/db/src/migration-0267.test.ts`. I valori sui traguardi arrivano con
la 1d.

## Un gruppo ha un bersaglio, e non lo cambia

- Un gruppo si attacca ai **traguardi** del progetto (`applies_to =
  'milestone'`) o a un **tipo di task** del progetto (`task_type`, FK
  composta `(task_type_id, project_id)` come in 0265; un CHECK tiene
  `task_type_id` presente solo con `task_type`).
- Il bersaglio è fisso dalla creazione (D3): spostare «Budget» da un tipo a un
  altro lascerebbe i valori della 1c sulle task del tipo sbagliato. Si
  archivia e se ne crea un altro.
- Su un tipo archiviato non nasce un gruppo (`task_type_archived`); i gruppi
  che c'erano restano.
- Il nome è unico fra i gruppi VIVI dello stesso bersaglio, senza maiuscole
  (indice parziale `custom_field_groups_live_name_idx`).

## La chiave di un campo: unica per bersaglio, e **il lock È il vincolo**

- `key` (`^[a-z][a-z0-9_]{0,62}$`) è il nome con cui un'app legge un valore:
  la propone l'etichetta (`customFieldKeyFrom`), si sceglie solo alla
  creazione e poi **non cambia** (D4).
- È unica fra i campi VIVI dello stesso **bersaglio** (tutti i suoi gruppi).
  Il bersaglio sta sul gruppo, non sul campo, quindi **nessun indice del DB
  la tiene**: la tiene `lockTarget`, un `pg_advisory_xact_lock` per
  bersaglio preso PRIMA di leggere le chiavi, nella transazione che scrive.
  **Il lock È il vincolo**: chi lo toglie, pensando che lo faccia un indice,
  lascia passare due chiavi uguali. Lo prova il test di concorrenza («due
  creazioni con la stessa chiave sullo stesso bersaglio, insieme: ne passa
  una sola, l'altra 409»), rosso senza il lock.
- Una chiave esplicita presa è 409 `key_taken`; quella proposta prende
  `_2`, `_3`… (il desktop non manda la chiave che non è stata toccata:
  la sceglie il server).
- **Archiviare un gruppo archivia INSIEME i suoi campi vivi** (decisione di
  46, review della #216), nella stessa transazione e sotto il lock del
  bersaglio: le loro chiavi tornano libere. Senza, una chiave di un gruppo
  archiviato resterebbe presa per sempre (le azioni non ci sono più). Il
  finto fa lo stesso.

## Le scritture concorrenti

- **L'ordine dei lock è G → A → F**: prima la riga del gruppo (`FOR SHARE`
  per creare un campo, `FOR UPDATE` per rinominare o archiviare il gruppo),
  poi il lock advisory del bersaglio (`lockTarget`), poi le righe dei campi.
  Chi lo inverte va in deadlock contro le altre scritture (40P01, un 500):
  succedeva alla rinomina del gruppo, che prendeva prima il bersaglio
  (review della #216). Lo provano due test (rinomina contro una scrittura che
  tiene il gruppo e poi il bersaglio), rossi con l'ordine inverso.

- La PATCH di un campo rilegge la riga **dentro** la transazione con `FOR
  UPDATE` e calcola lì config e differenze (review della #216): due PATCH
  delle opzioni insieme si mettono in fila, e nessun id si perde. Lo prova
  un test che tiene la riga bloccata mentre partono le due PATCH (rosso
  senza il lock).
- Creare un campo legge il gruppo `FOR SHARE`; archiviare il gruppo lo
  blocca `FOR UPDATE` prima: un campo non nasce vivo in un gruppo che si
  sta archiviando (`group_archived`). Anche questo ha il suo test.

## Tipo fisso; si archivia, non si elimina, e gli id non si riusano

- Il tipo di un campo è fisso (D5): i valori della 1c non si convertono. Si
  cambiano etichetta, obbligatorio, opzioni, decimali, posizione. La PATCH
  di un campo non porta tipo, chiave né gruppo.
- Gruppi, campi e **opzioni** si archiviano, mai si eliminano, e niente
  «riattiva» (D6, D7). **Gli id di campi e opzioni non si riusano mai**: i
  valori della 1c li citeranno (un'opzione si salva per id, non per
  etichetta). Un'archiviata resta sui valori che già la hanno.
- Le opzioni di una scelta si scrivono tutte insieme: le esistenti col loro
  id (anche per rinominarle), le nuove senza; un'esistente omessa si
  archivia; un id sconosciuto, o di un'opzione archiviata, è 400
  `unknown_option`. La regola è `checkCustomFieldConfig` di
  `@stubwise/shared`, la stessa per server e finto.
- **Tetto: al più 200 opzioni vive, e 1000 in tutto, archiviate comprese**
  (decisione di 46): gli id non si riusano, quindi le archiviate si
  accumulano; il tetto totale ferma la crescita (`invalid_config`).
- La configurazione è per tipo: `options` per `choice`/`multi_choice`,
  `decimals` (0–4) per `number`, `currency` (oggi solo `EUR`) per
  `currency`; una chiave di un altro tipo è `invalid_config`. Una chiave
  nuova di configurazione (le colonne della tabella, 1e) è un'aggiunta.

## I valori sulle task (1c)

### Una task ha i campi del suo tipo, e un valore non si perde

- Una task ha i campi VIVI dei gruppi VIVI del suo tipo di progetto (solo
  un'attività con un tipo). Scrivere un'altra chiave è 400 `unknown_field`,
  un campo archiviato `field_archived` (D4).
- **Un valore non si cancella quando la task cambia tipo** o il campo (o il
  gruppo) si archivia: resta nel DB e non si mostra, né nella vista né nel
  webhook. Se la task torna al tipo di prima, i valori tornano. Che il campo
  sia del tipo della task lo decide il servizio a lettura, non il DB.
- FK COMPOSTE sul progetto (`(ticket_id, project_id)` e `(field_id,
  project_id)`, D9). **Chi aggiunge un percorso che sposta una task di
  progetto cancella i suoi valori nello STESSO UPDATE**, come cliente e tipo:
  senza, la FK lo ferma. Eliminare la task (o il campo, che non succede: si
  archivia) li porta via in cascata.

### Il confermato e la bozza: due posti, una regola

- Una riga per (task, campo) con il valore **confermato** (`value`) e,
  accanto, la **bozza** (`draft_value`, `draft_meta` con fonti, stima e
  nota, autore e data; CHECK «tutta o niente») (D1). **Una bozza non
  sostituisce mai il confermato finché qualcuno non la conferma**: è «una
  bozza in un campo non si salva da sola» detta dal DB. Rifare una bozza non
  tocca un valore già confermato.
- Il valore è JSON, validato da UNA regola, `checkCustomFieldValue` di
  `@stubwise/shared` (D2), la stessa per server e finto: testo 1–500, testo
  lungo fino a 10 000, numero coi decimali del campo (entro 1e15), valuta con
  2 decimali, data `YYYY-MM-DD`, sì/no, link `http(s)` fino a 2048, una
  scelta per ID di opzione. Un'opzione archiviata è `unknown_option`,
  **tranne** se il valore confermato attuale la ha già. `null` (o un testo
  vuoto, una scelta multipla vuota) toglie il valore.
- Si scrive **per chiave**, tutto o niente (`PATCH
  /api/tasks/:ticketId/fields`, D3); l'errore dice la chiave. Serve
  `tickets.edit` sulla task. **Scrivere a mano un campo scarta la sua
  bozza**: ha deciso la persona.
- Conferma e scarto (`POST …/fields/confirm` e `…/discard`, chiavi o tutte,
  `tickets.edit`, D6). **La conferma RIVALIDA la bozza adesso**: un'opzione
  archiviata dopo la bozza è `unknown_option`, e non si scrive niente.
- Le bozze le scrive SOLO `writeCustomFieldDrafts` del servizio, senza
  rotta: dalla 4b (18 dic 2026) le scrive il lavoro di analisi di Claude, con
  `writeFieldDraftsTx` nella transazione della fine
  (`docs/invariants/task-analysis.md`). Il meta porta anche `provider` («web»;
  null per le bozze di prima, facoltativo in ingresso: il meta salvato di
  prima non cambia). «Obbligatorio» resta un'indicazione (D7, registro dei
  rimandi).

### Il contenuto della bozza è non fidato, e sta da parte

- La vista della task (`customFields`, elenco e dettaglio) porta il
  confermato e solo il **segnale** della bozza (`draft: { byId, at }`). Il
  contenuto (valore, fonti, stima, nota) si legge SOLO da `GET
  /api/tasks/:ticketId/fields/drafts` (`tasks.fields.drafts`), con lo stesso
  permesso di lettura della task (invisibile: 404). Il suo schema
  (`customFieldDraftsViewSchema`) sta in `UNTRUSTED_SCHEMAS` di
  `mcp-parity.test.ts`: è l'unica risposta coi campi marcata «contenuto non
  fidato» (ritocco a D5 deciso da 46). Chi mette il contenuto della bozza
  nella vista della task fa ereditare quella nota a ogni azione delle task.
- Nella parità MCP `key` è innocuo per PERCORSO: `customFields[].key`,
  `values[].key` e `drafts[].key` (`customFieldKey`).

### Le scritture concorrenti: T → G → A → F

- Scrivere, confermare o scartare blocca prima la **riga della task** `FOR
  UPDATE` (T: il tipo non cambia sotto, due scritture sulla stessa task in
  fila), poi le **righe dei campi** `FOR SHARE` (F), e valida lì (D10).
  Nessuna scrittura delle definizioni prende T, nessuna scrittura dei valori
  prende il gruppo (G) né il lock del bersaglio (A): con il G → A → F delle
  definizioni non c'è ciclo. Chi fa prendere T a una scrittura delle
  definizioni, o G/A a una dei valori, deve tenere quest'ordine.
- Tre test deterministici (una transazione di test tiene la riga mentre
  parte la richiesta): un'opzione archiviata, il gruppo archiviato, il tipo
  della task cambiato. Rossi senza i due lock.
- **Fra le righe F l'ordine è l'ID** (review della #217, B1): ogni scrittura
  che blocca più campi li prende in ordine di id — i valori (`FOR SHARE`), il
  riordino e l'archivio del gruppo (`SELECT … ORDER BY id FOR UPDATE` prima
  dell'UPDATE). Un altro ordine (creazione, posizione, scansione) va in
  deadlock contro gli altri (40P01, un 500). Tre test: chi tiene il campo
  con l'id basso e poi vuole l'alto non si blocca contro patch, riordino e
  archivio; rossi con l'ordine di prima.
- Una task eliminata fra il controllo d'accesso e la transazione è 404, non
  500 (`TaskGoneError`, B4).

### Storia e webhook: solo il confermato

- La storia registra un `custom_field_changed` (`{ fieldId, key, label,
  type, from, to, confirmedDraft? }`, valori grezzi) a ogni cambio del
  CONFERMATO; `task-activity.ts` lo rende A LETTURA (`field = customField`,
  `fieldLabel`, le opzioni per etichetta: gli id non si riusano). Scrivere o
  scartare una bozza non entra nella storia (D8).
- I trigger `custom_field_values_data_event_*` fanno uscire `task.updated` con
  `changes = ["customFields"]` **solo quando cambia il confermato** (D11,
  decisa da 46): scrittura di una persona, conferma, `null`. Le bozze non
  fanno rumore (la 4b le scriverà in blocco). `data` è la vista della task,
  che porta già `customFields`. Nella cascata di una task il trigger tace.
- **UN evento per task e per transazione** (review della #217, B2): trigger per
  ISTRUZIONE con le tabelle di transizione (uno per INSERT, UPDATE, DELETE),
  e una task che ha già il suo `customFields` nella stessa transazione
  (`data_events.txid`) non ne fa un altro. Una patch di N chiavi è un evento.
- **Il tipo cambiato porta `customFields`** fra i `changes` del `task.updated`
  quando la task ha valori confermati (B3, decisione di 46): cambiano i valori
  VISIBILI (D4). Lo fa `tickets_data_event` (riscritta nella 0267).
- **Limite accettato**: archiviare un campo o un gruppo nasconde i valori
  delle task, ma non fa uscire eventi (sarebbero N task per un gesto nelle
  impostazioni). Chi legge li vede sparire alla lettura successiva.
- Nessun evento di automazione: i campi nelle automazioni sono della fetta E.
- I valori non nascono con la task (D12): `createTicket` non cambia; i
  valori iniziali arrivano con `createTask` ricco (fetta E), nello scrittore
  unico.

## I valori sui traguardi (1d)

Piano `docs/plans/2026-12-14-sviluppo-prodotti-1d-traguardi-plan.md` (15 dic 2026). Le
regole dei valori sulle task valgono uguali; qui solo ciò che cambia.

### Una tabella, un bersaglio per riga

- `custom_field_values` porta la task OPPURE il traguardo (`milestone_id`,
  0268): `CHECK num_nonnulls(ticket_id, milestone_id) = 1`, una riga per
  (traguardo, campo), FK composta `(milestone_id, project_id) → milestones`
  in cascata (D1). Un traguardo eliminato porta via valori e storia.
- Il servizio lavora su un BERSAGLIO (`CustomFieldTarget`, D3): validare,
  scartare la bozza scrivendo a mano, confermare rivalidando restano UNA
  regola per task e traguardi. Chi aggiunge un terzo bersaglio lo aggiunge
  lì (`lockTarget`, `ownerColumn`, `recordEvents`, `liveValueRows`).
- I lettori prendono l'id del bersaglio dalla JOIN, mai da
  `custom_field_values.ticket_id` (ora nullable).
- **Rollback**: il server della 1c legge la tabella solo per `ticket_id`, e i
  suoi trigger non pubblicano una riga senza task: le righe dei traguardi
  restano innocue.

### Un traguardo ha i campi dei traguardi

- I campi vivi dei gruppi vivi `applies_to = 'milestone'` del suo progetto
  (D2). Una chiave di un gruppo di un tipo di task, scritta su un traguardo, è
  `unknown_field` (e viceversa): il bersaglio lo decide il gruppo, che non lo
  cambia. Archiviare nasconde, non cancella.
- Li legge ogni membro del progetto (decisione del maintainer); li scrive,
  conferma e scarta chi ha `tickets.edit` nel progetto, come chi modifica il
  traguardo (D8).
- `customFields` sta nelle risposte dei traguardi (elenco in UNA query,
  dettaglio, creazione — sempre `[]` —, PATCH), col segnale della bozza; il
  contenuto della bozza solo da `GET /api/milestones/:id/fields/drafts`
  (`milestones.fields.drafts`, non fidato). Il polso dei progetti
  (`nextMilestone`) NON porta i valori: lo schema li omette.

### Ordine dei lock: M → F

- La riga del traguardo `FOR NO KEY UPDATE` (M), poi le righe dei campi `FOR
  SHARE` in ordine di id (D4). Non `FOR UPDATE`: la FK di
  `tickets.milestone_id` prende `FOR KEY SHARE`, e con `FOR UPDATE` creare o
  spostare una task sul traguardo aspetterebbe la scrittura dei valori. Test:
  la task si crea mentre i valori sono fermi su un campo; rosso con `FOR
  UPDATE`. Mai G né A, come le task.
- Un traguardo eliminato fra il controllo d'accesso e la transazione è 404
  `milestone_not_found` (`MilestoneGoneError`).

### Storia sì, webhook no

- **Storia** (D5, decisa da 46): `milestone_events` (enum
  `milestone_event_kind`, per ora solo `custom_field_changed`), scritta dal
  servizio nella stessa transazione, solo sui cambi del CONFERMATO, con
  `confirmedDraft`. La rende A LETTURA `customFieldChangeReader`, lo stesso
  della storia della task (etichetta e tipo dal payload, opzioni per
  etichetta di oggi). `GET /api/milestones/:id/activity`
  (`milestones.activity`, ogni membro). Le voci di una patch hanno un ORDINALE
  esplicito (review della #218, B2): la i-esima nasce `now() + i ms` —
  millisecondi, perché le storie si ordinano a lettura su `Date` e lo
  spareggio è l'uuid. Vale anche per `ticket_events` della 1c (stesso
  `recordEvents`). Nome, data e stato NON ci sono
  ancora (registro dei rimandi).
- **«Annulla» di un traguardo creato da Claude** (review della #218, B3,
  decisione di 46): l'inverso è `deleteMilestone`, che porterebbe via in
  cascata valori e storia d'altri. Se il traguardo ha valori confermati o
  voci in `milestone_events`, è `changed_after` come gli altri «toccato
  dopo» (`laterChangeOf` in `undo.ts`, il traguardo bloccato `FOR NO KEY
  UPDATE` prima di guardare, lo stesso lock della scrittura dei valori).
- **Webhook**: nessuno (D6). `milestone.*` non esiste; i trigger di
  `custom_field_values` pubblicano solo righe con `ticket_id` (0268), e un
  test prova che i valori di un traguardo non fanno nascere `data_events`.
  Quel test resta verde anche senza il filtro (la pubblicazione tace senza
  task): un secondo test guarda il SORGENTE della funzione
  (`pg_get_functiondef`, B1).
  Quando nasceranno gli eventi dei traguardi (§I), il cambio del confermato
  sarà un `milestone.updated` con `changes = ["customFields"]`, con lo stesso
  trigger per istruzione.

## Persona e tabella (1e)

Sviluppo prodotti, fetta 1e (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`,
decisioni D1–D12 approvate da 46, D4 nella scelta B). Due tipi nuovi, su
task e traguardi, con le regole sopra; la migrazione 0269 tocca solo il CHECK
dei tipi.

### Chi sta in un campo persona

- Una persona ATTIVA con accesso al progetto del bersaglio (`project_access`,
  le righe `api_key` no) o un full admin; MAI Claude né l'utente di servizio
  di una chiave. Si verifica alla scrittura e alla conferma di una bozza, in
  UNA query (`verifyPeople`), con `person_not_allowed` (400). Vale anche per
  le celle persona di una tabella.
- Il valore che il campo ha già resta valido (come un'opzione archiviata): si
  rimanda uguale anche se la persona è uscita o è disattivata; si toglie con
  `null`. Il controllo puro (`checkCustomFieldValue`) dice le persone NUOVE
  (`personIds`), il server (e il finto) le verifica.

### Il segnaposto: in lettura sì, in scrittura mai

- Le viste (valore, bozza) mascherano chi guarda non conosce con
  `hidden-<n>` nella VISTA, col `HiddenIds` della richiesta: la numerazione è
  la stessa delle chiavi mascherate dal hook nella stessa risposta
  (`updatedById` e il valore della stessa persona sono lo stesso
  `hidden-2`). Le funzioni di lettura vogliono chi guarda nel tipo
  (`ValueViewer`): rotte, MCP dal catalogo e `data` dei webhook (che passa dal
  server come la chiave) sono coperti per costruzione.
- La storia rende una persona col suo id, mascherato allo stesso modo; la
  pagina la nomina («Someone» per un segnaposto).
- Un `hidden-…` in una scrittura è SEMPRE `invalid_value` (400), anche in una
  cella: nessuna eccezione nuova alla regola dei segnaposto. Il desktop non
  offre di riscrivere una tabella che nomina qualcuno di nascosto, e un
  salvataggio senza modifiche non scrive niente.

### La tabella

- Le colonne stanno in `config.columns` e seguono le regole delle opzioni: le
  esistenti si scrivono col loro id, un'omessa si ARCHIVIA, un'archiviata non
  torna; tipo e chiave di una colonna non cambiano; la chiave non si riusa
  nemmeno dopo l'archivio. Tipi: tutti tranne `table`. Almeno una viva, al più
  20 vive e 50 in tutto.
- Le righe: un array nell'ordine, `{ id, cells }`; l'id lo dà il server a una
  riga nuova, una riga mandata col suo id lo tiene, un id che il valore non
  ha (o ripetuto) è `invalid_value`. Al più 500 righe e 256 KB. Una tabella
  senza righe è tolta.
- Le celle di una colonna ARCHIVIATA restano salvate, escono dalla vista,
  non si scrivono, e una riscrittura della riga le conserva per id.
- **Sul filo le righe stanno in `rows`, mai in `value`** (scelta B di 46):
  allargare l'unione di `value` rompeva il contratto pubblico. Vista: `value`
  null e `rows` per una tabella; bozza: `rows`, con `value` `[]` (era già
  obbligatorio). Scrittura: ogni voce ha ESATTAMENTE uno fra `value` e
  `rows` (`customFieldValueEntrySchema`), `rows` solo su una tabella
  (`entryContent`). Il DB salva le righe nel jsonb `value` come prima.
- **Vince l'ultima scrittura**: la tabella si scrive intera
  (`PATCH …/fields`), senza `ifMatch`. Due persone sulla stessa tabella: la
  seconda sovrascrive la prima. Le rotte per riga sono nel registro dei
  rimandi.
- La bozza di una tabella si controlla sul confermato; alla conferma le sue
  righe nuove tengono i loro id (`draftBase`) e le persone si riverificano
  rispetto al confermato.
- Storia: il payload porta `fromRows`/`toRows`, non le righe
  (`customFieldChangeValues`); la voce dice «3 righe → 4 righe».

### Rollback

Il server della 1d non conosce `person` né `table`: le sue risposte delle
definizioni falliscono sull'intero progetto. Rollback d'immagine NON sicuro
finché esistono campi di quei tipi; la pulizia (perde i loro valori, in
cascata) è nella voce del deploy-log.

## Azienda (Sviluppo prodotti, fetta 3)

Piano `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md` (D7–D9, D13), regole
delle aziende in `docs/invariants/project-clients.md`.

- `company` è un tipo di campo e di colonna di una tabella. Il valore (o la
  cella) è l'id di un'azienda del progetto (`project_clients`).
- `config.role` facoltativo (`client` | `supplier` | `partner`): il campo o la
  colonna accetta solo le aziende con quel ruolo; senza, tutte. Il ruolo si
  cambia (`null` lo toglie, assente lo lascia); il tipo no.
- **Chi può stare in un valore** (D8): `checkCustomFieldValue` restituisce le
  aziende NUOVE rispetto al valore di prima (`companies`, ognuna col ruolo
  del campo o della SUA colonna, cella per cella); il server le verifica in
  UNA query (`verifyCompanies`, `services/custom-field-values.ts`): vive,
  dello STESSO progetto della task o del traguardo, col ruolo. La prima che
  non passa è 400 `invalid_value` sulla sua chiave, e nulla è scritto. Le
  righe delle aziende si leggono `FOR SHARE`: un'archiviazione o un cambio di
  ruoli concorrente aspetta la scrittura. Il finto fa lo stesso
  (`allowedCompany` in `customFieldValues.ts`).
- **Un'azienda già nel valore non si riverifica**, come le persone della 1e:
  né nel campo né in un'altra cella della stessa colonna. Un'azienda che
  perde il ruolo o si archivia resta nei valori che la hanno.
- Le celle di una colonna `company` ARCHIVIATA restano e non si riverificano
  (la regola della 1e: non passano dal controllo, si riprendono dal valore di
  prima).
- **Nessuna maschera** (D9): l'elenco delle aziende (senza contatti) lo legge
  ogni membro, e i valori li legge chi vede la task o il traguardo. La vista e
  il webhook portano l'id; il nome lo risolve chi legge (il desktop dall'elenco
  del progetto, anche nella storia).

### Rollback

Il server di prima non conosce `company`: rollback d'immagine NON sicuro
finché esistono campi `company` o colonne `company` di una tabella. Prima di
scendere si tolgono (coi loro valori), poi i CHECK tornano come nella 0269
(`custom_fields_type_chk` senza `company`) e `project_clients_roles_chk` va
via con la colonna `roles`. Le query sono nella voce del deploy-log.

## I valori alla creazione (Sviluppo prodotti, fetta 4.1, 16 dic 2026)

- **Lo scrittore sta in `@stubwise/notifications`** (`custom-field-writes.ts`):
  `writeFieldValues` e la variante dentro la transazione del chiamante,
  `writeFieldValuesTx`, più bozze, conferma e scarto. Il server lo
  ri-esporta da `services/custom-field-values.ts`; il worker lo usa per le
  automazioni (e la 4b per le bozze di Claude). Uno scrittore solo: lock,
  verifiche di persone e aziende, storia.
- **Una task creata da un'automazione nasce coi suoi valori** («crea task»
  ricco): task, legami e valori in UNA transazione; un valore che non va
  annulla anche la task. I webhook vedono UN evento, il `task.created` (il
  `data` si costruisce all'invio, quindi porta i valori): dalla 0272
  `custom_field_values_publish` tace dopo un `task.created` della stessa
  transazione. Un webhook iscritto solo a `task.updated` quindi NON riceve i valori
  iniziali (voluto, `docs/invariants/api-webhooks.md`).
- **`POST /api/milestones` accetta `customFields`** (P1 del maintainer): i
  valori del traguardo nella stessa transazione della creazione, con le
  regole di `PATCH …/fields`; un valore che non va → 400 coi codici dei
  campi, e il traguardo non nasce. Così l'inizio «traguardo creato» delle
  automazioni li legge sempre (`docs/invariants/automations.md`).
- Nelle automazioni i valori **confermati** dei campi vivi (del tipo di
  adesso, per una task) sono dati dell'inizio: `task.campi.<chiave>` e
  `traguardo.campi.<chiave>`. Le bozze no, mai.

## Le definizioni e i valori

- Le definizioni non descrivono lo stato di un valore: confermato e bozza
  stanno sulla riga del valore.
- Le «istruzioni per Claude» stanno sul tipo di task (4b), non sui campi.

## Leggere, scrivere, MCP

- `GET /api/projects/:id/fields` dà gruppi e campi in una lettura, a ogni
  membro: prima i traguardi, poi i tipi nel loro ordine. Le scritture
  vogliono `project.settings.manage`; un gruppo o un campo di un altro
  progetto nell'URL è 404. Ogni scrittura lascia la sua voce
  (`project.field_*`, `project.field_group_*`).
- Le azioni MCP sono quelle generiche delle rotte (`fields.*`,
  `fieldGroups.*`). Nella parità MCP `key` di un campo è dichiarato innocuo
  SOLO sulle rotte dei campi (`customFieldKey` in `mcp-parity.test.ts`).
- Nessun evento webhook sulle definizioni (registro dei rimandi).
- Il livello vero del desktop salta un campo o un gruppo che questa versione
  non conosce (un tipo o un bersaglio di un server più nuovo).
