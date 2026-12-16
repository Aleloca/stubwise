# Clienti di progetto (4 dic 2026)

Fetta 2 di clienti e cartelle del Drive (design
`docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`, piano
`docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-2-clienti.md`).
Migrazione `packages/db/drizzle/0258_project_clients.sql`, servizio
`apps/server/src/services/project-clients.ts`, rotte
`apps/server/src/routes/project-clients.ts`, test
`apps/server/src/routes/project-clients.test.ts`.

## Le aziende del progetto: i clienti coi ruoli (Sviluppo prodotti, fetta 3, 15 dic 2026)

Piano `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md` (D1–D13, approvate da 46),
migrazione `packages/db/drizzle/0271_project_company_roles.sql`. Tutto quello
che segue sui «clienti» vale per le AZIENDE: la tabella, le rotte
(`/clients`), le azioni MCP (`clients.*`), `clientId` e `clientIds` restano coi
nomi di prima (l'API pubblica non si rinomina); nella UI si dice «Aziende».

- **I ruoli**: `project_clients.roles`, `client` | `supplier` | `partner`,
  almeno uno, senza doppioni (CHECK con `stubwise_company_roles_valid`),
  salvati in ORDINE CANONICO (cliente, fornitore, partner:
  `canonicalCompanyRoles`, `@stubwise/shared`). Le righe di prima sono
  `{client}` dal default. Creazione: `roles` facoltativo (`["client"]`);
  PATCH: l'insieme intero, non vuoto; un doppione è 400 `invalid_roles`.
  Nel registro (`project.client_created`/`_updated`) i ruoli vanno come
  elenco separato da virgole (`roles`, `rolesBefore`, `rolesAfter`), uguale
  nel finto.
- **La cartella nasce sotto la radice del PRIMO ruolo** in ordine canonico
  («Clienti», «Fornitori», «Partner»: `COMPANY_ROLE_FOLDER_NAMES`), cercata
  senza maiuscole e creata se manca, sotto il lock del Drive. **Cambiare i
  ruoli dopo NON la sposta**: chi lavora nel Drive può averla già
  organizzata. Il rinomina dell'azienda continua a rinominarla.
- **Su task e richieste** ci va un'azienda viva dello stesso progetto, di
  QUALUNQUE ruolo. Il riferimento (`clientRefSchema`) porta `roles`
  (`.default(["client"])`: un server di prima ha solo clienti).
- **Il filtro per ruolo**: `clientRoles` (le task la cui azienda ha almeno uno
  dei ruoli, anche se archiviata), in AND con `clientIds`, su `GET /api/tasks`,
  `GET /api/tasks/stalled` e nei filtri salvati, dove NON è una restrizione:
  un fornitore aggiunto dopo entra. La stessa regola nel finto
  (`matches`, `clientRolesOf` del contesto).
- **Togliere un ruolo non tocca i valori** che lo usano (i campi «azienda»
  limitati a quel ruolo: `docs/invariants/custom-fields.md`, «Azienda»).
- **L'azienda entra nell'INSERT di `createTicket`** (`insertTicketRow`,
  campo `clientId`), come il tipo: `task.created` la porta già, senza un
  `task.updated` subito dopo.

## Un cliente di progetto non è il committente

- `project_clients` sono le aziende per cui il team lavora DENTRO un
  progetto (più clienti per progetto, ciascuno con la sua cartella nel
  Drive). Il committente del progetto (`projects.client_name`, il template
  «client») è un'altra cosa: nessuna migrazione e nessun legame fra i due
  (decisione del maintainer). Nemmeno le colonne `client_id` di idempotenza
  (`product_comments`, `widget_messages`) né i `client-links` delle
  automazioni c'entrano: nel codice nuovo si dice `projectClient`,
  `ProjectClient`, `clientRef`.
- Nessuna anagrafica globale: un cliente esiste in un progetto solo.

## I contatti: normalizzati in UN posto, e i domini pubblici si rifiutano

- Email e domini si normalizzano con `normalizeClientContact`
  (`packages/shared/src/client-contact.ts`), letta dal server e dal livello
  finto del desktop: trim, minuscolo; un dominio senza `@` iniziale, senza
  schema, porta o percorso. Il CHECK `project_client_contacts_value_chk`
  tiene il minuscolo senza spazi anche nel DB.
- **Un dominio PUBBLICO si rifiuta** (`public_domain`, elenco chiuso
  `PUBLIC_EMAIL_DOMAINS`): oggi i contatti sono solo anagrafica, ma sono
  pensati per riconoscere la posta di un cliente, e un dominio come
  `gmail.com` attribuirebbe a quel cliente la posta di chiunque. Un'EMAIL su
  un dominio pubblico invece è ammessa: è una persona sola.
- Chi aggiunge un elenco di domini o un altro punto che normalizza un
  contatto passa da quella funzione: due regole di normalizzazione sono due
  risposte diverse alla stessa domanda.

## I contatti li vede solo chi gestisce il progetto, e non entrano nel registro

- L'elenco dei clienti lo legge ogni membro (serve al campo «Cliente» di task
  e richieste); i CONTATTI solo chi ha `project.settings.manage`, perché sono
  dati di persone esterne al team: per gli altri `contacts` è `null`. Lo
  decide il server coi permessi della rotta; il client lo legge.
