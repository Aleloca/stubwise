# Portale clienti del Drive — design (4 dic 2026)

Stato: **da approvare** (builder check fatto, domande del maintainer risposte il 4 dic 2026). Brainstorming col maintainer del 4 dic 2026.
Le scelte segnate *(scelta di Claude)* non le ha prese il maintainer: sono
proposte, da confermare leggendo.

## Perché

Oggi i clienti di un progetto mandano i file **via email**, e le cose si
perdono: restano sparse nei thread, non finiscono nel progetto. Il
maintainer vuole un posto unico dove il cliente **entra da solo e carica**,
e dove i file restano nella sua cartella del Drive del progetto.

Successo: per un progetto come CAL, il team dà ai clienti un link pulito
(`drive.calvizie.net`), il cliente entra con la sua email, trova la sua
cartella con i file che gli ha messo il team, carica i suoi, e chi segue il
progetto viene avvisato.

## Obiettivi

1. **Clienti dentro il progetto.** Ogni progetto ha i suoi clienti (aziende),
   ciascuno con nome, accessi autorizzati, un responsabile interno e una
   cartella nel Drive. Nessuna anagrafica globale dei clienti.
2. **Cartelle nel Drive.** Il Drive di progetto guadagna cartelle e
   sottocartelle. La cartella di un cliente è la radice del suo portale.
