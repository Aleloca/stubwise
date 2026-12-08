# API pubbliche con chiavi e webhook — design

7 dicembre 2026. Deciso con il maintainer in conversazione; le scelte
dell'orchestratore sono marcate *(scelta mia)*.

## Perché

Diversi colleghi che usano Stubwise hanno dashboard proprie su alcuni
progetti e vogliono mostrarvi — e gestirvi — task, documentazione,
rilasci e il resto dei dati di Stubwise. Le chiamano **dal loro server**.
Vogliono anche ricevere gli aggiornamenti subito, senza rileggere.

Oggi si può già fare a metà: un PAT (`stw_pat_…`) chiama tutta l'API col
permessi del suo utente, e `GET /api/openapi.json` descrive le rotte.
Mancano: una chiave che non sia di una persona, la granularità, la
promessa di stabilità, la documentazione per chi integra, i webhook sui
dati, un tetto di chiamate.

## Obiettivi

1. **Due tipi di credenziale**, entrambi via `Authorization: Bearer`:
   - **PAT** (esiste): agisce come la persona, la storia dice la persona.
   - **Chiave API** (nuova): di nessuno; la storia dice «chiave
     <nome>». Sopravvive al cambio di ruolo o all'uscita di chi l'ha creata.
2. **Chiave granulare**: uno, alcuni o **tutti i progetti** (anche quelli
   creati dopo), con un **ruolo di progetto**; fino a una chiave su tutti i
   progetti con ruolo Admin.
3. **Tutta l'API di oggi è pubblica**, salvo le parti interne (sotto), con
   una **regola di compatibilità** scritta e verificata da un test.
4. **Webhook in uscita legati alla chiave**: eventi sui dati, JSON col
   formato delle API, solo dei progetti che la chiave vede.
5. **Documentazione leggibile** per chi integra.
6. **Un solo annuncio ai colleghi a lavoro finito**: le fette interne
   possono andare in produzione una alla volta, ma nascoste o non
   annunciate finché non c'è tutto.

## Non obiettivi

- Una seconda API `/v1` parallela (scartata: raddoppia la superficie).
- Chiamate dal browser di terzi: niente CORS aperto per le chiavi. La
  chiave non deve mai stare in una pagina.
- OAuth / «Accedi con Stubwise» per app di terzi.
- SDK client per i colleghi (la spec OpenAPI basta per generarli).
- Webhook in arrivo (esistono, non si toccano).

## Anti-obiettivi (sarebbe un fallimento anche se funziona)

- Una chiave che può fare più di chi l'ha creata (escalation).
- Una chiave che legge, via webhook, dati che con le API non potrebbe.
- Un rilascio dell'app che rompe una dashboard senza preavviso.
- Il segreto di una chiave visibile dopo la creazione, in un log, in un
  elenco o nel registro.

## Le chiavi API

**Identità.** *(scelta mia)* Ogni chiave ha dietro un **utente di
servizio** (`users`, marcato come tale — stessa famiglia di `is_agent`
dell'utente «Claude», ma con un marcatore NUOVO: gli utenti `is_agent` sono
esclusi apposta dalle ricerche di PAT e sessioni e contano solo come membri
espliciti in `projectAccessPermissionsSql`), così tutte le colonne d'autore esistenti
(`created_by_user_id`, `requested_by_user_id`, `change_log.actor_*`, …)
funzionano senza toccare ogni tabella. Il builder decide la forma
(colonna `kind`/flag), ma:
- l'utente di servizio non fa login, non ha password né 2FA, non riceve
  notifiche né compare fra gli assegnabili o nei membri visibili come
  persona;
- nella storia/registro compare come «chiave <nome>» (`actor_kind`
  nuovo, es. `api_key`: il CHECK `change_log_actor_kind_chk` va allargato
  con una migrazione);
- revocare la chiave disattiva l'utente di servizio; le righe storiche
  restano attribuite.

**Perimetro.**
- Progetti: elenco esplicito **oppure** «tutti» (flag, non un elenco
  copiato: i progetti nuovi entrano da soli).
- Un **ruolo di progetto** (`roles` con scope `project`, preset o
  personalizzato) che vale su tutti i progetti del perimetro.
