# Chiusure fra thread e chiusura per azione

Due parti: (A) una mail inviata chiude una proposta di un altro thread;
(B) una mail chiude solo ALCUNE azioni di una proposta, e la card resta con
le altre. Le due parti si combinano (un'azione si chiude anche da un altro
thread).

# Parte A — Chiusure fra thread

9 dic 2026. Parte dal ramo `fix/descrizione-proposte-chiusure` (54: azioni con
descrizione nel titolo della voce, `reason` prima di `confidence`, regola del
titolare «in prima persona = esplicito»). **Si implementa dopo il suo merge.**
Invarianti di riferimento: `docs/invariants/closures.md`.

## Il problema

> «Non è solo relativo a stesso thread, inoltri od ecc, se in una email
> qualcuno mi scrive che c'è da fare una cosa e in un'altra email con altri
> destinatari io dico che è fatta va chiusa la proposta, mi sembra così ovvio»
> (il maintainer).

Caso reale: la proposta WIL2 (`2b6f9c4a`, «Fissare incontro di follow-up con
Trustpilot») nasce dall'inoltro di Andrea Mangilli (4 dic, thread
`1a240fc249a47bc3`, una sola mail). Il titolare risponde «Organizzato per
Mercoledì alle 10.» nel thread originale con Sandretti (`1a2412016da7af77`),
nella stessa casella. Oggi la proposta non si può chiudere, perché tutte e tre
le strade guardano solo il thread:

- la classificazione mostra solo `closureTargetsOfThread`;
- la rilettura guarda solo le risposte dello stesso thread;
- la rivalidazione dello scrittore risponde `not_in_thread`;
- il backfill non mette la mail fra le prove di WIL2: `threadMessagesOf`
  prende il thread d'origine, più un'altra casella solo per Message-ID.

## 1. Quali mail chiudono una proposta di un altro thread

Una mail M chiude da sola una proposta P di un altro thread solo se valgono
tutte e cinque le condizioni. Lo decide il CODICE, nello scrittore
(`revalidateTarget` con fonte `email`, nel ramo «non è del thread»):

1. **M è INVIATA dal titolare della casella.** Lo dice l'etichetta `SENT`
   (`isSentByMailbox`), mai il `From`.
   - È questo che rende accettabile lasciare il thread. La regola dello
     stesso thread esiste perché il Message-ID lo sceglie chi manda la mail,
     e un estraneo può legarsi a un thread altrui.
   - L'etichetta `SENT` invece la mette Gmail, e solo su ciò che parte da
     quell'account. Una mail ricevuta da un altro thread resta come oggi:
     non chiude.
2. **Il titolare di M è fra i destinatari di P** (`email_proposal_recipients`),
   quindi P è già pubblicata (`proposed`).
   - Vale per qualunque casella del titolare, non solo per quella della mail
     d'origine. Chi chiude è una persona che vede la proposta, e un utente
     con due caselle che risponde dall'altra è lo stesso caso.
   - Serve anche alla privacy: il prompt di M mostra solo proposte che il
     titolare vede già.
3. **M è successiva alla mail d'origine di P**: `received_at` di M maggiore
   del `received_at` di `email_proposals.email_message_id`. È la stessa
   «nascita» del backfill.
4. **Stesso progetto.** Il progetto di P sta in `scope_project_ids` di M.
   - È l'attribuzione che la classificazione scrive anche su una inviata che
     non propone niente: il campo `projects`, «solo se la mail ne parla».
   - La transazione che lo scrive precede `resolveFromRun`, quindi lo
     scrittore lo trova già.
   - Nella copia gemella (`readingOf`) i campi vengono copiati dalla lettura
     esistente prima delle risoluzioni.
5. **P supera il resto della rivalidazione**, invariato: proposta ancora
   aperta, `reopened_before`, ammissione della fonte.

