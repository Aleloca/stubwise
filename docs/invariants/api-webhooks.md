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