- Ogni scrittura della sezione lascia una voce nel registro delle modifiche
  (`project.client_*`), ma il VALORE di un contatto non entra mai: la voce di
  un contatto porta solo il tipo (`params.contactKind`), perché il registro
  lo legge anche chi non vede i contatti. Un test lo verifica cercando il
  valore in tutte le voci del progetto.
- Scrivere vuole `project.settings.manage` (nessun permesso
  `clients.manage`: scelta del piano). Un cliente di un altro progetto
  nell'URL risponde 404, come uno che non esiste.

## La cartella del cliente nasce col cliente, e lo segue

- Creare un cliente crea la sua cartella sotto «Clienti» (riusata se esiste
  viva alla radice, senza maiuscole) nella STESSA transazione, sotto il lock
  del Drive del progetto (`stubwise-drive:<projectId>`): creazioni
  concorrenti passano tutte, con una sola «Clienti». La cartella nasce
  prima del cliente (`root_folder_id` è NOT NULL) e prende il segno
  `client_id` subito dopo. Se il nome è preso fra le sorelle prende «(2)»:
  è l'unico caso in cui una cartella sceglie il nome da sola.
- Rinominare il cliente rinomina la sua cartella, nella stessa transazione,
  anche se le era stato dato un nome a mano, con «(2)» se preso (decisione
  del maintainer del 4 dic 2026).
- Archiviare il cliente non tocca la cartella né i contatti; il cliente
  sparisce dalle scelte. Niente «riattiva» in v1 (registro dei rimandi).

## Il cliente su task e richieste: solo dello stesso progetto

- Su una task (nuova, patch, azione di massa) o una richiesta si mette solo
  un cliente VIVO dello STESSO progetto: altrimenti 400 `invalid_client` e
  nulla scritto. Rimandare il cliente che la voce ha già, anche se nel
  frattempo archiviato, non è un cambio e non si rivalida. Un cliente
  archiviato resta sulle voci che già lo avevano (`client.archived`).
- La FK COMPOSTA `(client_id, project_id) → project_clients (id,
  project_id)` lo impone anche nel DB (23503), con `ON DELETE SET NULL
  (client_id)`: cancellare un cliente azzera solo l'etichetta.
- **Oggi nessun percorso sposta una task o una richiesta di progetto.** Chi
  lo aggiunge azzera `client_id` nello STESSO UPDATE che cambia
  `project_id`: senza, la FK composta lo rifiuta con un 23503 (decisione di
  46 del 4 dic 2026, niente trigger).
- Nei filtri salvati `clientIds` è una restrizione come i traguardi: un
  cliente di un progetto che chi legge non vede non esce in lettura e torna
  in esecuzione con `savedFilterId` (`task-filters.ts`).
- Sulle richieste il cliente si cambia anche su una trasformata o
  archiviata, come il titolo: è un'etichetta interna.
- **Una richiesta trasformata in task le passa il cliente, se è ancora
  vivo** (decisione del maintainer del 5 dic 2026): archiviato, la task nasce
  senza cliente; un `clientId` esplicito nella creazione, anche `null`,
  vince e passa dalla validazione di sempre. La regola sta in UN posto,
  `inheritedClientOfRequest` (`services/project-client-refs.ts`), e la usano
  tutte le strade che convertono: `createTask` con `requestId` e
  `convertBacklogItem` (rotta `/api/backlog/:id/convert`, quindi anche MCP
  `convert_backlog_to_ticket` e la proposta del polso accettata). Chi
  aggiunge una strada nuova passa da lì. Il modulo è una FOGLIA che importa
  solo il DB: `task-writes.ts` sta nel perimetro del catalogo delle azioni di
  Claude, e `project-clients.ts` ci porterebbe il Drive e lo storage
  (`claude-actions-effects.test.ts`, «sul sorgente»).