- Con «tutti» + ruolo Admin la chiave ha anche i permessi d'**istanza**
  di un admin? *(scelta mia)* No per default: si sceglie anche un ruolo
  d'istanza separato (default: nessun permesso d'istanza). Così «admin su
  tutti i progetti» e «può gestire utenti e impostazioni» restano due
  decisioni distinte.
- I permessi si calcolano nella STESSA funzione di oggi
  (`projectPermissionsFor`, `docs/invariants/permissions.md`): la chiave
  è un membro col suo ruolo. Oggi l'unico «membro di tutti i progetti» è
  `instance.full_admin`, cablato in `visibleProjectIds`,
  `projectIdsWithPermission`, `projectPermissionsMap` e nella copia del
  worker (`projectPermissionsOfUser`): «tutti i progetti» di una chiave
  entra come una SORGENTE nuova della vista `project_access` /
  `projectAccessPermissionsSql`, così tutti quei punti la vedono senza un
  ramo parallelo.

**Chi crea e gestisce.** Non-escalation come oggi: `assertNoEscalation`
(`services/roles.ts`), cioè ogni permesso del ruolo della chiave dev'essere
un permesso che chi agisce ha in quel progetto (la gerarchia `target_above`
non esiste più).
- chiave su un progetto: chi ha `project.settings.manage` (o il permesso
  dedicato che il builder ritiene giusto) su quel progetto, e passa
  `assertNoEscalation`;
- chiave su più progetti: la stessa regola su ognuno;
- chiave su «tutti» o con permessi d'istanza: permesso d'istanza dedicato
  (es. `api_keys.manage`), di default solo i full admin.
- *(scelta mia)* **Vedere i dettagli, modificare, rigenerare, revocare una
  chiave e gestirne i webhook** chiede la stessa regola della creazione su
  TUTTO il perimetro della chiave: chi gestisce uno solo dei suoi progetti
  la vede in sola lettura nell'elenco del progetto, senza toccarla.
  Rigenerare consegna l'accesso intero della chiave, per questo un pezzo
  del perimetro non basta.
