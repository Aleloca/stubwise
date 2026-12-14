# Wilco · Sviluppo prodotti su Stubwise — design

14 dicembre 2026. Brainstorming con il maintainer in conversazione. Le scelte
marcate *(maintainer)* le ha prese lui; quelle marcate *(scelta di Claude)*
sono proposte confermabili.

Fonte funzionale: i prototipi HTML che il team Wilco (persone non tecniche)
ha fatto per descrivere come vorrebbe lavorare, in
`~/git/wilco/wilco-sviluppo-prodotti/` — la specifica è **`FINAL.html`**
(«struttura a 9 fasi»); `Tavolo operativo*.html` sono le versioni precedenti
e non si importano *(maintainer)*.

## Perché

Wilco vuole un planner per lo sviluppo dei suoi prodotti (integratori,
cosmetici, merchandising). Sarebbe l'ennesimo planner: invece di rifarlo, il
**motore è Stubwise** (persone, permessi, task, traguardi, ritardi, decisioni,
Drive, automazioni, notifiche) e il planner Wilco diventa una **app esterna
piccola** che usa le API di Stubwise e aggiunge solo le viste e i calcoli del
suo dominio *(maintainer)*.

Quasi tutto ciò che manca a Stubwise per farlo è **generico**: campi custom,
tipi di task, blocchi veri, data di inizio, automazioni più ricche, cartelle
Google per traguardo, aziende con ruoli, login per app esterne. Servono a
qualunque progetto non software, non solo a Wilco.

## Cosa vuole Wilco (dal prototipo)

- Un **prodotto** (es. «VIT14 Omega 3 – barattolo in alluminio (SPLP)») ha
  owner, priorità, data d'inizio e di chiusura, cartella Google Drive, fase in
  corso.
- **9 fasi** in ordine, ognuna con date (dal/al) e una scheda:
  1. Scheda iniziale — descrizione, area, note.
  2. Analisi di mercato — tabelle: parole chiave (dove, ricerche/mese,
     andamento, concorrenza), concorrenti (marca, link, canale, formato,
     prezzo, vendite/mese, recensioni, voto), canali di vendita; campi:
     dimensione e andamento del mercato, stagionalità, cliente tipo, bisogno,
     vincoli, posizionamento, prezzo e formato consigliati, esito
     (procedere / approfondire / fermarsi), fonti, riassunto.
  3. Budget — **un foglio per fornitore** (righe: voce, formato, lotto minimo,
     quantità, costo unitario; tempi di consegna, pezzi del primo lotto), il
     **fornitore scelto**, prezzo di vendita previsto; l'app calcola totali,
     costo e margine per pezzo e il confronto fra fornitori.
  4. **Approvazione** — stato (da richiedere / in attesa / approvato / non
     approvato), da chi, quando, budget approvato, motivo. **Finché non è
     approvato, le fasi 5–9 sono bloccate.**
  5. Grafiche — elenco (grafica, versione, approvata il/da, link).
  6. Ordine al fornitore — date (inviato, in produzione, spedizione, arrivo),
     numero, quantità, importo, tempi, acconto e saldo.
  7. Data entry — lista di informazioni da compilare (codice, EAN, nome,
     descrizioni, prezzo, foto, schede su gestionale/Shopify/Amazon), con
     owner e «fatto».
  8. Consegna — arrivo previsto/effettivo, quantità, controllo merce,
     magazzino.
  9. Go — data ed esito (in vendita / rinviato / annullato).
- **Attività per fase** (titolo, owner, scadenza, fatto, descrizione).
- **Viste** trasversali: Riepilogo (filtri per owner, priorità, fase,
  approvazione, chiusura; ordinamenti; ritardo), Budget (approvato contro da
  approvare), Vista temporale (Gantt delle fasi di tutti i prodotti, con
  approvazione e chiusura).

## Decisioni del maintainer (14 dic 2026)

