# Campi personalizzati: le definizioni (14 dic 2026)

Wilco, fetta 1b (design `docs/plans/2026-12-14-wilco-sviluppo-prodotti-design.md`
§B, piano `docs/plans/2026-12-14-wilco-1b-campi-plan.md`). Migrazione
`packages/db/drizzle/0266_custom_fields.sql`, schemi e regole condivise
`packages/shared/src/schemas/custom-fields.ts`, servizio
`apps/server/src/services/custom-fields.ts`, rotte
`apps/server/src/routes/custom-fields.ts`, test
`apps/server/src/routes/custom-fields.test.ts` e
`packages/db/src/migration-0266.test.ts`. I VALORI non ci sono ancora (1c).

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

## Lo spazio per la 1c

- La 1b non ha valori né stato bozza/confermato: la tabella dei valori della
  1c punterà a `custom_fields.id` e porterà lì lo stato, l'autore e le fonti.
  Le definizioni non descrivono lo stato di un valore.
- «Obbligatorio» oggi è solo un dato (D9): chi lo fa rispettare, e quando,
  lo decide la 1c.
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
