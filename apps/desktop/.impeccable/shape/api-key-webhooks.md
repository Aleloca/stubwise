# Shape — I webhook delle chiavi API (API pubbliche, fetta 3, 7 dic 2026)

Design: `docs/plans/2026-12-07-api-pubbliche-design.md` («Webhook delle
chiavi»). Piano: `docs/plans/2026-12-07-api-pubbliche-piano-3-webhook.md`,
Task 10 (e la «Riconciliazione con la fetta 1»). Modello visivo: Outgoing
webhooks (`WebhooksPage.tsx`) e le chiavi API (`api-keys.md`).

## 1. Lavoro e pubblico

Chi integra Stubwise riceve gli eventi della chiave sul suo server, appena
succedono, firmati col segreto del webhook: solo i progetti e i dati che la
chiave può leggere. I webhook li gestisce chi gestisce la chiave su TUTTO il
perimetro; chi la vede in sola lettura non vede la sezione.

## 2. Dove sta

- **La pagina della chiave**, nuova (la fetta 1 creava e modificava in un
  dialogo): il nome della chiave è un link nell'elenco. Due rotte, la stessa
  pagina: `/admin/api-keys/<id>` (Amministrazione, `api_keys.manage`) e
  `/p/<CODE>/settings/api-keys/<id>` (Progetto → Settings, chi gestisce le
  impostazioni del progetto: un Project Lead non entra nell'Amministrazione).
  In testa il riassunto della chiave (perimetro, ruoli, tetto, ultimo uso,
  scadenza, chi l'ha creata), «Revoked» o «View only» se lo è.
- **La sezione «Webhooks»** sotto il riassunto: h2, l'intro, **New webhook**
  (primario). Righe con filetto: nome (link), lo stato («On», «Off», «Off
  after errors» in `warning`), il numero di eventi, l'host sotto.
- **La pagina del webhook** (`…/webhooks/<id>`): il ritorno alla chiave, lo
  stato con **Turn off** / **Turn back on**, il modulo, il segreto, la prova
  e l'eliminazione, lo storico delle consegne.

## 3. Nuovo webhook (dialogo)

Nome (80), URL («https:// sulla porta 443; mai i reindirizzamenti»), gli
eventi a gruppi (Task, Richieste, Commenti, Docs, Rilasci) con la casella
del gruppo per «tutti» e i tipi in monospazio (`task.created`): il ping non
si sceglie. **Create webhook** chiede la riconferma, poi il segreto nello
stesso dialogo (`SecretOnce`, il suo avviso solo) e come usarlo
(`x-stubwise-signature`). «Done» lo chiude per sempre.

## 4. La pagina del webhook

- Spento dopo 24 ore di errori: «Turned off after 24 hours of errors.» in
  `warning` e **Turn back on** (primario), che azzera i fallimenti.
- Il modulo: nome, URL, eventi; **Save** manda solo ciò che cambia; un URL
  nuovo chiede la riconferma. Un webhook con eventi che l'app non conosce
  (un server più nuovo) tiene gli eventi in sola lettura, col perché.
- Il segreto: «Secret set on …», **Regenerate secret** (conferma, pieno di
  pericolo; riconferma; il nuovo una volta).
- **Send a test** (spento se il webhook è spento): un ping in coda.
  **Delete** con conferma: se ne va anche lo storico.

## 5. Le consegne

Dalla più recente, con «Show» (All, Failed, Sent, Pending, Skipped). Per
riga: il tipo d'evento in monospazio, lo stato («Failed» in `critical`),
«resent» se lo è, la data; sotto il codice HTTP, la durata, i tentativi, il
motivo di un salto, l'errore in parole dal codice breve del server (mai il
corpo della risposta). **Resend** (quiet) su una inviata, fallita o saltata,
se il webhook è acceso: una consegna nuova in coda, in cima.

## 6. Errori

Sotto il modulo, in parole: `invalid_url` «The address must start with
https:// and use port 443.», `blocked_address` (rete privata),
`webhook_limit` (10 per chiave), `events`, `name`, `webhook_disabled`.
