# Sviluppo prodotti, fetta 1c · Valori dei campi personalizzati sulle task — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`.

**Obiettivo.** Una task con un tipo di progetto (1a) porta i **valori** dei
campi dei gruppi di quel tipo (1b). Ogni valore ha uno **stato**: confermato,
oppure **bozza** (con autore e fonti) da confermare o scartare. I valori si
leggono con la task (dettaglio, elenco, webhook), si scrivono da API e MCP,
entrano nella storia della task e fanno uscire `task.updated`. Nel desktop
girano sul finto e sul vero.

**Fuori dalla 1c:** i valori sui traguardi (1d), i tipi «tabella» e «persona»
(1e), «azienda» (G), i campi nei filtri, nelle automazioni e in `createTask`
(E), chi SCRIVE le bozze (Claude su task senza codice, 4b), la ricerca sui
valori (decisione del design: niente in v1).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §B,
§J («Valori dei campi con uno stato… va previsto già nello schema della
1c»), «Domande chiuse», «Correzioni dalla revisione». **Definizioni:**
`docs/invariants/custom-fields.md` (1b).

## Cosa c'è oggi, letto nel codice

- `taskViewSchema` (`packages/shared/src/schemas/task-view.ts`) serve sia
  l'elenco `GET /api/tasks` (tetto 2000) sia il dettaglio
  `GET /api/tasks/by-code/:code`, che è anche la rotta di RESA dei webhook
  (`WEBHOOK_RENDER_ROUTES`): un campo nella vista esce da solo in `data`.
- La storia della task è `ticket_events` (enum `ticket_event_kind`) letta da
  `services/task-activity.ts`, che risolve i valori A LETTURA.
- `tickets_data_event` (0265) elenca i campi pubblici; i valori staranno in
  un'altra tabella, quindi serve un trigger loro.
- Le automazioni hanno solo `task_created` / `task_closed` sulle task: un
  cambio di valore non è un evento di automazione oggi.
- Nessun percorso sposta una task di progetto. `tickets` non ha
  `UNIQUE (id, project_id)`, `custom_fields` nemmeno.
- La PATCH di una task chiede `tickets.edit` sulla task (`onTicket`).

## Scelte da decidere (D1…D12), con la mia raccomandazione — decise il 14 dic 2026

Decise da 46: D1–D10 e D12 come raccomandato; D11 modificata (sotto); D5
ritoccata durante l'implementazione (sotto, approvata da 46). In più:
- `customFields` nella vista nasce `.default([])`, con un test che parsa una
  risposta senza il campo (cambi additivi);
- `draft_meta` porta la nota «contenuto non fidato» nella superficie
  pubblica e nell'MCP (`mcp-parity.test.ts` lo pretende);
- lo schema nuovo si prova con `STUBWISE_STRICT_RESPONSES=1`, e
  `pnpm api:snapshot` si lancia con il suo elenco delle modifiche.

- **D1 · Una riga per (task, campo), con DUE posti: il valore confermato e
  la bozza.**
  - Consiglio: `custom_field_values` con `value` (confermato, nullable) e
    `draft_value` / `draft_meta` / `draft_by_user_id` / `draft_at`
    (nullable insieme, CHECK). Una bozza **non sostituisce** il confermato
    finché qualcuno non la conferma: se Claude rifà l'analisi, il valore
    confermato di prima resta lì e la bozza gli sta accanto. È la regola
    «una bozza in un campo non si salva da sola» detta dal DB.
  - Stato **per valore**, non per gruppo: una persona conferma tre campi su
    dieci e corregge gli altri. La conferma nella UI e nell'API è comunque
    per gruppo o per elenco di chiavi (D6).
  - Alternativa: una colonna `state` (draft|confirmed) su un solo valore. La
    sconsiglio: una bozza sovrascriverebbe un dato già confermato.
- **D2 · Il valore come JSON, validato da UNA regola condivisa.**
  - Consiglio: `checkCustomFieldValue(field, value, current)` in
    `@stubwise/shared` (accanto a `checkCustomFieldConfig`), la stessa per
    server e finto. Per tipo:
    - `text` stringa 1–500, `long_text` 1–10 000 (spazi in testa e coda
      tolti; vuota = togliere il valore);
    - `number` numero finito, `|x| ≤ 1e15`, al più `decimals` decimali;
    - `currency` numero con al più 2 decimali (la valuta è del campo);
    - `date` `YYYY-MM-DD` valida (una data, non un istante: niente fusi);
    - `boolean` `true`/`false`;
    - `choice` l'**id** di un'opzione; `multi_choice` elenco di id
      distinti, al più 200. Un'opzione archiviata è `unknown_option`,
      **tranne** se il valore attuale la ha già (resta, come dice la 1b);
    - `link` URL `http`/`https` ≤ 2048.
  - `null` toglie il valore (cancella il confermato; la riga sparisce se
    non resta nemmeno la bozza).
