# Il sito comodo dal telefono — design

10 dic 2026. Decisioni del maintainer in conversazione; dove una scelta è
mia è scritto «(mia scelta)».

## Perché

Il maintainer ha aperto il sito (la nuova app, servita da caddy alla radice:
il renderer di `apps/desktop` in modo «app» web) dal suo iPhone e l'ha
trovato «non pensato per nulla per un utilizzo mobile». Il sopralluogo del
10 dic (26 schermate del prototipo a 390×844, iPhone 15) lo conferma:

- le due colonne di sinistra (binario 64 px + colonna 240 px,
  `layout/AppLayout.tsx`) restano sempre aperte e lasciano al contenuto
  una striscia di ~90 px: nella Posta le righe si leggono «Cen…», «Sm…»,
  nell'Overview del progetto il testo va a capo una lettera per riga;
- le due Planning (personale e di progetto) sono larghe il doppio dello
  schermo (scrollWidth 765 su 393), l'Overview del progetto sfora (433);
- decine di bersagli sotto i 32 px (Calendario 55, Chat del progetto 45,
  Preferenze 462);
- il renderer non ha un formato per gli schermi stretti: le soglie che ha
  sono tutte *larghe* e decidono se due cose stanno affiancate
  (`DOCKED_PANEL_QUERY` 1200, `WIDE_QUERY` di Claude 1440 e del
  Calendario 1200, `PR_PANEL_DOCKED_QUERY` 1024,
  `CREDENTIAL_PANEL_DOCKED_QUERY` 1024, `MAIL_TWO_UP_QUERY` 1400,
  `WEEKS_2_QUERY` 1280 e `WEEKS_3_QUERY` 1440 della Planning,
  `SUPPORT_TWO_UP_QUERY` 1100, `PREVIEW_DOCKED_QUERY` 1400,
  `SIDE_DOCK_QUERY` 1200 della pagina Claude); qualche classe `sm:`/`lg:`
  isolata (`TokensSection`, `AccountSection`, `LookSection`, `ClaudePage`,
  `LinkFolderDialog`, `ServerDetail`) agisce già attorno ai 900 px e va
  ricontrollata col formato compatto.

## Obiettivo

**Ogni schermata che si usa dal Mac si usa comodamente anche dal telefono**
(parole del maintainer: «tutto quello che faccio dal Mac, ogni schermata deve
essere anche comoda da utilizzare da mobile»). Non un sottoinsieme «da
consultazione»: anche scrivere, approvare, mergiare, modificare impostazioni,
editare doc e automazioni.

**Secondo obiettivo, esplicito**: l'adattamento è la **base estetica e di
interazione per rifare l'app iPhone** (`apps/mobile`, che resta un'app
separata e verrà rifatta sul modello della nuova app desktop). Per questo le
regole della sezione «Regole del formato compatto» sono scritte per essere
riprese così come sono da quell'app, non come dettagli del CSS del web.

## Non obiettivi

- **Mac e app desktop non cambiano.** Sopra la soglia tutto resta com'è;
  la finestra Electron ha `minWidth: 1024` (`src/main/index.ts`), quindi il
  formato compatto non può comparire nel desktop.
- Non è l'app iPhone: niente store, niente push native, niente
  funzionamento offline. Aggiungere il sito alla schermata Home è
  possibile (le icone ci sono già) ma non è un obiettivo da curare.
- Non si toglie nessuna funzione dal telefono per semplificare.

## Anti-obiettivi (fallimento anche se «funziona»)

- Una versione ridotta che rimanda al computer («apri dal desktop per
  modificare»).
- Le colonne del Mac rimpicciolite o nascoste dietro un ☰: il maintainer ha
  scartato esplicitamente il menu a scomparsa (opzione B) e l'elenco a
  cascata delle sezioni (opzione C).
- Scorrimento orizzontale della pagina intera, testo minuscolo da
  ingrandire con le dita, un'azione che si può fare solo con il mouse
  (hover, trascinamento, scorciatoia).
- Divergenza fra prototipo e app vera: il prototipo resta la specifica,
  quindi il formato compatto si costruisce **nel renderer condiviso** e si
  vede in `preview:web` come nella build app web.

## Quando scatta

**Formato compatto sotto i 900 px di larghezza** (mia scelta: copre tutti i
telefoni in verticale, quasi tutti in orizzontale, e gli iPad in verticale —
768/810/820/834; sopra, binario + colonna + 596 px di contenuto reggono).
Fanno eccezione gli iPhone Pro Max in orizzontale (932/956 px), che prendono
il formato largo: vedi il registro dei rimandi (corretto l'11 dic dopo la
review della tappa 1). Una costante sola,
`COMPACT_QUERY = "(max-width: 899px)"`, accanto a `DOCKED_PANEL_QUERY` in
`layout/useDetailPanel.ts` o in un modulo suo, letta con `useMediaQuery` e
con la variante Tailwind corrispondente (un `@custom-variant compact` in
`styles/`, così CSS e JS non divergono: la soglia è scritta in un posto).