- *(scelta mia, coerente con «la chiave sopravvive a chi l'ha creata»)*
  La non-escalation si controlla a creazione e modifica; se chi l'ha
  creata perde permessi, la chiave continua a funzionare. Gli admin
  d'istanza vedono l'elenco di TUTTE le chiavi, con chi le ha create.

**Ciclo di vita.** *(scelte mie)*
- Il segreto (`stw_key_…`, prefisso distinto da `stw_pat_`) si mostra
  **una volta** alla creazione; in DB solo l'hash, come i PAT.
- Scadenza opzionale; rigenerazione (la vecchia smette subito);
  revoca.
- `last_used_at` con debounce, come i PAT.
- Ogni creazione/modifica/revoca va nel registro delle modifiche.
- Il secondo fattore: creare o rigenerare una chiave chiede la
  **riconferma** (`config.reauth`), come le altre azioni sensibili.

**Cosa una chiave non fa mai** (stesse esclusioni del PAT, più quelle
naturali per un'entità non umana):
- rotte con `mcp.exclude` `vault`, `login`, `session_only`,
  `secret_once`, `desktop_link`: la classificazione delle rotte che
  usa già il catalogo MCP è la fonte; il builder verifichi che basti;
- riconferme (`config.reauth`): un PAT non le soddisfa, una chiave
  nemmeno;
- creare altre chiavi o PAT.

**Tetto di chiamate.** *(scelta mia)* Per chiave, default 600/minuto,
modificabile per chiave da chi la gestisce; `429` con `Retry-After`. Il
PAT resta com'è oggi (fuori dal perimetro di questo progetto, salvo che
il builder lo trovi banale da estendere).

**UI** (app nuova, desktop/web): Impostazioni dell'istanza → «Chiavi API»
per le chiavi su tutti i progetti; Progetto → impostazioni → «Chiavi
API» per quelle del progetto. Elenco con nome, perimetro, ruolo, ultimo
uso, scadenza; azioni crea, rigenera, revoca, modifica tetto. Anche
l'MCP le gestisce, con un limite deciso dalle regole esistenti: **creare,
rigenerare e ogni rotta che restituisce un segreto in chiaro** (chiave o
segreto del webhook) stanno SOLO nell'app, con riconferma
(`config.reauth`) e classificazione `secret_once`. È la regola già decisa
per `POST /api/pats` e rientra nell'eccezione «riconferme» della parità
MCP. L'MCP elenca, modifica (nome, perimetro, ruolo, tetto, scadenza),
revoca e gestisce i webhook senza vederne il segreto.

## L'API pubblica e la regola di compatibilità

- **Superficie**: tutte le rotte `/api/**` che una chiave può chiamare
  secondo le esclusioni sopra. Le rotte interne restano raggiungibili
  dall'app ma sono marcate tali e **fuori dalla documentazione pubblica**
  e dal contratto.
- *(scelta mia)* **Interne** sono, oltre alle esclusioni MCP, le rotte
  della PERSONA che una chiave non può usare in modo sensato: `/api/me/*`,
  posta e calendario personali, inbox e notifiche, preferenze, follow,
  device push (`app_only`), conversazioni con Claude e chat. Sono
  pubbliche le rotte sui DATI di progetti e istanza (progetti, task,
  backlog, documentazione, rilasci, clienti, Drive, ambienti, monitor,
  automazioni, membri e ruoli, impostazioni). Il builder rende la
  classificazione esplicita su ogni rotta (come `config.access`), con un
  test del registro che la pretende.
- *(scelta mia, perché il maintainer vuole tutto insieme)* Le rotte
  pubbliche **senza schema di risposta** (~70, fra cui quasi tutto
  `routes/release.ts`, `automations.ts`, `automation-sources.ts`,
  `support.ts`, `alert-subscriptions.ts`) lo ricevono in questo progetto:
  senza schema la regola di compatibilità non è verificabile.
- Il prezzo, accettato dal maintainer: da qui in poi anche lo sviluppo
  dell'app nuova segue la regola additiva sulle rotte pubbliche.
- **Regola**: solo cambi **additivi** (campi nuovi opzionali nelle
  richieste, campi nuovi nelle risposte, valori di enum nuovi — chi
  integra va avvisato di tollerarli). Togliere o rinominare un campo, una
  rotta o un valore, o rendere obbligatorio un campo di richiesta:
  1. si marca **deprecato** (nella spec OpenAPI e con l'header
     `Deprecation`/`Sunset` sulle risposte di quella rotta);
  2. si annuncia nell'elenco delle modifiche con la data di rimozione;
  3. si toglie **dopo 3 mesi**.
- **Verifica automatica** *(scelta mia)*: la spec OpenAPI generata si
  confronta in CI con una copia committata (`docs/api/openapi.snapshot.json`
  o simile); un campo/rotta tolto senza marcatura di deprecazione scaduta
  fa fallire la CI. Aggiungere aggiorna la copia. Va scritta come
  invariante nuova in `docs/invariants/` e citata in CLAUDE.md.
- **Elenco delle modifiche** per chi integra: una pagina nella guida
  aggiornata a ogni cambio della spec.
- Errori: il formato di oggi, `{ code, message }` (`apiError` in
  `apps/server/src/errors.ts`, `errorSchema` in `routes/shared.ts`),
  diventa parte del contratto; il builder lo documenti, non lo cambi. Gli
  errori di validazione Zod oggi non hanno `code`: vanno portati a quella
  forma prima dell'annuncio, o documentati così come sono.

## Documentazione

*(scelta mia)* Nella guida (`apps/docs`, servita su `/guide`): una sezione
«API» con
- come creare una chiave e usarla (`Authorization: Bearer stw_key_…`);
- la regola di compatibilità e l'elenco delle modifiche;
- un riferimento delle rotte generato dalla spec OpenAPI al build (il
  builder sceglie lo strumento Starlight compatibile);
- esempi per i casi dei colleghi: elencare e aggiornare task, leggere la
  documentazione di un progetto, leggere i rilasci;
- i webhook: eventi, formato, firma, tentativi.

## Webhook delle chiavi

- **Appartengono a una chiave** (N per chiave, *scelta mia*); li configura
  chi può gestire la chiave. Ricevono solo eventi dei progetti nel
  perimetro della chiave **e** che il ruolo della chiave può leggere: il
  filtro passa dalla stessa funzione dei permessi, valutata **all'invio**
  (una chiave ristretta dopo non riceve più).
- **Eventi** — il catalogo esatto lo propone il builder; quelli voluti:
  task creata/cambiata/eliminata (stato, assegnatario, settimana,
  cliente, …), richiesta di backlog creata/cambiata, pagina di
  documentazione creata/aggiornata, rilascio (PR mergiata, nota di
  rilascio pubblicata), commento su task. Ogni webhook sceglie quali.
  ⚠️ `change_log` NON è la sorgente: copre persone, ruoli, impostazioni,
  non task, backlog, documentazione, commenti o rilasci. Il meccanismo più
  vicino è l'outbox `automation_events` (scritta da trigger in
  `packages/db`, consumata da `apps/worker/src/automations/consumer.ts`),
  con pochi tipi (`task_created`, `task_closed`, `request_created`…) e UN
  consumatore con `consumed_at`. *(scelta mia)* La forma attesa è
  un'outbox di eventi sui dati scritta da trigger (così nessun percorso di
  scrittura la salta), con un cursore PROPRIO per i webhook; il builder
  decide se allargare `automation_events` o farne una sorella.
