# Sviluppo prodotti, fetta 1d · Valori dei campi personalizzati sui traguardi — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`.

**Obiettivo.** Un traguardo porta i **valori** dei campi dei gruppi
`applies_to = 'milestone'` del suo progetto (1b), con le stesse regole dei
valori sulle task (1c): confermato e bozza, il contenuto della bozza letto a
parte come non fidato, scrittura per chiave tutto o niente. I valori si
leggono col traguardo (elenco e dettaglio), si scrivono da API e MCP e, nel
desktop, da una **pagina del traguardo** nuova, sul finto e sul vero.

**Fuori dalla 1d:** i webhook dei traguardi (D6: oggi non esistono), la
storia di nome, data e stato (D5), l'inizio «traguardo creato» con i valori (E), la cartella
Google del traguardo (F), i tipi «tabella» e «persona» (1e), chi SCRIVE le
bozze (4b).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §B,
«Domande chiuse» («I campi di un traguardo li legge chi vede il traguardo»),
«Correzioni dalla revisione» («Traguardi: nessuna storia, nessun evento
webhook… nessuna pagina nel desktop»), «Fetta 1, divisa» (1d «con la
superficie nuova del traguardo nel desktop»). **Regole già prese:**
`docs/invariants/custom-fields.md` (1b e 1c), piano
`docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`.

## Cosa c'è oggi, letto nel codice

- `milestones` (schema.ts:1035): `project_id`, nome unico per progetto,
  `due_date` timestamp, `status` open/closed, `closed_at`,
  `automation_run_id`. Nessuna `UNIQUE (id, project_id)`.
- Rotte `/api/milestones` (`routes/milestones.ts`): leggere = `member` del
  progetto; creare, modificare, eliminare = `tickets.edit` (`fromMilestone`).
  Le risposte sono `milestoneSchema` (creazione) e `milestoneWithCountsSchema`
  (elenco, dettaglio, PATCH). Sono rotte della superficie pubblica
  (`openapi-public.json`) e azioni MCP `milestones.*`.
- Eliminare un traguardo è una DELETE vera (`deleteMilestone`, usata anche
  dalle azioni di Claude): le task passano a `milestone_id` null.
- **Storia:** nessuna. Nessuna tabella di eventi del traguardo, nessuna voce
  nel registro delle modifiche (area 9) per nome, data o stato.
- **Webhook:** nessuno. `DATA_EVENT_TYPES` (`packages/shared/src/data-events.ts`)
  non ha `milestone.*`.
- **Automazioni:** solo `milestone_reached` (trigger su `open → closed`).
- **Desktop:** nessuna pagina del traguardo. Compare in «Manage milestones»
  (`pages/overview/MilestonesDialog.tsx`), nel blocco della Home
  (`pages/home/blocks/MilestonesBlock.tsx`), nella Timeline, nei selettori e
  nell'intestazione della task. Il seme ha già un gruppo dei traguardi
  (`cfg-mkx-campaign`, progetto `prj-mkx`).
