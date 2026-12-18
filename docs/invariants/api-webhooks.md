# Webhook delle chiavi API (7 dic 2026)

Fetta 3 di «API pubbliche» (design
`docs/plans/2026-12-07-api-pubbliche-design.md`, piano
`docs/plans/2026-12-07-api-pubbliche-piano-3-webhook.md`). Migrazioni
`packages/db/drizzle/0260_api_key_webhooks.sql` e `0261`, servizio
`apps/server/src/services/api-key-webhooks.ts`, consegna
`apps/worker/src/key-webhooks/`, client anti-SSRF
`packages/notifications/src/net/`. Chiavi: `docs/invariants/api-keys.md`.

## Gli eventi sui dati nascono nei trigger di `data_events`, e solo lì

- `data_events` è un'outbox SORELLA di `automation_events`, scritta SOLO da
  `data_publish_event` nei trigger di task, richieste, commenti, pagine Docs
  (e cambio di generazione), documenti di prodotto, rilasci e note di
  rilascio. Nessun percorso di scrittura la salta, perché nessuno la scrive a
  mano.
- Un evento nasce solo quando cambia un campo PUBBLICO: la lista sta in UNA
  funzione per tabella, coi nomi dell'API in `changes`. **Un campo pubblico
  nuovo di task o richiesta va aggiunto alla lista del trigger**, o i suoi
  cambi non escono.
- Senza un webhook acceso che vuole il tipo, la funzione non scrive niente:
  un'istanza senza webhook non accumula righe, e un webhook acceso dopo non
  riceve il passato.

- **Una task nata coi suoi valori fa UN evento, `task.created`** (Sviluppo prodotti, fetta 4.1,
  0272): i valori dei campi scritti nella transazione che crea la task (il
  «crea task» delle automazioni) non fanno un `task.updated` in più, perché il
  `data` del `task.created` si costruisce all'invio e li porta già. Quindi
  **un webhook iscritto solo a `task.updated` non riceve i valori iniziali**:
  chi li vuole si iscrive anche a `task.created`. È voluto (un evento per
  fatto, D6 del piano), non un buco.

- **Sviluppo prodotti, fetta 7 (0278): traguardi, legami, decisioni, aziende.**
  Trigger su `milestones` (`milestone.*`, la fotografia `{ id, projectId,
  name }` alla cancellazione), sul ramo dei traguardi dei valori dei campi e su
  `drive_folder_links.milestone_id` (`milestone.updated` con `customFields` e
  `driveFolder`), su `ticket_links` (`task.updated` `["links"]` a OGNUNA delle
  due task, col progetto della task), su `decision_requests`
  (`decision_request.created/answered/withdrawn`, col progetto della task),
  `project_decisions` (`decision.recorded/updated`) e `project_clients`
  (`company.created/updated/archived`; `company.*` = `clients`/`clientId`
  dell'API). Le liste dei campi pubblici stanno nelle funzioni della 0278.
  **Nessun evento** per i contatti delle aziende (li vede solo chi gestisce:
  D-T8), per il `blockedBy` derivato (si ricalcola da `links` e stati: D-T4),
  per le righe figlie di un traguardo eliminato (basta `milestone.deleted`) e
  per una task che non c'è più (cascata).
- **Un evento per oggetto e transazione** (`data_publish_coalesced`): un
  `X.updated` nella transazione della creazione dello stesso oggetto non si
  scrive (la creazione è `X.created`, per il registro `decision.recorded`), due
  `X.updated` uniscono i `changes`. **Vale fra tipi diversi**, come per i
  `customFields` delle task dalla 0272: un webhook iscritto SOLO agli
  `*.updated` non riceve le modifiche fatte nella transazione che crea
  l'oggetto. Chi vuole le modifiche si iscrive anche alle creazioni (la guida
  lo dice). I legami usano trigger PER
  ISTRUZIONE: N legami su K task distinte in una transazione fanno al più K
  eventi (500 legami su 50 task: 50; il «crea task» delle automazioni con 9
  fasi e 5 blocchi: solo i 9 `task.created`). Fra transazioni diverse unisce
  lo smistamento, come prima.