Una fonte che è nel thread ma solo per Message-ID resta
`not_same_mailbox_thread`, come oggi. Le task e le richieste di altri thread
restano escluse: la decisione riguarda le proposte (domanda 1).

## 2. Le candidate nel prompt di una inviata

Nella classificazione di una inviata, accanto alle voci del thread c'è un
secondo elenco, «Open proposals of other conversations», con id `X1`… mappati
in codice.

- **Quali proposte**: quelle che rispettano 2 e 3, appartengono ai progetti
  candidati della mail e non stanno già nel thread.
  - I candidati sono quelli che la classificazione calcola già, al più 10.
  - Ordine: dalla più recente, al più **10** e con mail d'origine negli
    ultimi **30 giorni**.
  - Non escludiamo prima del run le proposte i cui progetti il modello poi
    non attribuisce: ci pensa la condizione 4, che lo scrittore ricontrolla.
- **Il testo**: lo stesso `proposalClosureTitle` (azioni con descrizione, poi
  il contesto, tetto 400), fra i delimitatori. Un `X` sconosciuto si scarta.
- **Il costo**: al più 10 righe da circa 100 token, quindi circa 1k token in
  più, e solo sulle inviate che hanno candidate. Nessun run in più. Su
  Haiku, trascurabile.
- **L'istruzione**: chiude solo ciò che la mail dice fatto di quella cosa
  precisa. Restano la regola del titolare di 54 e il `reason` obbligatorio.
  Una mail che parla d'altro dello stesso progetto non chiude niente.

## 3. Le tre strade

- **Classificazione di una nuova inviata.** È la §2. Le risoluzioni `X`
  passano da `applyResolutions` con M come fonte, come le altre. La strada
  «solo risoluzioni» (`readingOf`) mostra anche le `X`: è proprio il caso di
  una inviata.
- **Rilettura di una proposta nata tardi.** Oltre alle risposte del thread,
  vede le inviate di un destinatario della proposta in ALTRI thread che
  rispettano 3 e 4, sono ammesse e hanno `classification_state = 'done'`.
  Ne prende le più recenti, al più `CLASSIFY_THREAD_MESSAGES`, segnate
  «(another conversation, sent by the mailbox owner)». Ogni gruppo con lo
  stesso `by` passa da `applyResolutions` con quella mail come fonte.
- **Backfill.** `threadMessagesOf` aggiunge un terzo ramo con le stesse
  inviate della rilettura (dopo la nascita, ammesse, stesso progetto in
  `scope_project_ids`).
  - Una prova così, con `high`, chiude con fonte `email` per la strada della
    posta, non come card `other_thread`.
  - Le inviate prima della #188 entrano solo se il passo `admitSentMails`
    le ammette. Il passo oggi guarda solo il thread d'origine: va allargato
    allo stesso insieme, sennò la mail di Trustpilot del 4 dic resta fuori.
- **La nota di rilascio** non cambia.

## 4. Sicurezza: cosa resta e cosa si aggiunge

Lasciare il thread toglie la difesa più forte, cioè la voce sta nella
conversazione. Al suo posto vengono **le condizioni 1–4 nel codice**, perché
l'autore autenticato è la persona che vede la proposta. Restano:

- solo `high`, con `reason`;
- i tetti per mail (2) e per thread (2 in 24 ore, sul thread di M);
- la rivalidazione dentro la transazione;
- `reopened_before`;
- «Chiuse da sole» con «Riapri», e l'annullamento fedele.

In più, due freni pensati per gli errori del modello, non per un attaccante:

- **Al più 1 proposta chiusa fra thread per mail** (deciso, non 2 come il
  tetto della posta). Il tetto 2 per mail resta in tutto: una mail che dice
  «fatto» in un altro thread chiude una cosa, non due.
