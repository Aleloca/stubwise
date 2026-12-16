# Sviluppo prodotti, fetta 3 · Aziende del progetto con ruoli e campo «azienda» — piano

> **Per chi esegue:** si lavora task per task. Ogni correzione parte da un
> test rosso o da una mutazione rossa. I test si lanciano per file, a pochi
> file per volta, con `--no-file-parallelism` e i percorsi scritti per esteso;
> dopo una modifica si lancia il file intero. I test del server girano con
> `STUBWISE_STRICT_RESPONSES=1`.

**Obiettivo.**

- I **clienti di progetto** diventano **aziende del progetto**: la stessa
  tabella (`project_clients`) più i **ruoli** (cliente, fornitore, partner;
  almeno uno, anche più di uno). Le aziende che ci sono oggi diventano
  «cliente».
- La **cartella nel Drive** nasce sotto la radice del primo ruolo:
  «Clienti», «Fornitori» o «Partner».
- Il campo sulle task e sulle richieste resta (etichetta e filtro), mostra il
  ruolo e si filtra per ruolo.
- Un **tipo di campo personalizzato «azienda»** (`company`), anche come
  colonna di una tabella, che può limitarsi a un ruolo.
- Nella UI «Clienti» diventa «Aziende», col ruolo accanto al nome.

**Fuori dalla 3:**

- le aziende nelle automazioni (filtri e `createTask`, fetta E);
- l'anagrafica globale delle aziende fra progetti (non è un obiettivo: un'azienda
  vive in un progetto, come oggi);