3. **Accesso del cliente.** Da un dominio configurato per progetto
   (`drive.calvizie.net`), con **magic link** via email, senza password.
   L'accesso si concede per **email singola** o per **dominio intero**
   (chiunque abbia un'email `@acme.it` può chiedere il link).
4. **Cosa fa il cliente nella sua cartella.** Vede e scarica tutto (anche ciò
   che ci mette il team); carica file e crea sottocartelle; rinomina, sposta
   e cancella **solo ciò che ha creato il cliente**, mai ciò che ha creato il
   team.
5. **Avvisi.** Un caricamento del cliente avvisa chi segue il progetto e il
   responsabile di quel cliente.
6. **Cliente sulle voci di progetto, solo interno.** Task e voci di backlog
   possono indicare per quale cliente sono: etichetta e filtro per il team.

## Non obiettivi (di questo giro)

- Branding della pagina del portale (logo, colori): conta solo l'URL.
- Anagrafica globale dei clienti condivisa fra progetti.
- Task, proposte o qualunque altra cosa del progetto visibili al cliente.
- File Google (cartelle Google collegate) dentro il portale: il portale
  mostra solo file caricati.
- Quote di spazio per cliente.

## Anti-obiettivi (fallimento anche se "funziona")

- Un cliente vede **qualunque** cosa fuori dalla sua cartella: un altro
  cliente, il resto del Drive, un nome di progetto, un'email del team oltre a
  ciò che il team ha scelto di mostrare (nomi dei file e chi li ha caricati).
- La pagina di login rivela se un'email è cliente o no.
- Un link o una sessione di un portale vale su un altro progetto o
  sull'app interna, o viceversa.
- Un dominio qualunque puntato sul server ottiene un certificato.
- Il cliente modifica o cancella un file del team.

## Decisioni del maintainer (4 dic 2026)

- Clienti **per progetto**, più persone per cliente; accesso per email o per
  dominio.
- URL **sul dominio del progetto** (es. `drive.calvizie.net`), configurabile
  per progetto; nessun branding interno.
- Il cliente vede **solo la sua cartella**, tutto ciò che contiene.
- Il cliente gestisce solo ciò che ha caricato; i file del team li vede e li
  scarica, non li tocca.
- Sottocartelle sì.
- Notifica a chi segue il progetto e al responsabile del cliente.
- Il cliente sulle task serve solo internamente.
- **Il link via email basta**: nessun secondo fattore per i clienti; link di
  15 minuti monouso, sessione di 30 giorni (eccezione esplicita a
  `second-factor.md`, approvata).
- **Il committente del progetto** (`projects.client_name`, `kind`/template
  «client») **resta una cosa distinta** dai clienti del portale: nessuna
  migrazione, nessun legame fra i due.
- **Dentro il team i file dei clienti li vede ogni membro del progetto**, come
  il resto del Drive (ricerca e chat comprese): nessuna regola di visibilità
  per cartella.
- **Il cliente vede il nome della persona del team** che ha caricato un file
  (mai la sua email).

## Forma proposta

### 1. Modello

- **`project_clients`**: `id`, `project_id`, `name`, `responsible_user_id`
  (nullable, `ON DELETE SET NULL`), `root_folder_id` (la sua cartella),
  `archived_at`, `created_by_user_id`, timestamp. Nome unico fra i clienti
  vivi del progetto.
- **`project_client_access`**: `client_id`, `kind` (`email` | `domain`),
  `value` normalizzato (trim, minuscolo; dominio senza `@`). Unicità per
  `(client_id, kind, value)`. La stessa email o lo stesso dominio **può**
  stare su più clienti dello stesso progetto (vedi §4, scelta della cartella).
- **`drive_folders`**: `id`, `project_id`, `parent_id` (null = radice del
  Drive), `name`, `client_id` (valorizzato solo sulla cartella radice di un
  cliente), autore (vedi sotto), `deleted_at` (lapide), timestamp. Nome unico
  fra le sorelle vive.
- **`drive_files.folder_id`** (nullable: null = radice del Drive, come oggi
  per tutti i file esistenti — nessun backfill).
- **Autore di file e cartelle**: oggi è un utente. Si aggiunge un autore
  «cliente»: `portal_client_id` + `portal_email` (chi, fra le persone del
  cliente). Un CHECK garantisce che un elemento abbia **o** un utente **o** un
  cliente come autore.
- **`projects.portal_domain`** (nullable, unico, minuscolo, validato come
  hostname senza porta né percorso).
- **`tickets.client_id`** e **`backlog_items.client_id`** (nullable, FK con
  `ON DELETE SET NULL`), solo uso interno.

### 2. Il Drive interno con le cartelle

- La pagina Drive del progetto (`#/p/:code/drive`) diventa navigabile per
  cartelle: percorso (briciole), creare/rinominare/spostare/eliminare
  cartelle, spostare file fra cartelle, caricare dentro la cartella corrente.
- La ricerca e i filtri esistenti restano globali sul progetto, con il
  percorso mostrato sul risultato.
- Le cartelle dei clienti sono riconoscibili (segno «cliente») e stanno dove
  le mette il team *(scelta di Claude: create di default sotto una cartella
  radice «Clienti», spostabili)*.
- Permessi interni sulle cartelle: crearle e spostarci file vuole
  `drive.upload`; rinominare/spostare/eliminare una cartella altrui o
  contenente file altrui vuole `drive.manage` *(scelta di Claude, stessa
  regola dei file di oggi)*. Eliminare una cartella non vuota è rifiutato
  *(scelta di Claude: niente eliminazioni ricorsive in v1)*.
- **Cartelle Google collegate** *(scelta di Claude)*: in v1 restano come
  oggi, fuori dall'albero (un nodo speciale alla radice, coi loro file
  sincronizzati), e la sincronizzazione non cambia. I riferimenti Google e i
  file sincronizzati non si spostano nelle cartelle: solo i file caricati
  hanno `folder_id`. Nel portale non compare mai niente di Google.
- I file caricati da un cliente sono **del cliente**: il team con
  `drive.manage` può comunque toglierli o spostarli (il team resta padrone del
  Drive); il team senza `drive.manage` no.

### 3. I clienti nel progetto

- Sezione «Clienti» nelle impostazioni del progetto: elenco, crea, modifica,
  archivia. Permesso: `project.settings.manage` *(scelta di Claude; in
  alternativa un permesso nuovo `clients.manage` — da decidere nel piano se
  serve separarlo)*.
- Per ogni cliente: nome, responsabile (un membro del progetto), accessi
  (email e domini), cartella (creata insieme al cliente), link del portale da
  copiare.