- **Nessuna chiusura quando nello stesso run sono `high` due o più proposte
  `X` diverse** (più azioni della stessa proposta, parte B, non contano).
  Si chiude solo se l'`X` `high` è uno solo. Due candidate simili
  («incontro con Trustpilot» e «incontro con Trustpilot per il rinnovo»)
  con la stessa mail sono il caso in cui la scelta è un tiro di dado.
  L'obiettivo del maintainer resta, perché il caso normale (una sola
  candidata che corrisponde) si chiude da solo.

Il `low`, e il caso con più `high`, oggi non fanno niente su una proposta.
Si può invece mostrare «Sembra fatta · mail» sulla card, con lo stesso
`seemsDoneBy` dei rilasci e `suggestClosure` con fonte `email` (domanda 2).

## 5. Invarianti, test, golden

**`closures.md`.** «Una voce che non è del thread non si chiude MAI da sola»
diventa: «…salvo una proposta e una mail INVIATA da un suo destinatario,
successiva e dello stesso progetto». Va aggiunta una sezione «Fra thread» con
le condizioni 1–4, i due freni, le tre strade e la copia gemella. La difesa
di oggi (`resolutions` accetta solo id del thread) diventa «id del thread o
`X` dell'elenco fra thread».

**Test dello scrittore** (rossi prima). Su una proposta di un altro thread:

- chiude con una inviata del destinatario dopo l'origine, dello stesso
  progetto;
- è rifiutata se la mail è ricevuta e non inviata;
- è rifiutata se il titolare non è destinatario;
- è rifiutata se la mail è precedente all'origine;
- è rifiutata se il progetto non è in `scope_project_ids`;
- è rifiutata se la fonte non è ammessa.

**Test del worker.**

- L'elenco `X`: il tetto, i 30 giorni, nessuna proposta di un progetto non
  candidato o di cui il titolare non è destinatario.
- Il freno «al più 1» e quello «due `high` → niente».
- La rilettura e il backfill vedono l'inviata dell'altro thread.
- `admitSentMails` allargato.

**Golden `closures`.** Due scenari nuovi, ×3 ciascuno:

- **`cross-thread`**: il caso Trustpilot. Una proposta da un inoltro, e il
  titolare scrive «Organizzato per mercoledì alle 10.» in un altro thread
  con altri destinatari. Si asserisce sul DB: proposta `actioned`, riga
  `closures` automatica con fonte la inviata.
- **`cross-thread-negative`**: stesso progetto, e un'inviata in un altro
  thread che parla d'altro («Ti mando il preventivo aggiornato»). Si
  asserisce che la proposta resta aperta e che non c'è nessuna riga.

# Parte B — Chiusura per azione

## Il problema

Caso reale: la proposta MEE `e1778c8a` ha tre azioni.

1. task «Verificare invio mail automatica al publisher»;
2. richiesta «mail col link anche in pubblicazione manuale»;
3. richiesta «data inizio pacchetto = data di promozione».

Nel thread:

- la 1 è fatta: il titolare risponde il 3 dic alle 16:28, alle 17:26 arriva
  l'avviso arancione, poi Elena scrive «Mi sembra perfetto!»;
- la 2 esiste già (Elena: «ah ok»);
- la 3 è aperta (Elena: «mi consulto con Michela», poi silenzio).

Oggi una chiusura riguarda la proposta INTERA, quindi questa giustamente
resta aperta. Il maintainer vuole che si chiudano da sole la 1 e la 2 e che
la card resti con la sola 3.

## B1. Come il modello indica le azioni: un id per azione

Una proposta con due o più azioni si mostra con una riga per azione: `P1.1`,
`P1.2`, `P1.3`. Ogni riga ha il tipo, il titolo con la descrizione (la regola
di 54) e, sotto, il contesto della mail. Una proposta con una sola azione
resta `P1`. In `resolutions` il modello dà un target per azione, ognuno col
suo `reason` e la sua `confidence`.

Scelto rispetto a `P1` con `"actions": [indici]` per tre motivi:

- il `reason` e la `confidence` di 54 diventano per azione, che è proprio
  la granularità del giudizio (la 1 è «fatta», la 3 no);