- **D3 · Si scrive per CHIAVE, con una patch.**
  - Consiglio: `PATCH /api/tasks/:ticketId/fields` con
    `{ values: [{ key, value }] }` (1–100 voci, chiavi distinte); solo le
    chiavi mandate cambiano. La chiave è stabile e unica fra i campi vivi
    del bersaglio (1b), ed è come l'app esterna li legge. Tutto o niente: una
    voce non valida è 400 con la chiave (`invalid_value`,
    `unknown_option`, `unknown_field`, `field_archived`).
  - Permesso: `tickets.edit` sulla task, come la PATCH (`onTicket`).
  - Una scrittura di una persona su un campo con una bozza **scarta la
    bozza** di quel campo: ha deciso lei.
  - Alternativa: per `fieldId`. La sconsiglio per l'API (l'app ragiona per
    chiave); l'id resta nella lettura.
- **D4 · Quali campi ha una task.**
  - Consiglio: quelli VIVI dei gruppi VIVI del suo tipo di progetto. Una
    task senza tipo (o non `task`) non ha campi: scrivere è 400
    `unknown_field`.
  - **Un valore non si cancella quando cambia il tipo** o si archivia il
    campo/gruppo: resta nel DB e non si mostra (né vista, né webhook). Se la
    task torna al tipo di prima, i valori tornano. Così un cambio di tipo
    per sbaglio non distrugge dati. Unica eccezione: chi sposterà una task
    di progetto (oggi nessuno) cancella i valori nello stesso UPDATE (D9).
- **D5 · La lettura: `customFields` nella vista della task, elenco compreso.**
  *(Ritoccata e approvata da 46.)*
  - `taskViewSchema.customFields` (additivo, `.default([])`): un elenco, non
    una mappa, di `{ fieldId, key, value, updatedAt, updatedById, draft }`,
    con `draft = { byId, at } | null` — SOLO il segnale della bozza (anche
    lui nullable/default). Solo i campi della D4 che hanno un valore o una
    bozza. Le definizioni si leggono da `GET /api/projects/:id/fields` (1b).
  - Il CONTENUTO della bozza (valore, fonti, stima, nota) si legge da `GET
    /api/tasks/:ticketId/fields/drafts` (`tasks.fields.drafts`), con lo
    stesso permesso di lettura della task (invisibile: 404). Solo quello
    schema è «contenuto non fidato»: dentro la vista, la regola di
    `mcp-parity.test.ts` avrebbe marcato non fidata ogni azione delle task.
  - Anche nell'elenco `GET /api/tasks`: UNA query per pagina (come i
    clienti). È la lettura «in blocco» che serve all'app esterna.
- **D6 · Bozze: scriverle, confermarle, scartarle.**
  - Consiglio:
    - **scrivere una bozza** è una funzione del servizio,
      `writeCustomFieldDrafts(tx, actor, ticketId, drafts)`, **senza rotta
      nella 1c**: la chiamerà il lavoro di Claude della 4b. È provata dai
      test del servizio e dal seme del finto (una bozza su una fase MKX);
    - **confermare**: `POST /api/tasks/:ticketId/fields/confirm` con
      `{ keys?: string[] }` (assente = tutte le bozze della task). La bozza
      diventa il valore confermato **rivalidata adesso** (un'opzione
      archiviata nel frattempo è `unknown_option`), autore della conferma
      = chi conferma;
    - **scartare**: `POST …/fields/discard` con `{ keys?: string[] }`.
    - Permesso di entrambe: `tickets.edit`.
  - `draft_meta` = `{ sources: [{ url, title? }] (0–20), estimate: boolean,
    note: string | null (≤ 2000) }`: la fonte per ogni dato e la stima col
    ragionamento del design §J. È un dato pensato per il web (4b): nella
    vista è marcato «contenuto non fidato» per la parità MCP.
  - Alternativa: rimandare tutto alla 4b e mettere solo le colonne. La
    sconsiglio: «bozza e conferma» sono nella 1c, e conviene provarle ora
    con la UI prima che le scriva un modello.
