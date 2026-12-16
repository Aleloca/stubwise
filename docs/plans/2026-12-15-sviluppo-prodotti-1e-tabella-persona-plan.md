# Sviluppo prodotti, fetta 1e · Campi «tabella» e «persona» — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`.

**Obiettivo.** Due tipi di campo nuovi, su task e traguardi, con le regole
della 1c e della 1d (confermato e bozza, scrittura per chiave tutto o niente,
storia, webhook delle task):

- **persona**: una persona del progetto. Chi guarda e non la conosce riceve il
  segnaposto `hidden-<n>` al posto dell'id (`docs/invariants/permissions.md`,
  «Il segnaposto»), nel valore, nella bozza e nella storia;
- **tabella**: colonne tipizzate (gli stessi tipi tranne tabella) definite sul
  campo, righe ordinate nel valore; si scrive tutta insieme («in blocco»,
  design §B).

Definizioni nelle impostazioni del progetto, valori nella sezione dei campi
della task e nella pagina del traguardo, sul finto e sul vero; API e MCP dalle
rotte che ci sono già.

**Fuori dalla 1e:** «azienda» (fetta G), i campi nei filtri e in `createTask`
(fetta E), chi scrive le bozze (4b), le formule e i totali (non obiettivo: li
fa chi legge), le rotte per riga di una tabella (D7).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §B
(«tabella (colonne tipizzate con gli stessi tipi tranne tabella; righe
ordinate)», «persona», «API … anche in blocco per una tabella»), «Fetta 1,
divisa» (1e «con i segnaposto `hidden-<n>`»). **Regole già prese:**
`docs/invariants/custom-fields.md` (1b, 1c, 1d), `docs/invariants/permissions.md`
(i segnaposto).

## Cosa c'è oggi, letto nel codice

- I tipi stanno in `CUSTOM_FIELD_TYPES` (`packages/shared/src/schemas/custom-fields.ts`)
  e nel CHECK `custom_fields_type_chk` (testo, non un enum di Postgres: nessun
  `ADD VALUE`). La config è un jsonb con chiavi per tipo
  (`checkCustomFieldConfig`: un tipo prende solo le sue chiavi; le opzioni si
  archiviano se omesse, gli id non si riusano).
- I valori sono jsonb (`custom_field_values.value`, `draft_value`); sul filo
  `customFieldValueSchema = string | number | boolean | string[]`. Il controllo
  è PURO e condiviso col finto (`checkCustomFieldValue`), con `current` per
  tenere un'opzione archiviata che il valore ha già.
- La storia scrive `from`/`to` interi nel payload di `custom_field_changed`
  (`ticket_events`, `milestone_events`); la resa è a lettura
  (`customFieldChangeReader`).
- Il webhook delle task dice solo `changes: ["customFields"]`; `data` si
  costruisce all'invio passando dal server come la chiave.
- La maschera delle persone (`services/people-known.ts`) va per NOME DI CHIAVE
  (`registerPersonMask`, `maskPeopleFor`): `value` non si può mettere fra le
  chiavi di persona (è anche testo, numeri…). `hiddenFor(db, viewer, …)` tiene
  UN `HiddenIds` per richiesta: due viste della stessa risposta numerano le
  persone nascoste una volta sola.
- Il desktop: `CustomFieldsSettings.tsx` (definizioni), `CustomFieldsSection.tsx`
  (valori su task e traguardo), il finto in `data/projectSettings/customField*.ts`.
- L'MCP: nessun tool dedicato tocca i campi (`list_task_fields` no); tutto passa
  dal catalogo. Nessun changeset.

## Scelte da decidere (D1…D12), con la mia raccomandazione