Il passaggio è dal vivo: ruotare il telefono o stringere la finestra del
browser cambia formato senza ricaricare e senza perdere l'indirizzo.

## Il guscio compatto (decisione del maintainer: opzione A)

### Barra in basso

Le due colonne spariscono; il contenuto prende tutta la larghezza. In basso
una barra fissa con cinque voci: **Home, Posta, Chat, Progetti, Altro**
(le prime quattro sono una mia proposta accettata dal maintainer; si possono
cambiare). Ogni voce riporta i pallini che oggi il binario mostra
(non letti di Chat e Posta, segnali dei progetti sulla voce Progetti).
Toccare la voce attiva riporta alla radice della sezione.

- **Progetti** apre «All projects» (`/projects`, la pagina intera con le
  sue schede). Sopra, dove le workspace ci sono (`workspacesAvailable()`),
  una riga di pillole con le voci della colonna di oggi (`ProjectsColumn`:
  All, una per workspace, No workspace) che filtra la pagina
  (`?workspace=`), e la creazione di una workspace in un «⋯» (corretto l'11
  dic con l'orchestratore: la colonna è un filtro, non un elenco
  raggruppato, e sostituire la pagina avrebbe tolto le sue schede); scelto
  un progetto si va a `/p/$code`.
- **Altro** è una pagina con il resto del binario e della colonna personale:
  Calendario, Drive, Claude, Automazioni, I miei filtri e quelli fissati,
  Planning, My week, **Cassaforte** (solo quando il binario la mostra,
  `useVaultEntry().show`, col suo pallino «waitingMe», che compare anche
  sulla voce Altro), Preferenze, Admin (se visibile), profilo ed esci. È una
  rotta (`/more`, mia scelta), così il ‹ e il tasto indietro funzionano.
- La barra resta visibile nelle schermate di primo livello e nei
  **pannelli di dettaglio**, che si aprono fra la testata e la barra (mia
  scelta). La coprono invece i **fogli** — dialoghi, riquadro di Claude,
  palette, notifiche, composizione di una mail —, che hanno in basso la
  loro barra di scrittura o d'azioni; e si nasconde quando la tastiera è
  aperta su un campo di scrittura (Chat, commenti, editor).

### Barra in alto

Ogni schermata ha una testata compatta: ‹ quando c'è un livello sopra,
titolo, poi **Claude** ✳ (apre il riquadro di Claude, con l'anello che
pulsa mentre risponde e il pallino a risposta finita, come il bottone del
binario — decisione del maintainer), **ricerca** (apre la palette dei
comandi a tutto schermo: è la stessa `CommandPalette`) e **campanella**
(apre `NotificationsPanel` a tutto schermo). Sul Mac questi stanno in fondo
al binario; sul telefono salgono in alto. La *pagina* Claude (lo storico
delle sessioni, `/claude`) sta in Altro.

### Dentro un progetto