- **D7 · «Obbligatorio» resta un'indicazione.**
  - Consiglio: nella 1c un campo obbligatorio vuoto non ferma niente
    (asterisco nella UI). Farlo rispettare alla chiusura è una regola di
    stato: va con il blocco vero (fetta 2) o con la 4b («la fase si chiude
    solo dopo la conferma»), nel registro dei rimandi.
- **D8 · Storia della task.**
  - Consiglio: un `ticket_event_kind` nuovo, `custom_field_changed`
    (statement a sé nella migrazione, mai usato nel batch), con payload
    `{ fieldId, key, label, type, from, to, confirmedDraft? }`: i valori
    grezzi, l'etichetta del momento. `task-activity.ts` li rende A LETTURA
    (le opzioni per etichetta: gli id non si riusano e le opzioni non si
    eliminano, quindi si risolvono sempre; date e valuta formattate).
  - La conferma di una bozza è un cambio di valore con
    `confirmedDraft: true` («confermata la bozza di Claude»). Scrivere o
    scartare una bozza **non** entra nella storia della 1c (la 4b avrà il
    suo registro del lavoro).
- **D9 · Integrità sul progetto: FK composte.**
  - Consiglio: `custom_field_values (ticket_id, project_id) → tickets (id,
    project_id)` `ON DELETE CASCADE` e `(field_id, project_id) →
    custom_fields (id, project_id)` `ON DELETE CASCADE`. Servono due
    `UNIQUE (id, project_id)` nuovi (su `tickets` e su `custom_fields`).
    Chi aggiungerà lo spostamento di progetto di una task cancella i valori
    nello stesso UPDATE, come per cliente e tipo (invariante); senza, la FK
    lo ferma.
  - Che il campo sia del TIPO della task lo controlla il servizio (D4), non
    il DB: il tipo cambia, i valori restano (D4).
- **D10 · Concorrenza: l'ordine dei lock diventa T → G → A → F.**
  - Consiglio: scrivere, confermare o scartare blocca la **riga della task
    `FOR UPDATE`** (T: il tipo non cambia sotto, due patch sulla stessa task
    si mettono in fila), poi le **righe dei campi `FOR SHARE`** (F), e lì
    valida. Nessuna scrittura delle definizioni prende T, e nessuna
    scrittura dei valori prende G o A: nessun ciclo.
  - Così una PATCH delle opzioni (F `FOR UPDATE`) e una scrittura di valore
    che usa l'opzione si mettono in fila: chi scrive dopo l'archiviazione
    riceve `unknown_option`. Un campo archiviato insieme al gruppo è
    `field_archived`. Due test deterministici come nella 1b (una
    transazione di test tiene la riga, poi rilascia), rossi senza i lock.
- **D11 · Webhook sì (solo sul confermato), automazioni no.** *(Decisa da 46
  con una modifica.)*
  - Un trigger `custom_field_values_data_event` fa uscire `task.updated` con
    `changes = ["customFields"]` (UN nome, in `taskViewSchema`) **solo
    quando cambia il valore CONFERMATO**: scrittura di una persona,
    conferma di una bozza, `null`. Scrivere o scartare una bozza non emette
    niente: la 4b scriverà bozze in blocco, e chi riceve il webhook non
    deve sentire rumore per dati che nessuno ha confermato (coerente con
    D8). Il trigger confronta `OLD.value` con `NEW.value` (`IS DISTINCT
    FROM`); su INSERT emette se `value` non è nullo, su DELETE se lo era.
  - `data` è la vista della task, che porta già `customFields` (D5). Il
    trigger salta se la task non c'è più (cascata). La regola generale è già
    in `docs/invariants/api-webhooks.md`; il dettaglio va nell'invariante
    dei campi.
  - Nessun evento di automazione nuovo: oggi non c'è un «task aggiornata»,
    i campi nelle automazioni sono della fetta E.
- **D12 · I valori non nascono con la task, nella 1c.**
  - Consiglio: `createTicket` / `insertTicketRow` non cambiano. Una task
    nasce senza valori e si compila dopo (dettaglio, API). I valori
    iniziali arrivano con `createTask` ricco (fetta E), e lì il passaggio
    sarà nello scrittore unico, come il tipo nella 1a (un evento solo).

## Struttura dei file