- **Domini pubblici rifiutati**: un accesso per dominio su `gmail.com`,
  `outlook.com`, `icloud.com` ecc. aprirebbe il portale a chiunque. Elenco
  chiuso di provider pubblici rifiutati con un messaggio chiaro *(scelta di
  Claude)*.
- **Dominio del portale**: nella stessa sezione (o nelle impostazioni generali
  del progetto), con le istruzioni DNS (record CNAME/A verso l'istanza) e uno
  stato «certificato attivo / in attesa / DNS non punta qui».
- Archiviare un cliente chiude subito il suo accesso; la cartella resta nel
  Drive.
- Su task e voci di backlog: un campo «Cliente» (scelta fra i clienti vivi
  del progetto), un filtro nelle liste, il segno sulla riga.

### 4. Il portale

**Indirizzo e routing.**
- Caddy serve, oltre al sito principale, un blocco per i domini dei portali
  con **TLS on-demand**: il certificato si chiede solo se il server risponde sì
  a un endpoint `ask` interno, che verifica che il dominio sia il
  `portal_domain` di un progetto non archiviato con almeno un cliente vivo.
  L'endpoint `ask` non è esposto pubblicamente.
- Su un dominio di portale Caddy serve **solo**: il bundle del portale
  (una SPA piccola e separata, nuova app o pacchetto — scelta del piano) e le
  rotte `/portal-api/*`. Tutto il resto (`/api/*`, l'app interna, `/widget`,
  la guida…) risponde 404 su quell'host.
- Il server ricava il progetto **dall'host** (`Host`/`X-Forwarded-Host` dietro
  Caddy) e mai da un parametro della richiesta.

**Accesso con magic link.**
- Pagina: «Scrivi la tua email». Risposta **sempre identica** («Se l'indirizzo
  è autorizzato riceverai un link»), qualunque sia l'email.
- Un'email è autorizzata se compare come accesso `email` o il suo dominio
  come accesso `domain` di almeno un cliente vivo del progetto di quell'host.
- Il link vale **15 minuti**, **una volta sola**, e solo sull'host del
  progetto che l'ha emesso. Il token si salva solo come hash.
- L'email parte dalla **posta di sistema dell'istanza** (`SMTP_URL`,
  `MAIL_FROM`), testo semplice, in italiano o inglese secondo una scelta per
  progetto *(scelta di Claude: lingua del progetto, default inglese)*. Senza
  SMTP configurato il portale non si può attivare (la sezione lo dice).