1. **Un solo progetto** Stubwise «Wilco - Sviluppo Prodotti».
2. **Prodotto = traguardo** (milestone). **Fase = task padre** (con un tipo,
   vedi sotto), **attività = sotto-task** della fase.
3. **App esterna sulle API** di Stubwise: le viste (Riepilogo, Budget, Vista
   temporale, schede delle fasi) e i calcoli (totali, margini, ritardi) li fa
   l'app Wilco; a Stubwise si chiede che **ogni dato sia leggibile e
   scrivibile via API** (e notificato via webhook).
4. **Campi custom** definiti a livello di progetto, raggruppati in **gruppi di
   campi** che si attaccano ai **traguardi** o a un **tipo di task**; fra i
   tipi di campo c'è **«tabella»** (colonne tipizzate) e **«azienda»**.
5. **Tipi di task definiti dal progetto** (oltre a bug / funzionalità /
   attività).
6. **Blocco vero**: una task «bloccata da» un'altra non si avvia né si chiude
   finché quella non è chiusa, da qualunque porta.
7. **Data di inizio** nativa sulle task.
8. **Automazioni**: inizio nuovo «traguardo creato»; passi nuovi «chiedi una
   decisione» e «registra decisione»; `createTask` più ricco.
9. **Approvazione automatica, approvatore fisso**: alla chiusura della fase
   «3. Budget» un'automazione apre una richiesta di decisione sulla «4.
   Approvazione» verso l'approvatore scelto nell'automazione; «Approvato»
   chiude la 4 (e sblocca 5–9), e la risposta finisce nel **registro
   decisioni** del progetto.
10. **Google Drive passando da Stubwise**: la cartella Google di un prodotto è
    **legata al traguardo**; creando il prodotto **Stubwise crea la cartella
    su Google** (con le sottocartelle Analisi / Documenti / Offerte) e la
    collega.
11. **Clienti e fornitori in UNA tabella**: i clienti di progetto diventano
    **aziende del progetto** con **ruoli fissi** (cliente, fornitore,
    partner), anche più di uno per azienda.
12. **Login della persona**: l'app Wilco agisce **come la persona** che la usa
    (storia, notifiche, decisioni e permessi giusti) tramite un **«Accedi con
    Stubwise»** per app esterne.
13. **Nessun import** del vecchio Tavolo operativo: si parte da zero.

## Come si mappa