- **Formato**: JSON `{ id, type, occurredAt, projectId, data }` dove
  `data` è la risorsa **con la stessa forma della rotta GET** dell'API
  (così vale la stessa regola di compatibilità). Il payload si
  costruisce all'invio, non si congela nell'evento, salvo ciò che
  all'invio non è più ricostruibile (es. un'eliminazione).
- **Firma** HMAC-SHA256 col segreto del webhook (mostrato una volta,
  rigenerabile), timestamp nell'header contro i replay.
- **Consegna** *(scelte mie)*: coda durabile nel DB, tentativi con
  backoff per ~24 ore, poi `failed`; un webhook che fallisce di continuo
  si spegne da solo con un avviso a chi l'ha configurato; storico delle
  consegne (ultimi N giorni, retention a scelta del builder) con codice
  di risposta e possibilità di rinviare. Dove gira la coda (server o
  worker) lo decide il builder; niente riavvii del worker con lavoro
  vivo valgono come oggi.
- **Sicurezza dell'URL**: solo `https`, niente indirizzi privati o
  loopback (SSRF), con risoluzione DNS e controllo a ogni redirect. I
  webhook in uscita di oggi controllano SOLO `https://`; il controllo vero
  sta nel proxy delle immagini della posta
  (`apps/server/src/mail-images/address.ts` e `fetch.ts`): è quello da
  riusare.
- I **webhook in uscita di oggi** (Impostazioni, formato Slack/avvisi)
  restano com'erano: sono un'altra cosa.

## Vincoli

- Invarianti esistenti da rispettare: `docs/invariants/permissions.md`
  (404 per invisibile, filtri nella WHERE, `config.access` su ogni
  rotta, nessuna escalation), `second-factor.md` (riconferma, niente
  segreti in log/elenchi), `vault.md` (elenco chiuso di chi tocca la
  cassaforte).
- Ogni rotta nuova dichiara `config.access`; il test del registro lo
  pretende.
- Parità MCP (memoria «MCP con parità totale»): gestione di chiavi e
  webhook anche via MCP.
- Changeset per `@stubwise/mcp` e `@stubwise/claude-plugin` se l'MCP
  cambia.
- Voce nel deploy-log con ordine, migrazioni e rollback.

## Lasciato al builder

- Forma dell'utente di servizio e di `actor_kind`.
- Tabelle (`api_keys`, `api_key_projects`, `api_key_webhooks`,
  `api_key_webhook_deliveries` o simili) e nomi dei permessi.
- Catalogo esatto degli eventi e come agganciarli.
- Strumento per il riferimento API nella guida.
- Suddivisione in fette (suggerita: 1. chiavi + autenticazione +
  perimetro + UI; 2. regola di compatibilità + snapshot in CI +
  documentazione; 3. webhook), con l'annuncio solo dopo la 3.