- la difesa resta la stessa: un id corto mappato in codice, uno
  sconosciuto si scarta, e non c'è un secondo livello di indici da
  validare;
- un target per azione si legge da solo nel log e nei golden.

La mappa porta `{ proposalId, index }`. Chiudere la proposta intera
significa dare `high` a tutte le sue azioni. Vale per l'elenco del thread,
per l'elenco `X` della parte A (`X1.2`), per la rilettura, per il backfill
(`P1.2`) e per la nota di rilascio (un codice per azione nel `RESOLVES`).

## B2. Cosa succede a un'azione chiusa

- **«Già fatta», con lo stesso esecutore di oggi**
  (`mailProposalCloseExecutor`), ma solo sugli indici chiusi:
  - una task nasce chiusa;
  - una richiesta nasce archiviata (vale anche per i backlog item, come in
    «Già fatta» di una persona);
  - `update_ticket`, `comment_ticket`, `record_decision` e `create_milestone`
    si comportano come nella conferma.
  - Ciò che nasce ha la sua riga `closures` (`proposal:<id>`, automatica),
    quindi va in «Chiuse da sole» con «Riapri».
  - Tutte le azioni della stessa mail girano in UN savepoint: o tutte o
    nessuna.
- **La proposta resta `proposed`** finché le resta almeno un'azione aperta.
  - Una colonna nuova, `auto_done` (jsonb, additiva), registra per ogni
    azione chiusa da sola `{ index, byEmailMessageId, at }`.
  - I `results` della proposta si accumulano.
  - `confirmed_indices` non cambia significato: resta la conferma
    terminale di una persona.
- **Quando si chiude l'ultima azione aperta**, la proposta va in `actioned`
  come oggi: esito `already_done`, `auto`, `byEmailMessageId` dell'ultima
  mail.
  - Se l'ultima l'ha decisa una persona («Conferma» o «Già fatta» sul
    resto), l'esito è il suo e `confirmed_indices` contiene gli indici
    chiusi da sole più quelli scelti da lei.
  - `Ignora` sul resto porta la proposta a `ignored`; le voci nate chiuse
    restano dove sono.
- **Ripiego**:
  - una chiusura parziale che fallisce (azione che fallisce, incaricato
    fuori dal progetto…) NON ripiega su `ignored`, perché nasconderebbe le
    azioni residue: la proposta resta com'era, con una riga di log;
  - il ripiego di oggi vale solo quando la mail chiuderebbe tutte le azioni
    ancora aperte;
  - gli errori transitori si rilanciano, come oggi.
- **Rivalidazione per azione**: la proposta è aperta e l'indice non è già
  in `auto_done`. Il resto (thread o condizioni fra thread, `reopened_before`
  della proposta) è invariato. Lo scrittore resta uno, `applyClosure`, con il
  target `email_proposal` più `actionIndices`.

## B3. La card (server e desktop, derivato a lettura)

- La vista della proposta guadagna `autoDone: [{ index, result, at }]`, un
  campo additivo con `.default([])`. Lo si deriva dalla riga
  `email_proposals`, mai dal jsonb della notifica: le card già in inbox lo
  vedono senza riscrivere niente.
- `blockedIndices` include gli indici chiusi. «Conferma», «Già fatta» e le
  modifiche agiscono solo sul resto; il server rifiuta un indice chiuso
  (`invalid_selection`).
- `canAlreadyDone` si calcola sul resto. `canReassign` è falso appena c'è
  un'azione chiusa: spostare su un altro progetto una proposta già eseguita
  in parte separerebbe le voci nate dalla loro proposta.
- Il desktop mostra le azioni residue come oggi. Le azioni chiuse stanno in
  una riga compatta sotto, «Fatte da sole: MEE-41 · MEE-R12», coi link alle
  voci; «Riapri» sta sulla voce (`ItemClosureNote`), come per le nate chiuse.
  Va aggiornato anche il prototipo (dati finti e seme).