- `packages/db/drizzle/0267_custom_field_values.sql` (+ journal con `when`
  più grande dell'ultimo su main), `schema.ts`, `migration-0267.test.ts`.
- `packages/shared/src/schemas/custom-fields.ts`: schemi dei valori, della
  bozza, della patch; `checkCustomFieldValue`. Test accanto.
- `packages/shared/src/schemas/task-view.ts`: `customFields`.
- `apps/server/src/services/custom-field-values.ts`: lettura per pagina
  (`customFieldValuesFor(db, ticketIds)`), `writeCustomFieldValues`,
  `writeCustomFieldDrafts`, `confirmCustomFieldDrafts`,
  `discardCustomFieldDrafts`.
- `apps/server/src/services/task-view.ts` (la query per pagina),
  `task-activity.ts` (il rendering del cambio).
- `apps/server/src/routes/custom-field-values.ts` sotto `/api/tasks`
  (registrata prima di `/:ticketId`, regola delle rotte letterali), azioni
  MCP `tasks.fields.set`, `tasks.fields.confirm`, `tasks.fields.discard`;
  test `custom-field-values.test.ts`.
- `docs/api/*` (`pnpm api:snapshot`, nota in `changes.json`),
  `packages/api-client/src/endpoints/tasks.ts`.
- Desktop: `data/model.ts` (tipo dei valori), `store.ts`, seme MKX (valori e
  una bozza), `data/tasks/customFieldValues.ts` (finto, stessa regola
  condivisa), `backend/real/…` (lettura e scrittura), `queries`, e
  `pages/task/CustomFieldsSection.tsx` nel dettaglio: un blocco per gruppo,
  editor per tipo, «Bozza di Claude» con fonti, Conferma / Scarta, sola
  lettura senza `tickets.edit`; i18n en/it.
- `docs/invariants/custom-fields.md`: la parte dei valori.
- `docs/plans/integrazione-registro-rimandi.md`: «obbligatorio» (D7), i
  valori in `createTask` (D12), il rendering delle bozze nella storia.

## Task

1. **Migrazione e schema.** Tabella `custom_field_values` (id, project_id,
   ticket_id, field_id, `value jsonb`, `updated_by_user_id`, `updated_at`,
   `draft_value jsonb`, `draft_meta jsonb`, `draft_by_user_id`, `draft_at`),
   `UNIQUE (ticket_id, field_id)`, CHECK «almeno uno dei due» e «bozza
   tutta o niente», le due FK composte (D9) con i due `UNIQUE (id,
   project_id)`, il trigger dei webhook (D11), `ADD VALUE
   'custom_field_changed'` da solo. Test della migrazione: FK di un altro
   progetto 23503, cascata della task, CHECK, evento `task.updated` con
   `customFields` quando cambia il confermato e c'è un webhook acceso; niente
   evento senza webhook, né per una bozza scritta o scartata.
2. **Regola condivisa.** `checkCustomFieldValue` coi casi di D2 (un test per
   tipo, l'opzione archiviata già presente che resta, quella nuova che no).
3. **Servizio e rotte.** Scrittura per chiave (D3, D4), bozze (D6), lock
   (D10), storia (D8), vista (D5). Test delle rotte: permessi (un ruolo
   senza `tickets.edit` sul progetto: 403, niente scritto), 404 su una task
   invisibile, tipo cambiato (valori nascosti e tornati), campo archiviato,
   tutto-o-niente, conferma rivalidata, due test di concorrenza, `data` del
   webhook con `customFields`. Parità MCP e `find-actions-probes`.
4. **API pubblica e client.** `pnpm api:snapshot`, nota a mano in
   `changes.json`, endpoint in `@stubwise/api-client` con test.
5. **Desktop.** Finto (stessa regola, seme), vero, sezione del dettaglio,
   i18n, test della sezione (editor per tipo, bozza confermata e scartata,
   sola lettura, errore di rete). Nel giro: `ComingSoon.test.tsx`,
   `integration.test.ts`, `seed.test`, `architecture*.test`, `i18n`.
   `check:compact` sul dettaglio di una fase MKX.
6. **Invariante e rimandi.** `docs/invariants/custom-fields.md` (valori,
   bozza, lock T→G→A→F, FK e spostamento di progetto, webhook),
   registro dei rimandi. CLAUDE.md e deploy-log li scrive 46.

## Review focus

- Un tipo di task cambiato e poi rimesso: i valori tornano, e nel frattempo
  non escono né in vista né nel webhook.
- Un'opzione archiviata fra la bozza e la conferma: la conferma la rifiuta.
- Una patch con una voce sbagliata non scrive le altre.
- Una task che chi guarda non vede: 404, mai i suoi valori (elenco e
  dettaglio passano da `loadTaskViews`).
- L'elenco da 2000 task: una query in più, non una per task.