- **Una rotta di resa per tipo, pubblica e con lo schema**: `GET
  /api/milestones/:id`, `GET /api/decisions/:id` (filtrata come l'elenco: una
  richiesta di una task che la chiave non vede è `skipped` `not_visible`),
  `GET /api/projects/:projectId/decisions/:decisionId`, `GET
  /api/projects/:projectId/clients/:clientId` (i contatti solo a chi gestisce).
  Le app OAuth non hanno webhook: l'app esterna ne riceve con una chiave di
  sola lettura (P1, maintainer, 18 dic 2026).
- **I segnaposto delle persone (`hidden-N`) valgono dentro UNA risposta**: ogni
  resa di un webhook e ogni pagina della lettura in blocco ricominciano da
  `hidden-1`. Non sono un'identità; la guida dice di non salvarli né
  confrontarli. Segnaposto stabili: rimando.
- **Limite noto**: le richieste di decisione cancellate in cascata dalla
  cancellazione VERA di un utente (a cui erano rivolte) non fanno evento. Gli
  utenti si disattivano, non si cancellano.

## La GUC `stubwise.data_events` la usano solo migrazioni e backfill

- `stubwise.data_events = 'off'` spegne la pubblicazione. Uno scrittore di
  massa dell'app (gli spostamenti di stato, le chiusure) è il gesto di
  qualcuno, e una dashboard vuole saperlo: non la usa.
- **Spegnere le automazioni (`stubwise.automation_events`) NON spegne questi
  eventi.** `automation-triggers-bypass.test.ts` pretende la GUC solo in
  `packages/db/drizzle/`.

## `data` si costruisce all'invio, passando dal server come la chiave

- Il worker chiede la rotta GET pubblica dell'oggetto al server col token di
  RESA (`stw_whr_…`, HMAC da `ENCRYPTION_KEY`, 60 secondi), che il server
  accetta solo sulle GET di `WEBHOOK_RENDER_ROUTES` e che agisce come la
  chiave (stessi permessi, stessa superficie pubblica, fuori dal suo tetto).
  Così `data` ha la forma della GET per costruzione. **Mai una copia del
  loader nel worker.**
- Le cancellazioni e il ping portano la fotografia scritta dal trigger: all'invio
  la riga non c'è più.

## Il filtro dei permessi si rivaluta a ogni tentativo

- Lo smistamento crea una consegna per ogni webhook acceso col tipo, la cui
  chiave è viva e copre il progetto; i PERMESSI si guardano all'invio, a ogni
  tentativo (`projectPermissionsOfUser` dell'utente di servizio, e il
  `readPermission` del tipo). Una chiave ristretta, revocata o scaduta dopo
  l'evento non riceve più: la consegna è `skipped`.
- Il server che non risponde alla resa non è un fallimento del destinatario:
  nessun contatore, il tentativo non conta.

## Segreto e URL mai in log, registro, MCP; nessun redirect seguito

- Il segreto (`whsec_…`) è cifrato a riposo ed esce una volta, dalla
  creazione e dalla rigenerazione, con la riconferma. Il registro delle
  modifiche dice l'HOST, mai l'URL; l'MCP nasconde l'URL (`redact`); la card
  «webhook spento» porta l'host. `last_error` è un codice breve, mai il corpo
  della risposta.
- L'invio passa da `postPublicHttps`: `https` sulla 443, DNS risolto dal
  worker e solo su indirizzi pubblici, connessione all'IP controllato, un
  `3xx` è un errore. Lo stesso client lo usano i webhook in uscita d'istanza
  e il proxy delle immagini della posta.

## Almeno una volta, in qualunque ordine; lo spegnimento è automatico

- Chi riceve deduplica su `id` (l'evento); l'ordine non è garantito. Un
  `*.updated` con già una consegna mai tentata per lo stesso oggetto non ne
  crea un'altra: ne unisce i `changes`.
- Tentativi: uno subito e sette alle distanze di `WEBHOOK_RETRY_DELAYS_MS`
  (≈ 23 h 36′), poi `failed`; un 410 è `failed` subito. Dieci fallimenti di
  fila e nessun 2xx da 24 ore spengono il webhook, con una card a chi l'ha
  configurato. Consegne tenute 30 giorni, eventi smistati 7.