- «Chiuse da sole» elenca le voci nate (le righe `proposal:<id>`), non la
  proposta, che è ancora aperta. **Annulla** di una singola azione è il
  «Riapri» della sua voce, che la rimette nello stato aperto del progetto.
  L'azione NON torna sulla card: il lavoro esiste ormai come voce aperta,
  e rimetterlo anche sulla card lo raddoppierebbe.

## B4. I tetti

Contano **per proposta**, non per azione. Una mail che chiude due azioni
della stessa proposta consuma 1 nel tetto per mail e 1 in quello per thread,
come una chiusura intera. Le righe delle voci nate restano fuori dai tetti
(`countsTowardAutoCapSql`); la proposta conta una volta per mail, comunque
siano chiuse le sue azioni. Il tetto serve a limitare le decisioni del
modello per mail, e «la 1 e la 2 di questa proposta» è una decisione sola
sulla stessa conversazione.

## B5. Backfill e rilascio

- **Backfill**: stessi id per azione, stessa strada (`applyResolutions`).
  Il rollback del giro toglie anche le voci in `auto_done` col suo
  `backfill_run_id`, come fa oggi per le nate chiuse.
- **Rilascio**: resta una card. `suggestClosure` sulla proposta con
  `actionIndices`; `seemsDoneBy` porta gli indici, e la card dice «Sembra
  fatta · rilascio X» sulla riga di quell'azione. Nessuna chiusura.

## B6. Invarianti, test, golden

**`closures.md`.** Va scritta una sezione «Per azione» con:

- l'id per azione;
- `auto_done` e la proposta che resta `proposed`;
- il ripiego solo sulla chiusura totale;
- i tetti per proposta;
- `canReassign`;
- Annulla, che resta sulla voce.

L'eccezione di «Una proposta chiusa da sola ESEGUE le sue azioni» diventa
«…le azioni chiuse».

**Test dello scrittore** (rossi prima):

- una chiusura parziale esegue solo quegli indici e lascia `proposed`;
- un indice già chiuso viene rifiutato;
- con l'ultima azione la proposta va in `actioned`;
- un'azione che fallisce in una chiusura parziale non porta a `ignored`;
- i tetti contano 1 per proposta;
- la conferma di una persona dopo una chiusura parziale.

**Server e desktop**: `autoDone` derivato, anche su una card vecchia;
`blockedIndices`; il rifiuto di un indice chiuso; la riga compatta; il seme
del prototipo.

**Golden `closures`**: lo scenario **`partial`** (×3) col caso Meeting Hub,
cioè il thread MEE con le tre azioni e le risposte del titolare e di Elena.
Si asserisce sul DB:

- la task 1 è chiusa;
- la richiesta 2 è archiviata;
- la proposta resta `proposed` con `auto_done` sugli indici 0 e 1;
- nessuna voce nasce per la 3.

## Domande per il maintainer

1. **Solo le proposte, o anche task e richieste aperte di altri thread?**
   Raccomando solo le proposte per ora. Una task ha già i suoi rilasci e la
   sua pagina, e allargare l'elenco `X` a tutte le task del progetto
   moltiplica i falsi positivi.
2. **Se la mail sembra chiudere ma non è certa (`low`, o due candidate
   `high`), mostrare «Sembra fatta · mail» sulla card della proposta, o sulla riga dell'azione?**
   Raccomando di sì. Riusa `seemsDoneBy` dei rilasci, costa poco e lascia
   la decisione alla persona dove il modello non è sicuro.
3. **Un'azione che la mail dice «c'è già» (la 2 di MEE: Elena «ah ok») si
   chiude come «Già fatta», cioè nasce una richiesta archiviata, o si scarta
   senza lasciare voci?** Raccomando «Già fatta». Resta traccia della
   richiesta, e un «Riapri» la recupera se il modello ha capito male. Uno
   scarto silenzioso non si annulla.