| Wilco | Stubwise |
|---|---|
| Prodotto | Traguardo del progetto, con il gruppo di campi «Prodotto» (owner, priorità, chiusura, fornitore scelto…) e la sua cartella Google |
| Fase N | Task padre del tipo «Fase · <nome>», data di inizio e scadenza, collegata al traguardo; il suo gruppo di campi (es. «Budget») |
| Fase in corso | Derivata: la prima task fase non chiusa del traguardo (la calcola l'app) |
| Attività | Sotto-task della fase (stati normali del progetto), assegnatario, scadenza |
| Approvazione | Task «Fase · Approvazione» + richiesta di decisione all'approvatore; importo nel suo gruppo di campi |
| Fasi 5–9 bloccate | Relazione «bloccata da» verso la task Approvazione + **blocco vero** |
| Fornitore | Azienda del progetto con ruolo «fornitore»; campo di tipo azienda nel foglio budget e sul traguardo |
| Owner | Assegnatario della task / campo persona sul traguardo |
| Area | Reparto (oggi tutto «Sviluppo prodotti») |
| Ritardo | Derivato dall'app: fase non chiusa con scadenza passata (Stubwise ha già «ferme» e slittamento) |
| Planning delle persone | Il Planning di Stubwise così com'è |
| Cartella del prodotto | Cartella Google collegata al traguardo |

## Le aggiunte a Stubwise

Ognuna è generica e diventa una fetta con design/piano propri, nell'ordine
proposto in «Fette». Le forme sotto sono proposte *(scelta di Claude)* da
validare nei piani contro il codice.

### A. Tipi di task per progetto *(maintainer)*

- Tabella `project_task_types` (progetto, nome, posizione, archiviato);
  `tickets.task_type_id` nullable. I tre tipi neutri di oggi (bug,
  funzionalità, attività) restano come sono; un tipo di progetto è un
  sottotipo «attività» per chi legge solo il tipo vecchio (pipeline, MCP,
  mobile).
- Gestione nelle impostazioni del progetto (`project.settings.manage`);
  filtro e colonna nelle viste task; esposti da API, MCP (`list_task_fields`)
  e automazioni.

### B. Campi custom *(maintainer)*

- **Definizioni per progetto**: gruppi di campi (`custom_field_groups`: nome,
  posizione, **a cosa si applica**: `milestone` oppure un `task_type_id`) e
  campi (`custom_fields`: gruppo, chiave stabile, etichetta, tipo, opzioni,
  obbligatorio sì/no, posizione).
- **Tipi**: testo, testo lungo, numero, valuta (€), data, sì/no, scelta,
  scelta multipla, persona, link, **azienda** (aziende del progetto,
  filtrabile per ruolo), **tabella** (colonne tipizzate con gli stessi tipi
  tranne tabella; righe ordinate).
- **Valori**: per entità (`custom_field_values`: entità traguardo o task, campo,
  valore JSON validato dal server contro la definizione). Una task mostra solo
  i gruppi del suo tipo; un traguardo quelli dei traguardi.
- Modifiche nella storia della task/traguardo (registro delle modifiche);
  ricerca testuale sui valori di testo *(scelta di Claude)*; niente calcoli
  lato server (formule) in v1: i totali li fa chi legge.
- API: definizioni e valori in lettura e scrittura (anche in blocco per una
  tabella), webhook sul cambio di valore.

### C. Blocco vero *(maintainer)*

- Oggi «bloccata da» è una relazione che fa leggere la task come «ferma». Da
  ora: una task con un bloccante **non chiuso** non può passare a uno stato
  `active` né `closed` (409 `blocked_by_open`), da web, app, API, MCP,
  automazioni e pipeline di Claude. Regola in UN posto (DB o servizio unico,
  lo decide il piano).
- Vale per tutti i progetti *(maintainer)*. Le sotto-task di una fase
  bloccata: *(scelta di Claude)* il blocco si eredita dal padre (una
  sotto-task di una fase bloccata è bloccata), altrimenti le attività della
  fase 6 si chiuderebbero prima dell'approvazione.
- Chiudere o eliminare il bloccante sblocca; scartare il bloccante (stato
  chiuso «scartato») *(da decidere nel piano: sblocca o no)*.

### D. Data di inizio *(maintainer)*

- `tickets.start_date` nullable, CHECK `start_date <= due_date` quando
  entrambe ci sono. Nel dettaglio task, nella Timeline di Stubwise (barra
  dall'inizio alla scadenza, al giorno), nelle API e nelle automazioni.
- La settimana pianificata resta per il Planning delle persone.

### E. Automazioni *(maintainer)*

- **Inizio «traguardo creato»** (`milestone_created`), con i dati del
  traguardo (nome, progetto, data, id) e i valori dei suoi campi custom.
- **`createTask` più ricco**: tipo di task, **padre** (un passo `createTask`
  precedente), traguardo **dell'evento** (oltre al `milestoneRef` di oggi),
  data di inizio e scadenza **relative a una data** (dell'evento o di un
  passo precedente: permette la catena delle durate standard
  7/21/14/7/28/45/14/10 giorni), **bloccata da** (passi precedenti), valori
  iniziali dei campi custom.
- **Passo «chiedi una decisione»**: su una task (dell'evento o di un passo),
  a una persona (`PersonTarget`), domanda e opzioni; il flusso **attende la
  risposta** (come `wait`) ed espone la risposta come dato per le condizioni.
- **Passo «registra decisione»**: scrive una voce nel registro decisioni del
  progetto da dati del flusso (es. la risposta di una persona). È un fatto
  scritto da un modello di testo, non da un passo Claude: rispetta la regola
  «il registro non lo scrive l'AI». Un passo Claude non può alimentarlo.
- **Passo «aggiorna task»** *(scelta di Claude, serve all'approvazione)*:
  cambia stato (es. chiude la «4. Approvazione») e campi custom (es. importo
  approvato).
- Il flusso Wilco (esempio, configurato dal team, non codice):
  1. *traguardo creato* nel progetto Wilco → crea le 9 task fase con tipo,
     date in catena e blocchi (5–9 bloccate dalla 4) e le sotto-task standard
     (es. le 10 voci del data entry); crea la cartella Google (F).
  2. *task chiusa* di tipo «Fase · Budget» → chiedi decisione all'approvatore
     sulla «Fase · Approvazione» dello stesso traguardo → se «Approvato»:
     aggiorna la task (chiusa) e registra decisione; se «Non approvato»:
     registra decisione e avvisa l'owner.

### F. Google Drive per traguardo, e creazione delle cartelle *(maintainer)*

- `drive_folder_links.milestone_id` nullable: una cartella Google collegata
  al progetto si può legare a un traguardo; API e app la mostrano sul
  traguardo.
- **Creare una cartella su Google** (con sottocartelle da un modello, es.
  Analisi / Documenti / Offerte, dentro una cartella madre scelta nelle
  impostazioni del progetto) e collegarla: serve lo scope **`drive.file`**
  (non ristretto: dà accesso solo ai file creati dall'app). Oggi Stubwise è in
  sola lettura (`drive.readonly`): è il primo scrittore verso Google, va detto
  nel dialogo e nel registro.
- Disponibile come azione («Crea cartella Google» sul traguardo), da API e
  come passo di automazione.
- Resta tutto il resto delle regole del Drive (`docs/invariants/drive.md`):
  lettura con la casella di chi ha collegato, sincronizzazione giornaliera,
  scadenze derivate.

### G. Aziende del progetto con ruoli *(maintainer)*

- I **clienti di progetto** diventano **aziende del progetto**: stessa tabella
  (`project_clients`), più i **ruoli** (`cliente`, `fornitore`, `partner`;
  insieme non vuoto). Gli esistenti diventano `cliente`. Nessuna tabella
  nuova.
- La cartella nel Drive nasce sotto la radice del suo primo ruolo
  («Clienti», «Fornitori», «Partner»).
- Il campo sulle task resta (etichetta e filtro), filtrabile per ruolo; il
  tipo di campo custom «azienda» può limitarsi a un ruolo.
- Il committente del progetto (`projects.client_name`) resta un'altra cosa,
  come oggi.
- Nella UI «Clienti» diventa «Aziende» con il ruolo accanto al nome
  *(scelta di Claude)*.

### H. «Accedi con Stubwise» per app esterne *(maintainer)*

- Il design delle API pubbliche (7 dic 2026) aveva OAuth come **non
  obiettivo**: questa decisione lo riapre. Serve un flusso OAuth 2.0
  authorization code + PKCE: app registrate dall'admin d'istanza (nome, URL di
  ritorno, progetti ammessi), consenso della persona, token a scadenza breve
  con refresh, revocabili; il token agisce come la persona con i suoi
  permessi (come un PAT, stesse esclusioni: vault, riconferme, segreti).
- Il login passa dalle stesse porte del web, **secondo fattore compreso**
  (`docs/invariants/second-factor.md`).
- La storia scrive la persona e «via <app>» (come «via Claude Code»).
- In alternativa, per partire, un PAT per persona incollato nell'app Wilco
  *(scelta di Claude: solo come ponte, non come soluzione)*.

### I. API e webhook

Tutto quanto sopra esposto dall'API pubblica, con la sua regola di
compatibilità, e dai webhook delle chiavi/app: traguardi (con campi custom e
cartella), task con tipo, padre, inizio, blocchi e campi custom, richieste di
decisione, registro decisioni, aziende con ruoli. L'app Wilco legge in pochi
giri il progetto intero (traguardi + task + campi): serve una lettura «in
blocco» per progetto *(scelta di Claude)*.

### J. Claude che lavora su una task senza codice *(maintainer, 14 dic 2026)*

Requisito Wilco: le **analisi di mercato le fa Claude**, assegnato alla task
«Fase · Analisi di mercato». Generico: vale per ogni task di analisi.

Oggi assegnare Claude a una task avvia la pipeline di fix
(`apps/worker/src/pipeline/fix.ts`), che senza repository fallisce; la chat
di Claude nega WebSearch e WebFetch (`CHAT_DENIED_BUILTIN_TOOLS`); il passo
Claude delle automazioni compila campi solo dai dati del flusso. Serve una
capacità nuova.

Decisioni del maintainer:

1. **Bozza da confermare.** Claude compila i campi custom del gruppo del tipo
   di task come **«bozza di Claude»**, con la **fonte per ogni dato** (link),
   poi porta la task in revisione e la assegna all'owner del prodotto. La
   persona corregge e conferma: solo allora i valori sono definitivi e la fase
   si può chiudere. Coerente con «una bozza in un campo non si salva da sola»
   (`docs/invariants/claude-actions.md`).
2. **Fonti: solo web pubblico** per ora. Prezzi, formati, recensioni e voti
   sono dati reali con link; ricerche al mese e vendite dei concorrenti sono
   **stime**, marcate «stima» con il ragionamento. Il lavoro va fatto in modo
   da collegare più avanti uno strumento a pagamento (Helium 10 / Semrush,
   chiave nella cassaforte) senza rifare niente.
3. **Avvio automatico e manuale.** Chiusa la «Fase · Scheda iniziale»,
   un'automazione assegna la «Fase · Analisi di mercato» a Claude e il lavoro
   parte; si può anche assegnare a mano, o rilanciare dopo aver cambiato la
   scheda. Le **istruzioni per Claude stanno sul tipo di task** (cosa
   cercare, quanti concorrenti, quali campi), non nel codice.

Conseguenze:

- **Valori dei campi con uno stato** bozza/confermato (per valore o per
  gruppo, lo decide il piano), con autore e fonti. Va previsto già nello
  schema dei valori della fetta 1c, per non migrare dopo.
- **Un modo di lavoro di Claude senza codice**: niente repository, web
  abilitato, scrive **solo** i campi del gruppo del suo tipo, attraverso il
  server e con i permessi di Claude; l'output è validato contro la
  definizione dei campi; il costo va nel budget del progetto come gli altri
  lavori (`TrackingAgentRunner`, un `UsageTag` nuovo).
- **L'assegnazione a Claude sceglie la strada** (codice o analisi) dal tipo
  di task o dal progetto.
- **Il tipo di task guadagna le «istruzioni per Claude»** (testo).
- Automazioni: «aggiorna task» deve poter assegnare a Claude.

Rischio da trattare nel piano *(nota di Claude)*: il contenuto del web è un
dato esterno non fidato (prompt injection). Il perimetro lo contiene: Claude
scrive solo bozze nei campi del gruppo, nessun'altra azione, e una persona
conferma. Va scritto come invariante, sul modello della «tinta» dei dati
esterni delle automazioni.

## L'app Wilco (fuori da questo repo)

- Repo/progetto suo. Un backend piccolo (la chiave o il token non stanno mai
  nel browser), login con «Accedi con Stubwise».
- Viste: Riepilogo, Budget, Vista temporale, pagina prodotto con le 9 schede
  (sui gruppi di campi), attività per fase.
- Calcoli: totali e margini del budget, budget del prodotto (foglio del
  fornitore scelto), approvato/da approvare, fase in corso, ritardi, sintesi
  dell'analisi di mercato.
- Creare un prodotto = creare un traguardo (il resto lo fa l'automazione).
- Il blocco delle fasi 5–9 lo applica Stubwise; l'app lo mostra.

## Non obiettivi

- Le viste Wilco dentro Stubwise.
- Formule o campi calcolati lato server.
- Importare il vecchio Tavolo operativo.
- Accesso dei fornitori/clienti a Stubwise.
- Scrittura su Google oltre alla creazione di cartelle (niente spostamenti,
  rinomine, caricamenti verso Google).

## Anti-obiettivi

- Una regola Wilco cablata in Stubwise (nomi delle fasi, durate, approvatore):
  sono dati del progetto e dell'automazione.
- Un campo custom che una persona legge o scrive senza i permessi della task
  o del traguardo che lo porta.
- Un blocco aggirabile da una porta (pipeline, MCP, automazione, API).
- Il registro decisioni scritto da un passo Claude.
- Un token dell'app Wilco che può più della persona che l'ha autorizzato.

## Fette *(scelta di Claude)*

1. **Tipi di task + campi custom** (A, B) con API: reggono tutto il resto.
2. **Data di inizio + blocco vero** (D, C).
3. **Aziende con ruoli** (G) e campo «azienda».
4. **Automazioni** (E): inizio «traguardo creato», `createTask` ricco,
   «chiedi una decisione», «registra decisione», «aggiorna task».
5. **Drive per traguardo + creazione cartelle Google** (F).
6. **«Accedi con Stubwise»** (H).
4b. **Claude su task senza codice** (J): dipende dalle fette 1c/1e
    (valori, con lo stato bozza) e 4 (automazioni).
7. **API/webhook in blocco** (I) — in realtà cresce con ogni fetta; qui solo
   la lettura in blocco e la verifica finale per l'app Wilco.

Poi, fuori da questo repo, l'app Wilco.

## Domande chiuse (14 dic 2026)

Decise dal maintainer:

- **Il blocco si eredita** dal padre: una sotto-task di una task bloccata è
  bloccata *(maintainer)*. Prerequisito: una task ha al massimo un padre, e i
  legami padre/figlia e «bloccata da» non formano cicli.
- **Ogni chiusura sblocca**, anche «scartata» *(maintainer)*. Il «Non
  approvato» di Wilco si esprime lasciando aperta l'Approvazione.
- **Il legame «bloccata da» lo toglie chi modifica la task, come oggi**
  *(maintainer)*: il blocco si può aggirare togliendo il legame, e resta
  traccia nella storia. L'anti-obiettivo «un blocco aggirabile da una porta»
  vale per i cambi di STATO, non per la rimozione del legame.
- **I campi di un traguardo li legge chi vede il traguardo** (ogni membro
  del progetto) *(maintainer)*: nessun permesso per gruppo di campi.

Decise da Claude (orchestratore), confermabili:

- Campi custom: niente ricerca testuale né semantica in v1 (la colonna di
  ricerca è generata da titolo e corpo); Claude li LEGGE attraverso la vista
  della task, la scrittura da Claude arriva in una fetta successiva col
  catalogo delle azioni e i suoi test.
- Copia dei gruppi fra progetti: più avanti, come «copia da progetto»; mai un
  modello «wilco» nel codice (anti-obiettivo).
- PAT come ponte per l'app Wilco: sì, senza «via Wilco».
- «Aziende» nella UI, l'API pubblica resta `client`/`clientId`.

## Correzioni dalla revisione contro il codice (14 dic 2026)

Il design va letto con queste correzioni; i piani partono da qui.

- **Tipi di ticket**: l'enum ha cinque valori (`bug|feature|task|feedback|
  review`), la UI ne mostra tre (`packages/shared/src/tasks/types.ts`). Il
  triage e la PATCH riscrivono `tickets.type`: un `task_type_id` vale solo
  con `type = 'task'`, e quando il tipo cambia lo azzera un trigger (un CHECK
  farebbe fallire il triage). FK composta `(task_type_id, project_id)` come
  `client_id`.
- **Sotto-task** = riga di `ticket_links` con `kind = 'parent'`, non una
  colonna; oggi il DB non impone un solo padre né controlla i cicli (né per
  `parent` né per `blocks`).
- **Richieste di decisione esistono già** (`decision_requests`,
  `apps/server/src/services/decisions.ts`, `POST /api/tasks/:id/decisions`):
  il passo «chiedi una decisione» si costruisce su quelle, spostando
  `askDecision` dove anche il worker può usarla (`@stubwise/notifications`).
  La risposta non entra da sola nel registro decisioni: lo fa il passo
  «registra decisione».
- **Automazioni**: oggi nessun passo cambia lo stato di una task; i campi
  della task nei filtri non hanno tipo né traguardo; `wait` aspetta solo task
  della stessa esecuzione. Il flusso 2 di Wilco richiede anche un passo
  «trova la task del traguardo con tipo X».
- **Traguardi**: nessuna storia, nessun evento webhook (`milestone.*` non
  esiste), nessuna pagina nel desktop (solo selettori, Timeline e blocco
  della Home). La data del traguardo è un `timestamp`, `due_date` una `date`:
  le date relative vanno calcolate al giorno, attenzione ai fusi.
- **Google**: Stubwise scrive già su Google (`gmail.modify`,
  `calendar.events`); è in sola lettura solo sul Drive. Aggiungere
  `drive.file` fa chiedere un nuovo consenso a tutte le caselle collegate
  (non blocca nessuno). **Con `drive.file` non si crea dentro una cartella
  madre scelta dall'utente** se non l'ha creata Stubwise o non è passata dal
  Google Picker: va provato prima del piano della fetta F.
- **«via <app>»**: `via_client` ha un CHECK che ammette solo `claude_code`
  (migrazione 0237); va allargato nella fetta H.
- **Blocco vero, porte**: oltre a web/app/API/MCP, lo stato cambia da card
  «Sembra fatta», proposte «Già fatta», webhook delle PR (merge → done),
  pipeline (avvio del run, PR aperta), triage, intake, trasloco e cambio di
  famiglia degli stati. Proposta per il piano: trigger nel DB come autorità
  più una verifica preventiva nei servizi per dare 409 puliti (e in
  `startRun`, prima di accodare); contano le transizioni verso `active` e
  verso `closed`, non fra due stati `active`. Da decidere nel piano: fatti
  esterni (merge su GitHub), bloccante invisibile a chi agisce, concorrenza.
- **API**: `GET /api/tasks` ha un tetto di 2000 senza cursore; lo stato si
  scrive da `/api/tickets` e da `/api/tasks`, ogni regola va su entrambe; il
  409 nuovo va nella nota di `changes.json`.

## Fetta 1, divisa *(scelta di Claude)*

La fetta 1 (A+B) è troppo grande per una PR. Diventa:

1. **1a — Tipi di task** da cima a fondo: tabella, regola sul tipo, filtro e
   colonna, MCP, impostazioni e dettaglio nel desktop (finto e vero).
2. **1b — Definizioni dei campi**: gruppi e campi, impostazioni del
   progetto.
3. **1c — Valori sulle task**: tipi semplici, storia, webhook.
4. **1d — Valori sui traguardi**: con la superficie nuova del traguardo nel
   desktop.
5. **1e — Tipi «tabella» e «persona»** (con i segnaposto `hidden-<n>`).

Il tipo «azienda» va con la fetta G; campi nei filtri e in `createTask` con
la fetta E.
