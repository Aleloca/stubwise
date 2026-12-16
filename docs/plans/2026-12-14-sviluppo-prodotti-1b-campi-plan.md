# Sviluppo prodotti, fetta 1b · Definizioni dei campi personalizzati — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero.

**Obiettivo.** Un progetto definisce i suoi **gruppi di campi** (es.
«Budget», «Prodotto») e i **campi** di ogni gruppo. Un gruppo si attacca ai
**traguardi** del progetto oppure a un **tipo di task** del progetto (1a). Le
definizioni si gestiscono nelle impostazioni del progetto, si leggono e
scrivono da API e MCP, e girano nel desktop sia sul finto sia sul server vero.

**Fuori dalla 1b:** i valori (1c sulle task, 1d sui traguardi), i tipi
«tabella» e «persona» (1e), il tipo «azienda» (fetta G), i campi nei filtri e
in `createTask` (fetta E), le «istruzioni per Claude» (stanno sul tipo di
task, 4b). La 1b non crea la tabella dei valori. Lascia però lo spazio per lo
stato bozza/confermato della 1c (vedi «Lo spazio per la 1c»).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §B,
«Domande chiuse», «Correzioni dalla revisione contro il codice», «Fetta 1,
divisa», §J (per lo stato dei valori).

**Modello del codice:** la 1a (`docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`,
PR #215), cioè:
- sezione delle impostazioni;
- rotte `config.mcp`, quindi API pubblica e MCP da sole;
- voci del registro;
- finto e vero nel desktop;
- archivio al posto dell'eliminazione;
- FK composte sul progetto.

## Scelte da decidere (D1…D12), con la mia raccomandazione — decise il 14 dic 2026

Decise da 46: tutte come raccomandato. In più:
- D4: un test di concorrenza (due creazioni con la stessa key sullo stesso
  bersaglio: ne passa una, l'altra 409), e nell'invariante «il lock È il
  vincolo».
- D6/D7: gli id di campi e opzioni non si riusano mai (i valori della 1c li
  citeranno), scritto nell'invariante.


- **D1 · Quali tipi di campo si possono definire nella 1b.**
  - Consiglio: i tipi semplici, cioè `text`, `long_text`, `number`,
    `currency`, `date`, `boolean`, `choice`, `multi_choice`, `link`.
  - `person` e `table` arrivano con la 1e, `company` con la G.
  - Nel DB il tipo è `text` con un CHECK, che si allarga per aggiunta (come
    `group_by` nella 1a). Nell'API è un enum: aggiungere un valore è
    additivo.
  - Alternativa: definire già tutti i tipi e accettarne i valori solo dopo.
    La sconsiglio: si mostrerebbe una funzione che non c'è.
- **D2 · A cosa si attacca un gruppo, e quanti gruppi.**
  - Consiglio: `applies_to` può valere `milestone` oppure `task_type` (con
    `task_type_id`). Un bersaglio può avere più gruppi, ordinati (un
    traguardo può avere «Prodotto» e «Date»; una fase uno solo, ma non lo
    imponiamo).
  - Niente gruppi «per tutte le task» né per i tipi neutri (bug,
    funzionalità, attività senza tipo): non chiesti.
- **D3 · Il bersaglio di un gruppo non cambia.**
  - Consiglio: fissato alla creazione. Spostare «Budget» da un tipo a un
    altro lascerebbe i valori della 1c su task del tipo sbagliato; si
    archivia e se ne crea un altro.
- **D4 · Chiave stabile del campo.**
  - Consiglio:
    - `key` = `^[a-z][a-z0-9_]{0,62}$`;
    - proposta dall'etichetta alla creazione (minuscole, `_`), modificabile
      solo lì e **immutabile dopo**: è il nome con cui l'app esterna legge i
      valori;
    - unica fra i campi VIVI dello **stesso bersaglio** (tutti i gruppi di
      quel tipo di task, o dei traguardi). Così su una task le chiavi non si
      scontrano, e due fasi diverse possono avere entrambe `notes`.
  - Alternativa: unica nel progetto. È più rigida e obbliga a `budget_notes`,
    `analysis_notes`…
- **D5 · Il tipo di un campo non cambia.**
  - Consiglio: fissato alla creazione, perché i valori della 1c non si
    convertono. Si possono cambiare:
    - etichetta;
    - obbligatorio;
    - le opzioni di `choice` e `multi_choice`;
    - i decimali di `number`;
    - posizione.
- **D6 · Opzioni delle scelte.**
  - Consiglio: ogni opzione ha un **id stabile** e un'etichetta. Si
    aggiungono, si rinominano, si riordinano e si **archiviano**: un
    archiviato resta sui valori che già lo hanno, come i tipi e i clienti.
  - Mai eliminate: i valori della 1c salvano l'id, non l'etichetta.
  - Al massimo 200 opzioni.
- **D7 · Archiviare, non eliminare** (gruppi e campi).
  - Consiglio: come i tipi di task (D2 e D3 della 1a), nessun DELETE e
    nessun riattiva.
  - Archiviare un gruppo nasconde i suoi campi; i valori della 1c restano.
  - Il nome di un gruppo è unico fra i vivi del bersaglio, senza distinguere
    le maiuscole.
- **D8 · Gruppi di un tipo di task archiviato.**
  - Consiglio: restano come sono (le task che hanno quel tipo li mostrano
    ancora).
  - Non si crea un gruppo nuovo su un tipo archiviato
    (`task_type_archived`).
- **D9 · «Obbligatorio» nella 1b è solo un dato.**
  - Consiglio: si salva e si mostra, ma nessuno lo fa rispettare finché non
    ci sono i valori.
  - Quando vale (alla conferma della bozza? alla chiusura della task?) lo
    decide il piano della 1c, insieme allo stato bozza/confermato.
- **D10 · Valuta e numero.**
  - Consiglio:
    - `currency` ha `config.currency = "EUR"`, l'unico ammesso oggi, con lo
      spazio per altri;
    - `number` ha `config.decimals` da 0 a 4 (predefinito 0);
    - niente minimo e massimo: non chiesti.
- **D11 · Dove si gestiscono nel desktop.**
  - Consiglio: una sezione nuova **«Fields»** («Campi») nelle impostazioni
    del progetto, coi gruppi divisi per bersaglio: prima «Milestones», poi un
    blocco per ogni tipo di task nell'ordine dei tipi.
  - Dentro ogni blocco i gruppi e i loro campi: aggiungi, modifica, riordina
    (Sposta su/giù, come i tipi), archivia.
  - Spostare un campo da un gruppo a un altro: non in v1.
  - Alternativa: i gruppi dentro la sezione «Task types». La sconsiglio
    perché i traguardi non hanno una casa lì.
- **D12 · Eventi e MCP.**
  - Consiglio:
    - nessun evento webhook sulle definizioni (come i tipi, registro dei
      rimandi);
    - nell'MCP bastano le azioni generiche delle rotte (`fieldGroups.*`,
      `fields.*`, con le parità);
    - `list_task_fields` non elenca i gruppi finché non ci sono valori da
      scrivere (1c).

## Lo spazio per la 1c (bozza e confermato)

- La 1b non crea `custom_field_values`. Il piano della 1c la disegna con
  `status` (`draft`/`confirmed`), autore, fonti e chiave `(entità, campo)`.
- La 1b non deve chiudere quella porta, quindi:
  - i campi hanno un `id` uuid stabile, a cui i valori punteranno con una FK;
  - si archiviano senza mai eliminarsi;
  - la definizione non contiene nulla che descriva lo stato di un valore.
- `config` è jsonb validato dal server contro il tipo: un campo nuovo di
  configurazione (es. le colonne della tabella in 1e) è un'aggiunta.

## Forma dei dati

- **`custom_field_groups`**:
  - colonne `id`, `project_id`, `name`, `applies_to`, `task_type_id`,
    `position`, `archived_at`, `created_by_user_id` e le date;
  - CHECK `applies_to in ('milestone','task_type')` e `(applies_to =
    'task_type') = (task_type_id is not null)`;
  - FK composta `(task_type_id, project_id) → project_task_types (id,
    project_id)`;
  - `UNIQUE (id, project_id)`;
  - nome unico fra i vivi dello stesso bersaglio, senza distinguere le
    maiuscole: un indice parziale su `(project_id, applies_to,
    coalesce(task_type_id, '0…'), lower(name))`.
- **`custom_fields`**:
  - colonne `id`, `project_id`, `group_id`, `key`, `label`, `type`,
    `required`, `config jsonb`, `position`, `archived_at`,
    `created_by_user_id` e le date;
  - FK composta `(group_id, project_id) → custom_field_groups (id,
    project_id)`;
  - CHECK sul tipo (D1) e sul formato di `key`;
  - l'unicità della chiave fra i vivi del bersaglio (D4) non è un indice,
    perché il bersaglio sta sul gruppo. La tiene il servizio sotto un lock
    per bersaglio (`pg_advisory_xact_lock`), con un test di concorrenza.
- **`config`**:
  - `choice`/`multi_choice` usano `{ options: [{ id, label, archived }] }`;
  - `number` usa `{ decimals }`;
  - `currency` usa `{ currency: "EUR" }`;
  - gli altri tipi hanno `{}`;
  - lo schema Zod è in `@stubwise/shared`, una sola fonte per server e finto.
- **Registro:**
  - `project.field_group_created`, `_updated`, `_archived`, `_reordered`;
  - `project.field_created`, `_updated`, `_archived`, `_reordered`.
- **Lettura:** `GET /api/projects/:id/fields`
  (`?archived=include`) dà i gruppi coi loro campi nell'ordine, in una sola
  lettura. È quella che userà l'app esterna.

## File

- **DB:**
  - `packages/db/drizzle/0266_custom_fields.sql`;
  - `meta/_journal.json`;
  - `src/schema.ts`;
  - `src/migration-0266.test.ts`.
- **Shared:**
  - `schemas/custom-fields.ts` (tipi, config, vista, corpi);
  - `change-log.ts`;
  - `index.ts`.
- **Server:**
  - `services/custom-fields.ts`;
  - `routes/custom-fields.ts`;
  - `app.ts`;
  - i test delle rotte;
  - le frasi di `find-actions-probes.test.ts`;
  - `api-key-person-registry.test.ts` (l'attore);
  - `pnpm api:snapshot` con la nota.
- **api-client:**
  - `endpoints/custom-fields.ts`;
  - `client.ts`.
- **Desktop:**
  - il modello;
  - `data/projectSettings/customFields.ts` e il suo seme (MKX: un gruppo
    «Brief» sul tipo Brief e uno «Product» sui traguardi);
  - `store.ts`, `index.ts`;
  - `backend/real/customFields.ts`;
  - le query;
  - `routes.ts`, `adminSections.ts`, `integration.ts`, `changeTypes.ts`;
  - `pages/settings/CustomFieldsSettings.tsx` e il suo dialogo;
  - `ProjectSettingsPage.tsx`;
  - i18n;
  - `check-compact.mjs`;
  - i test del giro, compresi `ComingSoon.test.tsx`, `integration.test.ts`
    e il parity dell'i18n.
- **Doc:**
  - `docs/invariants/custom-fields.md`;
  - il registro dei rimandi.

## Task

1. **DB.** Tabelle, vincoli, indici.
   - Test della 0266:
     - un tipo di task di un altro progetto → 23503;
     - `task_type` senza `task_type_id` → 23514;
     - un nome doppio fra i vivi → 23505;
     - un archiviato libera il nome;
     - una chiave non valida → 23514;
     - eliminare il progetto porta via tutto;
     - eliminare il tipo di task (la rete) è vietato se ha gruppi
       (`ON DELETE RESTRICT`: i tipi non si eliminano mai, quindi è solo la
       rete).
2. **Shared.** Gli schemi: `customFieldTypeSchema` (D1), `config` per tipo,
   vista di gruppo e campo, corpi di creazione e PATCH (solo campi
   opzionali), riordino. Test:
   - config valida e non valida per tipo;
   - una vista senza campi nuovi si parsa;
   - `load-isolated`.
3. **Server.** Il servizio e le rotte:
   - `GET …/fields` per i membri;
   - `POST`/`PATCH`/`archive` di gruppi e campi;
   - `PUT …/order` per i gruppi di un bersaglio e per i campi di un gruppo
     (esattamente i vivi, come la 1a);
   - tutto con `project.settings.manage`.

   Le regole:
   - chiave unica per bersaglio sotto lock (D4);
   - tipo e bersaglio immutabili (D3, D5);
   - opzioni con id stabile (D6);
   - niente gruppo su un tipo archiviato (D8).

   Test a due utenti (membro, non membro) più chi gestisce, col serializer
   rigoroso. Mutazioni sulle regole. `api:snapshot`.
4. **api-client.** Il gruppo `customFields`, con i suoi test.
5. **Desktop, finto e vero.** Le funzioni della sezione con le regole del
   server, il seme, il livello vero e i loro test, compresi seme,
   architettura, integrazione e ComingSoon.
6. **Desktop, UI.** La sezione «Fields» (D11):
   - un dialogo per il gruppo (nome);
   - un dialogo per il campo (etichetta, chiave proposta e modificabile solo
     alla creazione, tipo fissato, obbligatorio, opzioni o decimali);
   - riordino e archivio;
   - sola lettura per chi non gestisce;
   - errori di rete e nome vuoto gestiti come nella review della #215.

   Test della pagina; `check:compact` con la rotta nuova.
7. **Doc.** L'invariante (D3, D4, D5, D6, D7 e lo spazio per la 1c) e i
   rimandi:
   - eventi delle definizioni;
   - MCP `list_task_fields`;
   - spostare un campo fra gruppi;
   - «obbligatorio» fatto rispettare.

## Cosa può mordere

1. **Chiave unica senza indice** (D4): due creazioni concorrenti sullo stesso
   bersaglio. Il lock per bersaglio, con un test che lancia N creazioni
   insieme.
2. **Opzioni riscritte da una pagina vecchia**: la PATCH dei campi `choice`
   manda l'elenco intero delle opzioni. Un'opzione omessa si archivia, non
   si perde, e un id sconosciuto è 400.
3. **Un gruppo sui traguardi e uno su un tipo con lo stesso nome**: sono
   bersagli diversi, quindi ammessi.
4. **Il numero della migrazione** (0266): si rinumera se main ne prende
   un'altra prima del merge.