**D1 · Chi può stare in un campo persona.** *Proposta:* una persona ATTIVA
(non disattivata) con accesso al progetto del bersaglio (`project_access`,
fonte diversa da `api_key`); **non** Claude e **non** una chiave API. Il
controllo si fa alla scrittura e alla conferma di una bozza. Come le opzioni
archiviate, il valore che il campo ha già resta valido anche se la persona
nel frattempo è uscita dal progetto o è stata disattivata (si può rimandare
uguale; per toglierla si scrive `null`). Codice nuovo `person_not_allowed`
(400). *Alternativa:* ammettere Claude (es. «chi fa l'analisi»), ma
l'assegnatario dice già quello.

**D2 · Dove si maschera.** *Proposta:* nella VISTA, a lettura, col `HiddenIds`
della richiesta: `customFieldValuesFor(db, ids, viewer)` e le sorelle
(task, traguardi, bozze) prendono chi guarda e passano gli id di persona
(campi persona e celle persona delle tabelle) da `hiddenFor`. Il tipo rende
`viewer` obbligatorio, quindi ogni lettore (rotte, MCP dal catalogo, webhook
che passa dal server come la chiave) è coperto. Il valore del campo resta una
stringa: un segnaposto ci sta senza cambiare lo schema. *Alternativa:* una
chiave a sé sul filo (`personId`) mascherata dal hook per nome: cambia la
forma del valore solo per un tipo.

**D3 · Un segnaposto in una scrittura.** *Proposta:* la regola generale: 400
(`invalid_value`) se un campo persona o una cella persona porta un
`hidden-…`. In pratica capita di rado (chi sta in un campo è stato membro del
progetto, quindi chi vede la task lo conosce: gli ex membri restano
conosciuti), ma può capitare. Il desktop, davanti a una tabella con una cella
nascosta, la mostra in sola lettura con una riga che dice perché.
*Alternativa:* riconoscere il segnaposto e tenere la cella com'era, per id di
riga: è un'eccezione nuova alla regola dei segnaposto (oggi solo filtri
salvati e flussi delle automazioni).

**D4 · La forma della tabella.**
- **Colonne** nella config del campo: `config.columns = [{ id, key, label,
  type, config, archived }]`. Tipi delle colonne: tutti tranne `table`;
  `config` della colonna con le stesse regole dei campi (opzioni, decimali,
  valuta). Le colonne si comportano come le opzioni: si scrivono tutte,
  quelle esistenti col loro `id`, le nuove senza; una omessa si
  **archivia**; tipo e chiave di una colonna **non cambiano**; la chiave è
  unica fra TUTTE le colonne del campo, archiviate comprese (non si riusa).
  Al più **20 colonne vive, 50 in tutto**.