`/p/$code/...`: testata con ‹ (all'elenco progetti), codice e nome del
progetto, campanella del progetto. Sotto, le sezioni (`PROJECT_SECTIONS`:
Overview, Tasks, Planning, Requests, Docs, Drive, Chat, Automations,
Releases, Support, Servers, Credentials, Settings — quelle visibili a chi
guarda, come nella colonna di oggi) come **pillole che scorrono in
orizzontale**, con la sezione attiva sempre portata in vista. Gli avvisi
del progetto (coda in pausa, ecc. — oggi in testa alla colonna del
progetto) vanno sopra le pillole.

Le altre colonne contestuali di oggi (le sottovoci della Posta — All mail,
Important, caselle, progetti —, i canali della Chat, l'albero dei Docs, le
sezioni di Preferenze, Admin e Settings, e così le colonne di Claude,
Calendario, Drive e Automazioni) diventano **il primo livello della
loro sezione**: un elenco a tutto schermo da cui si entra, con ‹ per
tornare (mia scelta, la stessa forma per tutte; dove l'elenco è corto e si
cambia spesso, come i filtri della Posta, può bastare un selettore in testa:
lo decide chi costruisce, schermata per schermata).

### Aprire una cosa

Ogni pannello di dettaglio (task, richiesta, brief, thread, impostazioni del
canale, file e anteprima del Drive, sorgente, PR, reparto, membro,
credenziale, richieste d'accesso in attesa, registro d'accesso del progetto:
tutti gli host montati in `AppLayout`) nel formato compatto si apre **a tutto schermo, sopra
la lista, con ‹ per tornare**, come una mail in Mail di iPhone. L'indirizzo
non cambia forma (`?task=`, `?request=`, `?file=`… restano), quindi il
tasto indietro del browser e i link condivisi funzionano come oggi. Il
meccanismo esiste già a metà: `useDetailPanel` distingue «affiancato» da
«sovrapposto» con `DOCKED_PANEL_QUERY`; il compatto è un terzo modo,
«a tutto schermo». `PrPanel` e `CredentialPanel` decidono da soli (1024 px)
e vanno portati sullo stesso terzo modo.

**Il ‹ e il gesto indietro di iOS** (mia scelta, regola per tutti i
livelli): ‹ torna indietro nella cronologia (`history.back()`) quando la
voce precedente è il livello sopra — il caso normale, aperto da una lista —
e naviga al livello sopra negli altri casi (un link condiviso, una pagina
aperta direttamente). Così scorrere dal bordo dopo aver chiuso un pannello
non lo riapre. Oggi chiudere un pannello fa una navigazione nuova che
toglie il parametro (`TaskDetailHost`): nel compatto non basta.

Lo stesso vale per **il riquadro di Claude** (a tutto schermo, con la
conversazione e la barra di scrittura in basso), per i **dialoghi** (New
task, New request, nuova automazione, ecc.: fogli a tutto schermo con
Annulla/Conferma in testa) e per la **riconferma**.

## Regole del formato compatto (la base per l'app iPhone)

Valgono per ogni schermata. Sono anche le regole che l'app iPhone
riprenderà: chi le cambia qui le cambia per entrambe.

1. **Bersagli da almeno 44×44 pt** (la misura di Apple). Un'icona può
   restare piccola, l'area toccabile no.
2. **Niente solo al passaggio del mouse.** Ciò che oggi compare con hover
   (azioni di riga, tooltip con informazioni che non stanno altrove) nel
   compatto è sempre visibile o sta in un menu «⋯» della riga. Un tooltip
   che ripete un'etichetta già visibile si può semplicemente perdere.
3. **Niente solo trascinando.** Ogni trascinamento di oggi (bacheche Tasks e
   My week, Planning, editor della Home, ordine degli stati, albero e blocchi
   dei Docs, provider dell'AI, spostamenti nel Calendario) ha un'alternativa
   con un tocco: un menu «Sposta in…»/«Sposta su/giù» o un selettore. Il
   trascinamento al tocco può restare dove funziona bene, ma non è mai
   l'unica strada.
4. **Niente solo con la tastiera.** Le scorciatoie restano, ma ogni azione
   che ha una scorciatoia ha anche un bottone raggiungibile.
5. **La pagina non scorre mai di lato.** Ciò che è largo di natura (griglie
   per giorno, tabelle con molte colonne) cambia forma — righe a scheda, un
   giorno alla volta — oppure scorre di lato **dentro il suo riquadro**,
   con l'inizio e la fine visibili, mai trascinandosi dietro la pagina.
6. **Tabelle → elenchi di schede**: una riga per elemento, il dato
   principale in grande, due o tre dati secondari sotto, il resto nel
   dettaglio.
7. **Campi di testo a 16 px o più** (sotto, Safari di iPhone ingrandisce la
   pagina quando ci entri).
8. **Aree sicure**: `viewport-fit=cover` nel meta viewport e
   `env(safe-area-inset-*)` sulla barra in basso, sulla testata e sui fogli,
   così niente finisce sotto la tacca o la barra di Home.
9. **Una colonna sola**: ciò che sul Mac sta affiancato (lista + dettaglio,
   flusso + pannello, mese + giorno) nel compatto sta uno dopo l'altro o uno
   sopra l'altro.

## Le schermate

Il guscio e i pannelli sistemano da soli buona parte del danno; poi ogni
schermata va rifinita. Dove la forma compatta non è ovvia la scrivo qui
(mie scelte, salvo dove detto); il resto lo decide chi costruisce seguendo
le regole sopra.

- **Planning** (personale e di progetto): oggi una griglia persone ×
  settimane larga il doppio dello schermo. Compatto: **una settimana alla
  volta** (selettore delle settimane in testa, che scorre di lato dentro il
  suo riquadro), le persone una sotto l'altra con il loro carico, «To plan»
  come elenco a sé raggiungibile da un bottone, e «Plan for…» col tocco (il
  menu di oggi, persona e settimana) invece del trascinamento. *Corretto
  l'11 dic: la Planning pianifica per settimana, non per giorno; vedi
  `docs/plans/2026-12-11-web-mobile-tappa3-plan.md`, punto A.*
- **Tasks e My week** (bacheche): compatto **a elenco raggruppato per
  stato** (o per giorno), con lo stato cambiabile dal dettaglio o da «⋯».
- **Calendario**: compatto parte dalla **vista giorno**; il mese si apre
  come selettore dalla data nel titolo. Creare e spostare un evento dal
  foglio di modifica o da «Move to…», non trascinando. *Corretto l'11 dic:
  non c'è una vista agenda, e non se ne fa una nuova; vedi
  `docs/plans/2026-12-11-web-mobile-tappa3-plan.md`, punto B.*
- **Posta**: elenco → conversazione a tutto schermo → risposta in un foglio;
  le card delle proposte nella conversazione restano complete (scelta del
  progetto, azioni).
- **Chat**: canali → conversazione; i thread a tutto schermo.
- **Docs e Docs di prodotto**: lettura a una colonna; l'albero è il primo
  livello; l'editor a blocchi resta utilizzabile (aggiungere, modificare,
  spostare blocchi con i comandi, non solo trascinando).
- **Automazioni**: elenco, dettaglio, esecuzioni come le altre; il
  costruttore mostra il flusso **in verticale** e il pannello del passo
  selezionato a tutto schermo; la prova idem.
- **Overview del progetto, Home**: schede una sotto l'altra; l'editor della
  Home con «Sposta su/giù».
- **Releases, Support, Servers, Requests, Drive**: elenco → dettaglio.
- **Preferenze, Admin, Settings del progetto**: sezioni come primo livello;
  tabelle (persone, ruoli, audit, membri, consumi) come elenchi di schede;
  i grafici dei consumi alla larghezza dello schermo.
- **Login, registrazione, reset password, setup**: già a colonna singola,
  da verificare con le aree sicure e i campi a 16 px.
- **Cassaforte**: la pagina `/vault` e la sezione Credentials come le altre
  (elenco → dettaglio); la pagina a sé `vault.html` (setup, passkey,
  recupero, kit, abbinamento) va adattata nella tappa 5.

## In che ordine (tappe)

Una PR per tappa, ognuna mergiabile e deployabile da sola (solo caddy):

1. **Guscio**: soglia, barra in basso, testata, pagina Altro, elenco
   progetti, pillole del progetto, pannelli e dialoghi a tutto schermo,
   aree sicure, palette e notifiche a tutto schermo. Dopo questa tappa ogni
   schermata ha già tutta la larghezza.
2. **Il lavoro di ogni giorno**: Home, Posta, Chat, Tasks/My week, task e
   richieste, Overview, Claude.
3. **Pianificare**: le due Planning, Calendario.
4. **Il resto del progetto**: Docs (lettura ed editor), Drive, Releases,
   Support, Servers, Automazioni (costruttore e prova compresi).
5. **Configurare**: Preferenze, Admin, Settings del progetto, Cassaforte
   (`/vault`, Credentials e `vault.html`), ingresso (login & co).

Alla fine di ogni tappa: sopralluogo a 390×844 delle schermate toccate,
come quello del 10 dic, e un giro dal telefono vero del maintainer dopo il
deploy.

## Verifica

- **Controllo automatico** (mia scelta): uno script Playwright sul
  prototipo (`preview:web`) che apre ogni rotta a 390×844 e fallisce se la
  pagina scorre di lato o se manca la barra in basso. Attenzione: `html` e
  `body` hanno `overflow: hidden` e a scorrere è `main[data-zone=work]`
  (e i pannelli), quindi la misura si fa su quelli, non sul documento;
  un riquadro che scorre di lato apposta (regola 5) si dichiara con un
  attributo e la misura lo salta; ogni tappa allarga l'elenco delle rotte coperte (alla fine:
  tutte quelle di `router.tsx`, con un progetto, una task, una mail, ecc.
  aperti). Se costa poco, in CI; se no, a mano prima di ogni PR. Lo decide
  il piano.
- I test esistenti (happy-dom) non misurano il layout: per i comportamenti
  (barra in basso visibile sotto soglia, pannello a tutto schermo, ‹ che
  chiude) si simula `matchMedia`, come già fanno i test di
  `useDetailPanel`.
- Il conteggio dei bersagli sotto i 44 px dello stesso script è un
  indicatore da guardare, non una soglia che fa fallire (alcuni elementi
  piccoli sono legittimi, come i link nel testo).

## Lasciato a chi costruisce

- La forma esatta di ogni schermata dentro le regole sopra, e quando un
  elenco contestuale corto diventa un selettore invece di un livello.
- Icone e animazioni del passaggio fra livelli (rispettando
  `prefers-reduced-motion`, come già fanno Claude e la cronologia dei Docs).
- Come strutturare il codice (un `CompactShell` accanto ad `AppLayout` o
  `AppLayout` che sceglie), purché la soglia stia in un posto e il prototipo
  e l'app vera mostrino la stessa cosa.
- Le stringhe nuove (barra, Altro) in tutte le lingue del renderer.
