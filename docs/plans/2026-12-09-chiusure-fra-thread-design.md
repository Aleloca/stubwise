# Chiusure fra thread: una mail inviata chiude una proposta di un altro thread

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

- **Al più 1 chiusura fra thread per mail.** Il tetto 2 per mail resta in
  tutto: una mail che dice «fatto» in un altro thread chiude una cosa, non
  due.
- **Nessuna chiusura quando nello stesso run due o più `X` sono `high`.**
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

## Domande per il maintainer

1. **Solo le proposte, o anche task e richieste aperte di altri thread?**
   Raccomando solo le proposte per ora. Una task ha già i suoi rilasci e la
   sua pagina, e allargare l'elenco `X` a tutte le task del progetto
   moltiplica i falsi positivi.
2. **Se la mail sembra chiudere ma non è certa (`low`, o due candidate
   `high`), mostrare «Sembra fatta · mail» sulla card della proposta?**
   Raccomando di sì. Riusa `seemsDoneBy` dei rilasci, costa poco e lascia
   la decisione alla persona dove il modello non è sicuro.
3. **Tetto fra thread: 1 per mail, come proposto, o 2 come il tetto della
   posta?** Raccomando 1. Una risposta che chiude due cose di due
   conversazioni diverse è rara, e lì una card costa meno di una chiusura
   sbagliata che nessuno rivede.