- Limiti: per IP (il limiter condiviso delle credenziali, come prescrive il
  commento in `routes/auth.ts`) e per email (es. 5 link l'ora).
- Aperto il link, nasce una **sessione del portale** (cookie host-only sul
  dominio del portale, `httpOnly`, `Secure`, `SameSite=Lax`), che dura **30
  giorni** *(scelta di Claude)*.
- Se l'email rientra in **più clienti** dello stesso progetto, dopo il link
  sceglie la cartella; può cambiarla senza rifare il link.

**Revoca.** La sessione vale solo finché l'email è ancora autorizzata per
quel cliente: si verifica **a ogni richiesta** (stessa dottrina «la revoca si
applica a lettura» dei permessi). Togliere un'email, un dominio, archiviare il
cliente o togliere il dominio del portale chiude l'accesso subito, senza
riscrivere righe.

**Cosa vede e fa il cliente.**
- La sua cartella e le sottocartelle; per ogni elemento nome, dimensione,
  data, chi l'ha caricato (per il team: il nome della persona, mai l'email;
  per il cliente: l'email).
- Scaricare qualunque file della cartella; anteprima solo con le regole del
  Drive (vedi Vincoli).
- Caricare (stesso limite di 100 MB a file, stessi tipi del Drive), creare
  sottocartelle.
- Rinominare, spostare (solo dentro la sua cartella), cancellare **solo**
  elementi con autore cliente (qualunque persona dello stesso cliente:
  l'unità è l'azienda *(scelta di Claude)*). Non può spostare niente fuori
  dalla sua cartella, né cancellare una cartella che contiene elementi del
  team.
- Cancellare = lapide, come il Drive di oggi; il team con `drive.manage` vede
  e può ripristinare gli elementi cancellati da un cliente *(scelta di Claude:
  serve a «non si perde niente»)*.

**Avvisi al team.**
- Un `notification_kind` nuovo (es. `drive.client_upload`): «Acme ha caricato
  3 file in Clienti/Acme».
- Destinatari: chi **segue** il progetto e il **responsabile** del cliente,
  senza doppioni.
- Più caricamenti ravvicinati dello stesso cliente diventano **un solo
  avviso** (finestra di ~10 minuti dall'ultimo caricamento) *(scelta di
  Claude)*.
- Nessuna email al team: inbox e push come le altre notifiche.

**Contenuto dei file.** I file dei clienti passano dalla stessa estrazione
del Drive (testo, riassunto, ricerca). Nessun dato estratto è mai visibile al
cliente.

## Vincoli che il design rispetta (dagli invarianti)

- **Registro delle rotte** (`docs/invariants/permissions.md`): ogni rotta
  dichiara `config.access`. Le rotte del portale sono una categoria NUOVA e
  chiusa (es. `{ kind: "portal" }`), elencata in `route-access.test.ts`; il
  middleware rifiuta una sessione del portale su ogni rotta che non sia
  `portal`, e una sessione interna su ogni rotta `portal`.
- **Porte che danno una sessione** (`docs/invariants/second-factor.md`): la
  verifica del magic link è una porta, si dichiara con
  `config.credentialDoor` e va nell'elenco chiuso. **Eccezione esplicita da
  scrivere nell'invariante**: la sessione del portale non passa dal secondo
  fattore perché non è un utente di Stubwise e apre solo la propria cartella;
  il link via email È il fattore. Questa eccezione è la decisione più
  delicata del design e va approvata come tale.
- **404, non 403**: un elemento fuori dalla cartella del cliente risponde come
  inesistente.
- **Anteprima inline** (`docs/invariants/drive.md`): solo se lo storage serve
  da un'origine diversa da quella che la apre. Sul portale l'origine da
  confrontare è il **dominio del portale**, non `PUBLIC_URL`.
- **Il binario in streaming**, lapidi e codici `<PRJ>-F<n>` restano come oggi.
- **Notifiche**: un `notification_kind` nuovo rende non sicuro scendere
  d'immagine sul server finché ne esistono righe (voce di deploy-log).
- **Email transazionali**: oggi `second-factor.md` dichiara il cambio email
  come unico tipo; il magic link del portale diventa il secondo, da scrivere.
- **Isolamento delle sessioni**: le sessioni del portale stanno in tabelle
  proprie (non `sessions`), così nessun codice esistente che legge `sessions`
  le può scambiare per utenti.

## Lasciato a chi costruisce

- **Prototipo** *(scelta di Claude)*: come per le altre aree, le parti
  interne (cartelle, clienti, campo cliente su task/backlog) si fanno su
  entrambi i livelli dati del desktop, finto e vero, con seme e test, perché
  il prototipo resta la specifica. Il portale invece è un bundle a sé e non
  ha un livello finto.

- Struttura del bundle del portale (app a sé in `apps/`, o un'entry del
  desktop renderer in modo «portal»), purché sia un bundle separato servito
  solo sugli host dei portali.
- Forma esatta delle tabelle di token e sessioni del portale, indici.
- Struttura di Caddy (blocco catch-all `https://` con `on_demand`, o snippet
  in `caddy.d/`) e come i self-hosted lo abilitano.
- Come si suddivide il lavoro in fette: suggerito 1) cartelle nel Drive
  interno, 2) clienti nel progetto + cliente su task/backlog, 3) dominio e
  TLS, 4) magic link e sessioni, 5) portale UI, 6) avvisi.

## Da verificare nel piano

- Che l'MCP resti alla pari (memoria «MCP con parità totale»): clienti,
  cartelle e campo cliente su task/backlog anche via MCP.
- Che il deploy-log abbia la voce: migrazioni, nuovo blocco Caddy, env
  eventuali (`PORTAL_*`), DNS, rollback.