- l'app mobile (un utente solo, verrà rifatta);
- l'accesso delle aziende a Stubwise (anti-obiettivo, registro «Portale
  clienti»).

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §G,
decisione 11 del maintainer, «Domande chiuse» («Aziende» nella UI, l'API
pubblica resta `client`/`clientId») e «Correzioni dalla revisione». Regole di
partenza: `docs/invariants/project-clients.md` e
`docs/invariants/custom-fields.md`. Dal registro dei rimandi entrano qui due
voci della fetta 1a dello sviluppo prodotti e una della 1b (vedi D12).

## Cosa c'è oggi, letto nel codice

- **Le aziende** sono `project_clients` (0258): nome unico fra le vive del
  progetto (`lower(name)`), responsabile, cartella radice NOT NULL, archivio
  senza «riattiva», contatti (email e domini) visibili solo a chi ha
  `project.settings.manage`.
  - Servizio `apps/server/src/services/project-clients.ts`, rotte
    `routes/project-clients.ts` (`clients.list|create|update|archive|
    addContact|removeContact`, pubbliche nell'API).
  - La cartella nasce sotto «Clienti» (`CLIENTS_FOLDER_NAME`), cercata senza
    maiuscole alla radice, sotto il lock del Drive; il rinomina segue il nome.
- **Il campo sulle task e sulle richieste** è `client_id`, con la FK composta
  sul progetto. La vista porta `client: { id, name, archived }`
  (`clientRefSchema`). Il filtro è `clientIds` (anche nei filtri salvati, come
  restrizione). I webhook portano `client` fra i campi pubblici. L'MCP mostra
  «cliente: …» e i clienti in `list_task_fields`.
- **I campi personalizzati** (1b–1e): tipi chiusi da un CHECK
  (`custom_fields_type_chk`, 0269) e da `CUSTOM_FIELD_TYPES`; ogni tipo ha le
  sue chiavi di `config` (`checkCustomFieldConfig`); i valori passano da
  `checkCustomFieldValue`, che per `person` chiede al chiamante di verificare
  gli id NUOVI (`personIds`) e non riverifica quelli che c'erano. Le colonne
  di una tabella hanno i tipi di `CUSTOM_COLUMN_TYPES`.
- **Nel desktop:** Impostazioni → «Clients» (`ClientsSettings.tsx`), il campo
  nel dettaglio della task (`TaskHeader.tsx`), il filtro (`FilterBar.tsx`,
  `domain/filters.ts`), il finto in `data/projectSettings/clients.ts` e
  `clientRefs.ts`, il vero in `data/backend/real/projectClients.ts`; i campi
  personalizzati in `CustomFieldsSection.tsx` e `TableField.tsx`.

## Scelte da decidere (D1…D13), con la mia raccomandazione

**D1 · Come si salvano i ruoli.** *Proposta:* una colonna
`project_clients.roles text[] NOT NULL DEFAULT '{client}'`, con un CHECK che
ammette solo `client`, `supplier`, `partner`, almeno uno e senza doppioni (una
funzione SQL `IMMUTABLE`, perché un CHECK non può avere una sottoquery). Il
server salva i ruoli in ORDINE CANONICO (cliente, fornitore, partner): due
scritture con lo stesso insieme danno la stessa riga.
- *Alternativa:* tre booleani con un CHECK «almeno uno». Sono più semplici da
  filtrare in SQL, ma un ruolo nuovo vorrebbe una colonna e una migrazione per
  ogni lettore.
- I codici sul filo sono in inglese (`client`, `supplier`, `partner`), come il
  resto dell'API; la UI dice «Cliente», «Fornitore», «Partner».

**D2 · Gli esistenti.** *Proposta:* la migrazione 0271 aggiunge la colonna col
default `{client}`: ogni riga di oggi diventa «cliente» senza un UPDATE a
parte. Additiva e rapida (un default costante non riscrive la tabella).

**D3 · Il «primo ruolo» e la cartella.** *Proposta:*
- il primo ruolo è il primo nell'ordine canonico (cliente, poi fornitore, poi
  partner), non l'ordine in cui la persona li ha spuntati: un fornitore e
  partner nasce sotto «Fornitori»;
- le radici sono «Clienti», «Fornitori», «Partner», cercate senza maiuscole
  alla radice e create se mancano, sotto il lock del Drive (la stessa
  funzione di oggi, generalizzata per ruolo);
- **cambiare i ruoli dopo NON sposta la cartella**: chi lavora nel Drive può
  averla già organizzata, e spostarla cambierebbe i percorsi sotto i piedi
  delle persone. Il rinomina dell'azienda continua a rinominarla.

**D4 · Cambiare i ruoli.** *Proposta:*
- `roles` facoltativo nella creazione (assente = `["client"]`, come oggi) e
  nella PATCH (l'insieme intero, non vuoto: 400 `invalid_roles`);
- una voce nel registro delle modifiche (`project.client_updated`, coi ruoli
  di prima e di dopo nei `params`);
- togliere un ruolo NON tocca i valori che già lo usano: un campo «azienda»
  limitato ai fornitori che contiene un'azienda che non è più fornitore la
  tiene (come un'azienda archiviata o una persona disattivata, D1 della 1e:
  il valore che c'era non si riverifica).

**D5 · Il campo sulle task e sulle richieste.** *Proposta:*
- resta `clientId`, e ci va un'azienda viva dello stesso progetto **di
  qualunque ruolo** (il design dice «il campo resta»; limitarlo ai clienti
  romperebbe le voci di oggi solo per un nome);
- l'etichetta diventa «Azienda»; il selettore mostra il ruolo accanto al nome
  e raggruppa per ruolo;
- `clientRefSchema` guadagna `roles` (additivo, `.default(["client"])`: un
  server vecchio ha solo clienti, quindi il default dice il vero).

**D6 · «Filtrabile per ruolo».** *Proposta:* un criterio nuovo dei filtri
delle task, `clientRoles` (le task la cui azienda ha almeno uno dei ruoli),
in `GET /api/tasks`, nei filtri salvati e nella barra dei filtri del desktop.
- Resta `clientIds` per le aziende una per una.
- Nei filtri salvati `clientRoles` non è una restrizione (i ruoli non sono
  dati di un progetto, come gli stati di famiglia).
- *Alternativa più piccola:* niente criterio nuovo; nella barra dei filtri le
  aziende raggruppate per ruolo, con «tutti i fornitori» che spunta
  `clientIds` uno per uno. Costa meno, ma un fornitore aggiunto dopo non entra
  in un filtro salvato.

**D7 · Il tipo di campo «azienda».** *Proposta:*
- `company` entra in `CUSTOM_FIELD_TYPES` e in `CUSTOM_COLUMN_TYPES` (anche
  colonna di tabella: il foglio del budget di un prodotto ha un fornitore per riga);
  il CHECK `custom_fields_type_chk` si allarga nella stessa 0271;
- `config.role` facoltativo (`client` | `supplier` | `partner`): il campo
  accetta solo le aziende con quel ruolo; senza, tutte;
- il ruolo del campo si cambia (non è il tipo, che resta fisso): i valori che
  c'erano restano, come in D4;
- il valore è l'id dell'azienda (uuid), come per la persona.

**D8 · Chi verifica un'azienda in un valore.** *Proposta:* come le persone
della 1e (D1 della 1e). `checkCustomFieldValue` restituisce anche
`companyIds`, gli id NUOVI rispetto al valore di prima (un campo o le celle di
una colonna `company`); il server li verifica nel DB: vive, dello stesso
progetto della task o del traguardo, col ruolo del campo o della colonna. Un id
che non passa è 400 `invalid_value`, e non si scrive nulla. Lo stesso nel
finto. Un'azienda già presente nel valore non si riverifica.

**D9 · Chi legge un valore «azienda».** *Proposta:* nessuna maschera. L'elenco
delle aziende (senza contatti) lo legge ogni membro del progetto, e i valori
li legge chi vede la task o il traguardo, cioè membri del progetto: chi vede
il valore vede già il nome. La vista porta l'id; il nome lo risolve chi legge
dall'elenco delle aziende (come le persone dall'elenco delle persone). La
storia dei campi mostra il nome; il webhook manda l'id.

**D10 · Nomi nel codice e nell'API.** *Proposta:*
- restano tabella, rotte (`/api/projects/:id/clients`), azioni MCP
  (`clients.*`), `clientId` e `clientIds`, come deciso nelle «Domande
  chiuse»: rinominare è un cambio non additivo per l'API pubblica;
- il tipo di campo nuovo si chiama `company` (è il nome di prodotto da qui in
  avanti);
- le descrizioni delle azioni MCP, `list_task_fields` e la skill dicono
  «aziende (cliente, fornitore, partner)»; il plugin vuole il suo changeset;
- `changes.json`: `roles` nelle risposte e nei corpi dei clienti, `roles` nel
  riferimento sulla task e sulla richiesta, `clientRoles` fra i filtri, il
  tipo `company` e `config.role` fra i campi. Tutto additivo.

**D11 · Permessi.** *Proposta:* nessun permesso nuovo. Scrivere le aziende
resta `project.settings.manage`; scrivere un valore «azienda» resta il
permesso di scrivere i campi della task o del traguardo.

**D12 · I rimandi che si chiudono qui.** *Proposta:* tre voci del registro,
piccole e dentro il perimetro:
- (1a) `ClientsSettings` bloccato su un 5xx o con la rete giù: il dialogo con
  `try/finally` e il messaggio, come sui tipi;
- (1a) il cliente scritto con un UPDATE dopo `createTicket`
  (`task-writes.ts:309`): entra nell'INSERT, così `task.created` lo porta
  subito (serve alle automazioni della fetta E, che filtreranno sulle
  aziende);
- (1b) «Tipi `person`, `table`, `company`»: si chiude con `company`.

Restano aperte, e le richiamo nel registro: maiuscole fuori dall'ASCII nei
nomi, la validazione fuori dalla transazione, riattivare un'azienda
archiviata.

**D13 · Rollback.** *Proposta:*
- il server di prima ignora la colonna `roles` (ha un default) e crea aziende
  «cliente»: scendere è sicuro **finché non esistono campi `company`**. Il
  server della 1e/2 non conosce il tipo e fallirebbe la lettura dei campi.
  Prima di scendere si tolgono i campi `company` (e le colonne `company` delle
  tabelle), coi loro valori: la query va nella voce del deploy-log;
- le cartelle «Fornitori» e «Partner» restano cartelle normali;
- l'ordine del rilascio: server (migrazione), poi caddy. Il worker resta
  com'è: né lui né `@stubwise/notifications` leggono aziende o campi
  personalizzati (verificato con un grep); i dati dei webhook li costruisce il
  server.

## Task

1. **DB (0271).** La colonna `roles` col CHECK e la funzione, il CHECK dei
   tipi di campo allargato a `company`, `schema.ts`.
   - `migration-0271.test.ts`: righe vecchie a `{client}`, un ruolo ignoto,
     l'insieme vuoto e un doppione rifiutati, il tipo `company` accettato.
   - Il `when` del journal più grande dell'ultimo su main.
2. **Shared.**
   - `projectClientRoleSchema`, `roles` negli schemi dell'azienda, della
     creazione e della PATCH, e in `clientRefSchema`.
   - `clientRoles` nei criteri dei filtri.
   - `company` nei tipi di campo e di colonna, `config.role` in
     `checkCustomFieldConfig`, `companyIds` in `checkCustomFieldValue`.
   - Test con le risposte SENZA i campi nuovi (regola dei cambi additivi).
3. **Server: aziende.**
   - Ruoli nella creazione e nella PATCH, ordine canonico, `invalid_roles`.
   - Le radici per ruolo, la cartella sotto il primo ruolo.
   - Il registro coi ruoli.
   - `roles` nell'elenco e nel riferimento della task e della richiesta.
   - Il cliente nell'INSERT di `createTicket` (D12).
   - Test in `project-clients.test.ts`, compreso «cambiare i ruoli non sposta
     la cartella».
4. **Server: filtro e campo.**
   - `clientRoles` in `task-filters.ts` e nei filtri salvati.
   - La verifica delle aziende nei valori (task e traguardi, campi e colonne),
     col ruolo del campo.
   - La storia col nome.
   - `changes.json`, `api:snapshot`, la parità MCP.
5. **MCP e plugin.** Le parole delle azioni e di `list_task_fields`, la skill,
   il changeset di `@stubwise/claude-plugin` e `@stubwise/mcp`.
6. **Desktop.**
   - Modello, finto, vero e seme: una o due aziende fornitore e partner in
     MKX, un campo `company` limitato ai fornitori su un gruppo.
   - Impostazioni → «Aziende»: ruoli nell'elenco, nel dialogo di creazione e
     di modifica, e il dialogo che non resta bloccato (D12).
   - Il campo «Azienda» nel dettaglio, nella lista e nella board, col ruolo;
     il selettore raggruppato per ruolo.
   - Il filtro per ruolo.
   - L'editor del campo e della colonna «azienda» (selettore, con l'azienda
     archiviata marcata); la definizione col ruolo nelle impostazioni dei
     campi.
   - i18n en/it, `check:compact` sulle schermate toccate.
7. **Docs.** `project-clients.md` (ruoli, cartella, cosa non si sposta),
   `custom-fields.md` (il tipo `company`), il registro dei rimandi. Il
   deploy-log e CLAUDE.md li scrivi tu.
8. **PR**, coi giri: file toccati interi, seed, architecture*, i18n,
   ComingSoon e integration sul desktop; lint e typecheck completi;
   `api:check`; `check:compact`.

## Review focus

- Un'azienda di un altro progetto, o archiviata, o col ruolo sbagliato, che
  entra in un campo «azienda» da una porta (PATCH dei campi, bozza, tabella,
  traguardo).
- Un valore che c'era e che una scrittura nuova rifiuta solo perché l'azienda
  nel frattempo ha perso il ruolo o è archiviata.
- Due creazioni concorrenti di un fornitore e di un partner che fanno due
  «Fornitori».
- Un client vecchio (o un server vecchio) che riceve o non riceve `roles`.
- Il valore di un contatto che entra nel registro coi ruoli.