- **Valore**: un array di righe nell'ordine, `[{ id, cells: { <chiave
  colonna>: valore } }]`. L'`id` di riga è un uuid dato dal server alle righe
  nuove (mandate senza `id`); una riga mandata col suo `id` lo tiene; un `id`
  che il valore non ha è `invalid_value`. Le celle vuote non si scrivono
  (`null` o assente). Una tabella senza righe è `null` (togliere).
  Al più **500 righe** e **256 KB** di JSON; una cella segue il controllo del
  suo tipo (`checkCustomFieldValue` sulla colonna, con la cella di prima
  della stessa riga come `current`).
- **Colonna archiviata**: le sue celle restano nel valore salvato (non si
  perde niente) ma escono dalla vista; una scrittura che le nomina è
  `invalid_value`; una scrittura della riga le conserva dal valore di prima,
  per `id` di riga.
- **Sul filo (scelta B di 46, 15 dic 2026, dopo `api:check`)**: le righe NON
  stanno in `value` (allargare l'unione rompeva il contratto pubblico) ma in
  una proprietà nuova, **`rows`**, accanto:
  - vista del valore: `value` null e `rows` con le righe per una tabella;
    `rows` null per gli altri tipi e per una tabella senza righe;
  - vista della bozza: `rows` con le righe; `value` (obbligatorio da prima)
    è `[]` per una tabella;
  - scrittura (`PATCH …/fields`, e le bozze di `writeFieldDrafts`): ogni voce
    ha ESATTAMENTE uno fra `value` e `rows` (lo schema condiviso
    `customFieldValueEntrySchema`), `rows` solo su un campo tabella e `value`
    solo sugli altri (`entryContent`, altrimenti `invalid_value`);
  - il DB salva le righe in `value` (jsonb) come prima: la forma B è solo sul
    filo (`wireOf`).
  Il cambio esce additivo da `api:check` senza eccezioni; nessun client vecchio
  si rompe.

**D5 · Bozze.** *Proposta:* sì per entrambi, stesse regole (la 4b deve poter
proporre una tabella dei concorrenti): una bozza persona passa da D1, una
bozza tabella da D4; la conferma rivalida tutto adesso.

**D6 · Storia.** *Proposta:*
- **persona**: `from`/`to` sono gli id; la resa li maschera col `HiddenIds`
  della richiesta, e la pagina li risolve coi nomi che conosce (un
  segnaposto è «Someone», come altrove);
- **tabella**: il payload NON porta i valori (fino a 256 KB per lato, due
  volte per ogni modifica): porta `fromRows`/`toRows`, e la voce dice «3
  righe → 4 righe». Le celle si vedono nel campo.

**D7 · Scrittura in blocco.** *Proposta:* la tabella si scrive intera con la
`PATCH …/fields` che c'è già (task e traguardi, con `rows`), che è già «in blocco».
Nessuna rotta per riga nella v1: due persone sulla stessa tabella → vince
l'ultima, come per ogni campo (limite dichiarato). *Alternativa:* rotte per
riga (aggiungi, modifica, sposta, togli) con `ifMatch`: più superficie
pubblica, la rimando alla fetta E se l'app esterna la chiede.

**D8 · Webhook.** Invariato: `task.updated` con `changes = ["customFields"]`;
`data` passa dalla vista, quindi è mascherato per la chiave come per tutti
(D2). Nessuna migrazione dei trigger.

**D9 · Migrazione 0269.** Solo il CHECK dei tipi (`person`, `table`), `when`
del journal più grande della 0268. **Rollback:** il server della 1d non
conosce i due tipi e la risposta delle definizioni (schema stretto) fallisce
per tutto il progetto: rollback d'immagine NON sicuro finché esistono campi
`person`/`table`. La pulizia (che perde quei valori, in cascata):
`DELETE FROM custom_fields WHERE type IN ('person','table');`, poi il CHECK
vecchio. La scrivo per la voce del deploy-log (che scrivi tu).

**D10 · Desktop.**
- Impostazioni: «Person» e «Table» nel selettore del tipo; per la tabella un
  editor delle colonne (aggiungi, rinomina, su/giù, archivia, con tipo e la
  config del tipo), con le stesse regole del finto e del server.
- Valori: la persona con un selettore dei membri del progetto (`usePeople`
  filtrato sul progetto, nessun disattivato, niente Claude); una tabella come
  griglia (righe aggiungi/togli/su/giù, celle con gli editor dei tipi
  semplici), si salva tutta. Dal telefono (`compact`) ogni riga è una scheda
  impilata. La bozza di una tabella si mostra come la bozza degli altri
  campi (segnale, poi il contenuto dalla rotta delle bozze).
- Storia (task e traguardo): persona coi nomi, tabella col conteggio.
- `check:compact` sulla task e sul traguardo con una tabella del seme.

**D11 · Seme e finto.** Nel seme (`prj-mkx`): un campo persona «Approver»
sul gruppo del traguardo (valore «Laura») e una tabella «Competitors»
(colonne: nome testo, prezzo valuta, link, voto numero 1 decimale) su un
tipo di task con due righe e una bozza di Claude con una riga in più. Il finto
applica D1, D3, D4, D6 con le funzioni condivise.

**D12 · Ricerca.** Nessuna: i valori dei campi non entrano oggi nella
ricerca, e la 1e non la apre (resta la «scelta di Claude» del design per una
fetta a sé).

## Invarianti della 1e (approvate da 46)

- Una persona in un campo o in una cella è attiva, con accesso al progetto,
  mai Claude né una chiave; quella che il valore ha già resta valida.
- Chi guarda riceve il segnaposto per chi non conosce, in vista, bozze, storia
  e webhook; un segnaposto in una scrittura è sempre 400 (nessuna eccezione).
- Una tabella si scrive intera: con due persone sulla stessa tabella **vince
  l'ultima scrittura** (dichiarato, D7); le rotte per riga stanno nel registro
  dei rimandi.
- Le righe di una tabella viaggiano in `rows`, mai in `value` (D4, scelta B).

## Struttura dei file

- `packages/shared/src/schemas/custom-fields.ts`: tipi, `config.columns`
  (risposta e ingresso), `checkCustomFieldConfig` per `table` (colonne come
  le opzioni) e la config delle colonne; test accanto.
- `packages/shared/src/schemas/custom-field-values.ts`: `rows` nelle viste,
  `customFieldValueEntrySchema` (uno fra `value` e `rows`), `entryContent` e
  `wireOf`, `checkCustomFieldValue` per `person` (forma: uuid, mai
  `hidden-…`) e `table` (D4); restituisce anche gli id di persona NUOVI da
  verificare (`personIds`), così la regola D1, che vuole il DB, sta nel
  server e nel finto senza duplicare la forma; test accanto.
- `packages/db/drizzle/0269_custom_field_person_table.sql`, journal,
  `schema.ts` (enum del testo e CHECK), `migration-0269.test.ts`.
- `apps/server/src/services/custom-field-values.ts`: D1 (persone ammesse in
  UNA query per scrittura), `viewer` nelle viste e la maschera (D2), la
  storia D6; `custom-field-history.ts` (resa di persona e tabella, maschera);
  `task-view.ts`, rotte di task e traguardi, `task-activity.ts`,
  `milestone-activity.ts`; test: `custom-field-values.test.ts`,
  `milestone-field-values.test.ts`, un file nuovo
  `custom-field-person-table.test.ts` (D1, D3, D4, maschera su vista, bozze e
  storia, webhook con una chiave che non conosce la persona).
- `services/custom-fields.ts` (definizioni: la config nuova), `docs/api/changes.json`,
  `openapi-public.json` (`pnpm api:snapshot`).
- Desktop: `data/model.ts`, `data/projectSettings/customFields*.ts` e
  `customFieldValues.ts` (finto), `data/backend/real/…` (vero),
  `pages/settings/CustomFieldsSettings.tsx` (+ un `TableColumnsEditor.tsx`),
  `pages/task/CustomFieldsSection.tsx` (+ `PersonFieldEditor.tsx`,
  `TableFieldEditor.tsx`), storia della task e del traguardo, seme, i18n
  (en, it), `scripts/check-compact.mjs`.
- Docs: `docs/invariants/custom-fields.md` (sezione 1e), il registro dei
  rimandi (righe per riga, D7; ricerca, D12).

## Task

1. **Shared: tipi e config.** Test rossi su `checkCustomFieldConfig`
   (colonne: id tenuti, omesse archiviate, chiave non riusata, tipo e chiave
   fissi, `table` dentro una colonna rifiutato, 20/50) e su
   `checkCustomFieldValue` (persona: uuid sì, `hidden-1` no; tabella: righe
   nuove con id, id sconosciuto no, celle per tipo, colonna archiviata,
   500 righe e 256 KB, vuota = null, `personIds`). Poi il codice. Ribuild di
   `@stubwise/shared` (il test `load-isolated` legge il `dist`).
2. **DB: 0269.** Test della migrazione (un `person` e un `table` si creano,
   un tipo ignoto no), poi migrazione, journal, schema.
3. **Server: scritture.** D1 (`person_not_allowed`: estraneo, disattivato,
   Claude, chiave; il valore di prima resta valido), D3, D4, D5 alla
   scrittura e alla conferma, storia D6. Mutazioni: togliere il filtro
   `api_key`, togliere l'eccezione del valore di prima.
4. **Server: letture mascherate.** `viewer` obbligatorio nelle viste; un
   test con chi non conosce la persona (vista della task, elenco, traguardo,
   bozze, storia, `data` del webhook di una chiave) e la numerazione
   condivisa con `updatedById` nella stessa risposta. Mutazione: la vista
   senza maschera.
5. **Server: definizioni, API e MCP.** Config delle colonne nelle rotte delle
   definizioni, `changes.json`, `api:snapshot`, `mcp-parity`,
   `find-actions-probes` se serve una frase.
6. **Desktop: finto e dati.** Modello, finto con le regole condivise, vero,
   seme D11, test del livello dati (anche `seed.test` e `architecture*`).
7. **Desktop: impostazioni.** Editor delle colonne; test della pagina.
8. **Desktop: valori.** Editor persona e tabella su task e traguardo, bozze,
   sola lettura (permessi e segnaposto), storia; test delle pagine,
   `check:compact`, i18n (`parity.test`).
9. **Docs.** Invariante e registro dei rimandi.

## Review focus

- Una persona nascosta che esce per un'altra strada: il nome nella storia, il
  `data` del webhook, il contenuto della bozza, la risposta dell'MCP.
- Una tabella riscritta da chi ha caricato la pagina prima di un'altra
  modifica (vince l'ultima: è dichiarato, ma la pagina deve ricaricare
  dopo il 200).
- Una colonna archiviata con celle piene: la scrittura successiva non deve
  perderle.
- Un campo persona su un traguardo di un progetto in cui la persona non è
  più membro: il valore resta, si legge, si può togliere.
- Il segnaposto che torna indietro in una PATCH da un client che riscrive la
  tabella intera.