- **1c:** `custom_field_values` ha `ticket_id NOT NULL`, UNIQUE
  `(ticket_id, field_id)`, FK composte su task e campo, tre trigger per
  istruzione che pubblicano `task.updated` (la pubblicazione tace se la task
  non c'è). Il servizio `services/custom-field-values.ts` è scritto sulla
  task (`lockTask`, `ticketId` ovunque).

## Scelte da decidere (D1…D10), con la mia raccomandazione

**D1 · Una tabella o due.** *Proposta: una.* `custom_field_values` guadagna
`milestone_id uuid` nullable; `ticket_id` perde il NOT NULL; CHECK
`num_nonnulls(ticket_id, milestone_id) = 1`; UNIQUE `(milestone_id,
field_id)`; FK composta `(milestone_id, project_id) → milestones(id,
project_id)` ON DELETE CASCADE, con la nuova `UNIQUE (id, project_id)` sui
traguardi. Una regola, un validatore, una forma della bozza, una lettura in
blocco per progetto quando servirà (§I). Alternativa: una tabella gemella
`milestone_custom_field_values` (nessun NOT NULL tolto, ma ogni regola e ogni
trigger in due copie). **Rollback (nota di 46):** sul server della 1c la tabella con righe di
traguardi resta innocua: ogni sua lettura filtra per `ticket_id` (`= ` o
`IN`), quindi una riga con `ticket_id` null non esce mai; i trigger della 1c
non la pubblicano (la task non c'è); la cascata di una task non la tocca.
Nel codice nuovo, i lettori della 1c che ricevono `ticketId` dai tipi di
Drizzle (ora `string | null`) vanno verificati uno per uno (`grep` su
`customFieldValues`), senza cast.

**D2 · Quali campi ha un traguardo.** *Proposta:* i campi vivi dei gruppi
vivi con `applies_to = 'milestone'` del progetto del traguardo, nell'ordine
gruppo→campo. Archiviare un campo o un gruppo NASCONDE il valore, non lo
cancella (come D4 della 1c). Un campo di un gruppo di un tipo di task scritto
su un traguardo è `unknown_field` (e viceversa): il bersaglio lo controlla il
servizio, la FK solo il progetto.

**D3 · Il servizio, generalizzato sul bersaglio.** *Proposta:* le funzioni
della 1c prendono un bersaglio `CustomFieldTarget = { kind: "task"; id } |
{ kind: "milestone"; id }` invece di `ticketId` (`writeCustomFieldValues`,
`writeCustomFieldDrafts`, `confirmCustomFieldDrafts`,
`discardCustomFieldDrafts`, `customFieldDraftsOf`); la lettura in blocco ha
una gemella `customFieldValuesForMilestones(db, ids)`. Una regola sola per
validare, scartare la bozza, confermare (con la riconvalida), con i test
della 1c che restano verdi senza toccarli. Gli errori sono gli stessi
(`CustomFieldValueError`); un traguardo che non c'è più è `MilestoneGoneError`
→ 404 `milestone_not_found`.

**D4 · Ordine dei lock.** *Proposta:* **M → F per id**, al posto di T → F.
La riga del traguardo si prende `FOR NO KEY UPDATE`, non `FOR UPDATE`:
serializza le scritture dei valori dello stesso traguardo ma non ferma chi
crea o sposta una task verso quel traguardo (la FK di `tickets.milestone_id`
prende `FOR KEY SHARE`, che `FOR UPDATE` bloccherebbe). Poi le righe dei
campi `FOR SHARE` in ordine di id, come B1. Mai G né A. La PATCH e la DELETE
del traguardo prendono la riga come oggi (UPDATE/DELETE): la scrittura dei
valori aspetta, e su un traguardo eliminato risponde 404.

**D5 · Storia — decisa da 46 (15 dic 2026), diversa dalla proposta.** La
storia dei CAMPI del traguardo nasce nella 1d (design §B: «modifiche nella
storia della task/traguardo»; con D9 la pagina c'è):
- tabella `milestone_events` (id, `milestone_id`, `project_id`,
  `actor_user_id`, `kind`, `payload`, `created_at`), FK composta
  `(milestone_id, project_id) → milestones` ON DELETE CASCADE;
- un enum suo, `milestone_event_kind`, con il solo `custom_field_changed`
  (nato con la tabella: nessun ADD VALUE nel batch);
- scritta dal servizio dei valori nella stessa transazione, con
  `confirmedDraft` come la 1c; resa A LETTURA come la 1c (`fieldLabel`,
  `fieldType`, opzioni per etichetta, persone dalla maschera);
- `GET /api/milestones/:id/activity` (`milestones.activity`, `member`) e un
  blocco «Storia» sulla pagina del traguardo;
- registro dei rimandi: «la storia del traguardo copre solo i campi; nome,
  data e stato si aggiungono con la stessa tabella».

**D6 · Webhook.** *Proposta: nessun evento nella 1d.* `milestone.*` non
esiste; aggiungere solo un `milestone.updated` per i campi lascerebbe fuori
creazione, modifica ed eliminazione, che un consumatore si aspetta insieme.
Rimando in registro, legato a §I («traguardi con campi custom… dai webhook»):
quando nasceranno `milestone.created|updated|deleted`, il cambio del
confermato emetterà `milestone.updated` con `changes = ["customFields"]`, con
lo stesso trigger per istruzione della 1c. Nella 1d i trigger della 1c si
restringono esplicitamente a `ticket_id IS NOT NULL` (oggi tacerebbero
comunque, perché la pubblicazione non trova la task, ma la regola va scritta
e non dedotta), con un test che una scrittura su un traguardo non fa
nascere `data_events`.

**D7 · Lettura.** *Proposta:* `customFields: z.array(customFieldValueViewSchema).default([])`
in `milestoneWithCountsSchema` (elenco, dettaglio, PATCH) e in
`milestoneSchema` (creazione: sempre `[]`), con il segnale della bozza come
nella 1c (D5 corretta). Una query in più per pagina dell'elenco, non una per
traguardo. Il contenuto della bozza solo da `GET /api/milestones/:id/fields/drafts`
(azione `milestones.fields.drafts`, schema in `UNTRUSTED_SCHEMAS`). Campo
nuovo `.default([])` (lo leggono già MCP e mobile): un client nuovo contro un
server vecchio non si rompe, con un test che parsa un traguardo senza il
campo.

**D8 · Scrittura e permessi.** *Proposta:* come le task, con il permesso di
scrittura dei traguardi di oggi:
- `PATCH /api/milestones/:id/fields` (`milestones.fields.set`),
- `POST /api/milestones/:id/fields/confirm` (`milestones.fields.confirm`),
- `POST /api/milestones/:id/fields/discard` (`milestones.fields.discard`),

tutte `tickets.edit` sul progetto del traguardo (`fromMilestone`), corpo
uguale a quello delle task, risposta `milestoneWithCountsSchema`. Leggere le
bozze: `member`. Pubbliche (non `api.internal`), con la nota in
`docs/api/changes.json` e `pnpm api:snapshot`.

**D9 · La pagina del traguardo nel desktop.** *Proposta:* una pagina nuova
`/p/$code/milestones/$milestone` (come i rilasci), raggiungibile dal nome
del traguardo in «Manage milestones» e dal blocco della Home (nell'esecuzione:
Timeline, intestazione della task e nome nella panoramica restano come sono,
nel registro dei rimandi). Contiene: intestazione (nome, data, stato,
descrizione, «creato da un'automazione»), i **campi** (la sezione della 1c,
generalizzata sul bersaglio: editor per tipo, bozze con Conferma/Scarta,
stati di caricamento ed errore) e l'elenco delle **task del traguardo** coi
link. La modifica di nome, data e stato resta in «Manage milestones» (la
pagina ha il bottone che lo apre): niente seconda strada per le stesse
scritture in questa fetta. Comoda dal telefono (`check:compact`, rotta del
seme). Senza gruppi dei traguardi la sezione dei campi non compare. Sul
finto e sul vero; `ComingSoon.test.tsx` e `integration.test.ts` aggiornati.

**D10 · MCP e Claude.** *Proposta:* le quattro azioni del catalogo servito
(D8, D7), senza tool dedicati nuovi (nessun changeset); probe in
`find-actions-probes.test.ts` per «scrivi il budget del traguardo» →
`milestones.fields.set`. Il Claude dell'app non le ha (la scrittura dei
campi da Claude arriva col catalogo, design «Decise da Claude»).

## Struttura dei file

- `packages/db/drizzle/0268_custom_field_values_milestones.sql` (+ journal,
  `when` maggiore dell'ultimo su main), `packages/db/src/schema.ts`,
  `packages/db/src/migration-0268.test.ts`.
- `packages/shared/src/schemas/milestone*.ts` (`customFields`), test.
- `apps/server/src/services/custom-field-values.ts` (bersaglio),
  `apps/server/src/routes/milestone-field-values.ts` (+ test, registrata in
  `app.ts` sotto `/api/milestones`, prima di `/:id` se serve per la trappola
  di routing), `routes/milestones.ts` (lettura dei valori),
  `mcp-parity.test.ts`, `find-actions-probes.test.ts`, `docs/api/*`.
- `packages/api-client/src/endpoints/milestones.ts` (+ test).
- Desktop: modello e seme (valori sul traguardo di `prj-mkx`), livello finto
  (`projectSettings/customFieldValues.ts` generalizzato), livello vero,
  query, `pages/milestone/MilestonePage.tsx`, la sezione dei campi
  generalizzata, `router.tsx`, i link d'ingresso, i18n en/it,
  `scripts/check-compact.mjs`.
- `docs/invariants/custom-fields.md`: i valori dei traguardi (bersaglio,
  M → F, niente storia né webhook per ora); `docs/plans/integrazione-registro-rimandi.md`:
  storia e webhook dei traguardi.

## Task

1. **Migrazione e schema** (D1, D6): colonna, CHECK, UNIQUE, FK, trigger
   ristretti; test della migrazione (FK, CHECK uno-e-uno-solo, cascata
   all'eliminazione del traguardo, nessun `data_events` per un traguardo,
   gli 8 test della 0267 ancora verdi).
2. **Servizio sul bersaglio** (D2, D3, D4): rossi prima — campo di un tipo
   su un traguardo `unknown_field`, gruppo archiviato nasconde, lock M → F
   (mutazione: `FOR UPDATE` blocca la creazione di una task sul traguardo;
   ordine per id), traguardo eliminato a metà → 404; i 16 test della 1c verdi.
3. **Rotte, lettura, API pubblica, MCP** (D7, D8, D10): permessi
   (viewer 403, invisibile 404), `customFields` nell'elenco con una query,
   bozze solo da `…/drafts`, parità MCP, snapshot.
4. **Client API.**
5. **Desktop: dati** (finto, vero, query, seme).
6. **Desktop: pagina del traguardo e ingressi** (D9), i18n, compact.
7. **Documenti**: invarianti, registro dei rimandi.

## Review focus

- Una riga con `ticket_id` e `milestone_id` entrambi null o entrambi pieni:
  il CHECK la ferma (test).
- Un campo spostato di gruppo non esiste (il gruppo non cambia bersaglio,
  1b): nessun caso da coprire, ma il test D2 prova che il bersaglio lo decide
  il gruppo.
- Eliminare un traguardo mentre si scrivono i suoi valori: 404, nessuna riga
  orfana (cascata).
- Elenco dei traguardi di un progetto con molti traguardi: una query sola per
  i valori (test che conta le query o che legge da un solo `IN`).
- La pagina del traguardo per chi è solo `viewer`: legge i campi, nessun
  Modifica né Conferma.
