# Invarianti e trappole — Posta e calendario (Google)

> Estratto da `CLAUDE.md` (14 ott 2026) per tenerlo sotto il limite di
> dimensione: il contenuto è invariato. I rimandi «sopra»/«sotto», «qui sopra»
> e «vedi la voce …» si riferiscono alla struttura originale: le voci di
> deploy stanno in `docs/operations/deploy-log.md`, le invarianti trasversali
> in `CLAUDE.md` (sezione «Invarianti e trappole»), quelle per area in
> `docs/invariants/*.md`.

- **La proposta CONDIVISA (area 6, F2, D4): chi la riceve, chi la vede, chi
  la decide.** La classificazione (`classify-v2.ts`; dal 29 nov 2026 l'UNICA:
  il flag `MAIL_CLASSIFY_V2` non c'è più) manda OGNI email ricevuta al modello
  — niente cancello d'ammissione, niente liste d'esclusione, niente regole
  della posta (scelte B, C e D del maintainer); `admitted` resta il confine fra
  «classificabile» e «contesto del thread» —, UNA volta per Message-ID, e
  produce una proposta per email e progetto (`email_proposals.rfc_message_id`
  unico col progetto, `audience = mail_recipients`). Il progetto lo sceglie il
  modello fra i candidati dei destinatari (come si scelgono: «I candidati di
  una mail», più sotto); una mail senza candidati si classifica lo stesso
  (l'importanza serve) e non propone niente.
  - **Chi la riceve** (`publish-shared.ts`): i destinatari di ogni copia
    dell'email (mittente, to, cc, mai bcc; i proprietari delle caselle) che
    sono persone di Stubwise (`resolveRecipientUserIds`) E vedono il
    progetto. Un admin la riceve SOLO se è anche destinatario: l'intersezione
    lo esclude per costruzione, non c'è un ramo `if (admin)`. Test NEGATIVI in
    `publish-shared.test.ts`. Decisioni del maintainer: A = (a) un
    destinatario senza casella collegata la riceve e vede l'estratto, mai il
    messaggio (il dettaglio, `/original` e il thread gli sono 404, test in
    `me-mail-proposals.test.ts`); B = (b) l'interruttore della casella decide
    solo se classificare la propria posta, non chi riceve.
  - ⚠️ **La card si consegna con l'audience `mailbox_owner`, UN destinatario
    alla volta**: il nome resta quello del catalogo per kind
    (`google.proposal`), ma qui vuol dire «solo questa persona, mai gli
    admin», non «proprietario della casella». Chi legge una card condivisa
    non deduce la proprietà della casella: `sourceProposalId` viene da
    `email_proposal_recipients`, il vecchio esecutore non la trova (cerca per
    `proposal_notification_id`), dettaglio e originale filtrano sul
    proprietario.
  - **Chi la vede e la decide**: un destinatario registrato in
    `email_proposal_recipients`, col progetto visibile ADESSO; una proposta
    PASSATA anche chi nel progetto ha il permesso di OGNI sua azione. Il primo
    che decide la chiude per tutti (riga `FOR UPDATE`, stato ricontrollato,
    tutte le card chiuse); conferma parziale e modifiche dei soli campi
    consentiti; tutto o niente. Una task nata da qui ha `source = email`:
    contenuto da fuori per la regola «almeno B».
  - Le proposte di PRIMA (`mailbox_owner`, per casella, e le card di
    smistamento `email_triage`) non nascono più, e la migrazione 0249 ha
    chiuso SCADUTE quelle ancora aperte, con le loro card. Si vedono ancora in
    `/api/me/mail/proposals`, solo dal proprietario, in SOLA LETTURA
    (`mail-proposals-legacy.ts`: nessun `can*`, decidere risponde
    `already_handled`; scelta (b) del maintainer, 29 nov 2026). La lettura si
    toglie in un rilascio futuro.
  - **«Quale progetto?»** (review F2, 12 nov 2026): la ricevono i
    destinatari che vedono ALMENO UNO dei progetti incerti, e ognuno ha la
    SUA card con i soli progetti incerti che vede (`publish-shared.ts`). Lato
    server vederla e deciderla segue la stessa regola
    (`proposalPermissionsOf` in `mail-proposals.ts`), e la vista non porta
    l'id dei progetti che chi guarda non vede. Dall'inbox l'indice
    dell'opzione si legge sulla mappa che la card MOSTRA (`event.actions`),
    non ricalcolato dalla classificazione. Dal 4 dic 2026 la risposta può
    essere anche un progetto FUORI dai candidati: vedi «I candidati di una
    mail», punto 4.
  - **Invisibile = inesistente anche nei thread**: lo scope di un messaggio
    nasce dai candidati di TUTTI i destinatari, quindi può contenere
    progetti altrui. Elenco, filtri `project`/`noProject` e dettaglio
    intersecano coi progetti di chi guarda (`visibleScopeSql` in
    `me-mail.ts`).
  - ⚠️ **Limite accettato: il PROMPT vede i candidati di tutti i
    destinatari.** `loadCandidateProjects` mette nel prompt titoli delle
    task aperte e nomi dei membri dei progetti di cui è membro un
    QUALUNQUE destinatario: servono alla scelta (il progetto, l'incaricato,
    il ticket). Il rischio è che un testo GENERATO li riporti a chi non vede
    quel progetto: le azioni sono per progetto (una proposta = un progetto,
    ricevuta solo da chi lo vede), mentre il `summary` è condiviso, quindi
    il prompt gli vieta di citare task e persone dei candidati (test in
    `classify-v2.test.ts`). È un divieto al modello, non una garanzia: chi
    aggiunge al riassunto un uso nuovo (una superficie che lo mostra fuori
    dalla proposta) riapra questa voce. Dal 4 dic 2026 i candidati possono
    essere anche progetti che un destinatario full admin vede senza esserne
    membro (al più 4, «I candidati di una mail»): il limite vale anche per
    loro.
    **Riaperta il 10 dic 2026: il riassunto esce sulla card.** La vista
    della proposta porta `summary` (`buildView` in
    `apps/server/src/services/mail-proposals.ts`), e il desktop e
    `list_mail_proposals` lo mostrano sulla «Quale progetto?», dove non ci
    sono azioni a descrivere la mail. Il server lo manda SOLO sulle
    «Quale progetto?» (su una proposta con azioni è null per tutti, anche
    per i destinatari: il riassunto potrebbe nominare task di un progetto
    che chi guarda non vede, e lì le azioni bastano), e solo: (a) a chi
    vede la mail, alle stesse condizioni dell'estratto (un non destinatario
    che vede una proposta passata non lo riceve, né chi non ha la copia
    dell'email di una riunione); (b) a chi vede TUTTI i candidati (gli
    stessi che `seenOf` gli lascia): chi ne vede una parte riceve null.
    Stessa regola nel prototipo (`viewOf` in `data/mail/proposals.ts`).
    Test in `me-mail-proposals.test.ts` («il riassunto (10 dic 2026)» e i
    negativi in «passare»). ⚠️ Limiti accettati: la regola guarda i
    candidati INCERTI (`choose.projectIds`), non tutti i progetti che il
    prompt ha visto (quelli degli altri destinatari, che il divieto al
    modello resta l'unica difesa a coprire); e un candidato che non vede
    più nessuno (eliminato) spegne il riassunto per tutti, scelta
    prudente. Una superficie nuova del riassunto riapra di nuovo questa
    voce.
  - **Una classificazione per Message-ID anche fra copie in attesa**: fra le
    copie della stessa email ancora da classificare guida quella con l'id
    più basso, le altre la copiano al giro dopo (`classifyNewMessagesV2`).
- **Con le proposte spente una casella si LEGGE; si spengono solo le
  proposte (decisione del maintainer, 12 nov 2026, area 6).** Il claim del
  poller e l'indice `google_accounts_due_idx` guardano solo `disabled_at`;
  `runAccountTick` salta la classificazione e la pubblicazione (posta,
  calendario, smistamento, azioni automatiche delle serie) quando
  `proposals_enabled` è falso — test NEGATIVO in `poller.test.ts`
  («proposte spente: si legge, non si propone»: messaggi ed eventi ingeriti,
  zero `email_proposals`, zero notifiche, il runner mai chiamato).
  Riaccese, `google_accounts.proposals_since` (scritto dal PATCH solo nel
  passaggio da spente ad accese, e alla PRIMA connessione della casella,
  revisione della #164) è il TAGLIO: la posta con `created_at` o
  `received_at` precedente resta `new` e non si classifica mai
  (`classify-v2.ts`), così riaccenderle non sforna proposte sulla posta già
  letta, e collegare una casella non le sforna su mesi di posta ricevuta. Il calendario non
  ha taglio: un appuntamento propone solo se futuro e nella finestra, come al
  primo collegamento. Chi aggiunge una fase che propone la mette sotto lo
  stesso `if`, e chi aggiunge un percorso di classificazione mette lo stesso
  taglio.
- **Il calendario con TUTTI gli eventi (area 6, F3b): un evento VISTO non è
  un CANDIDATO.** Il worker salva ogni evento della finestra del calendario
  principale (tranne `workingLocation` e `birthday`); solo una riga con
  `proposal_candidate` può diventare una proposta, e la fase delle proposte
  lo filtra in SQL, anche per le occorrenze delle serie accese.
  - **Il candidato** (la dottrina nuova, l'unica dal 29 nov 2026): un
    invitato o l'organizzatore, escluso il proprietario, membro esplicito di
    UN progetto (`projectBy: model`), calcolato per lotto. Niente regole della
    posta: una riunione con soli esterni non propone niente, nemmeno se il
    dominio del cliente era nelle regole di un progetto (scelta D del
    maintainer, effetto voluto). Un candidato non torna indietro. Con più progetti un evento
    SINGOLO è candidato SENZA progetto e il progetto lo sceglie il modello,
    o lo chiede la «Quale progetto?» condivisa (lotto 9, voce 2 (a): la voce
    «Il progetto di un appuntamento con più candidati» più sotto); le
    occorrenze delle serie con più progetti restano senza proposta.
  - **Le due linee di base**: il primo giro completo dopo il deploy
    (`calendar_baseline_at`; il syncToken azzerato forza il resync) e il
    primo giro con la dottrina nuova (`calendar_v2_baseline_at`) chiudono
    (`baseline`) ogni riga che vi DIVENTA candidata. Senza il flag, una
    casella con la seconda ancora vuota la fa al primo giro completo. Una casella collegata
    dopo il deploy nasce con la prima già fatta. Chi aggiunge un percorso
    che fa nascere candidati gli metta la stessa linea di base.
  - **La potatura** (`pruneOldCalendarEvents`): via le righe prima di −31
    giorni senza una proposta aperta; una proposta aperta su un evento
    vecchio si chiude `expired` (riga e card insieme) e se ne va al giro
    dopo. Con l'orologio del giro, come la finestra.
  - **`range?fields=summary`** è la lista leggera e senza le cancellate;
    senza il parametro `range` resta quello di prima, perché web e app
    leggono ancora i campi pesanti da lì.
  - Le proposte del calendario stanno anche in `/api/me/mail/proposals`
    (`kind: calendar`), decise dalla loro card. Dal lotto 9
    (voce 2 (d)) quelle degli eventi SINGOLI sono condivise fra gli
    invitati (audience `event_invitees`, la voce più sotto); le occorrenze
    delle serie e le proposte di prima restano `mailbox_owner`.

- **Una BOZZA di Gmail non è posta (23 dic 2026).** Il poller salta ogni
  messaggio con l'etichetta `DRAFT` (`isDraft`), nel ramo incrementale, nel
  resync e nel contesto del thread, prima delle automazioni: senza `SENT`
  passerebbe per posta ricevuta e il classificatore leggerebbe una richiesta
  della casella come una richiesta fatta a lei. La versione spedita arriva da
  sola con `SENT`.
- **Il team SOLO in copia di una richiesta ad altri non è lavoro (23 dic
  2026).** Il prompt di una mail ricevuta mostra `To` e `Cc` con le persone
  di Stubwise segnate `(team)` (`resolveTeamAddresses`, la regola di
  `resolveRecipientUserIds`: chi è destinatario e chi è del team non
  divergono). Quando il `To` ha almeno un indirizzo e nessuno è del team, e
  in `Cc` ce n'è almeno uno (`teamOnlyInCc`), entra `CC_ONLY_RULE`: niente
  proposte, salvo una richiesta esplicita anche a una persona del team. Il
  giudizio resta del modello (una regola dura nel codice perderebbe i casi
  veri), la condizione la calcola il codice. Un `To` vuoto (copia nascosta,
  una lista) non la attiva. La classificazione è UNA per tutte le caselle
  che hanno la mail: «solo in copia» vale per il team, non per la casella.
- **Scrivere la posta (area 6, F3): bozze di Gmail, invio trattenuto, e
  Claude che PROPONE ma non manda mai.**
  - **Le bozze sono bozze di Gmail** (D7): `mail_drafts` tiene ciò che Gmail
    non sa e la copia dell'ultimo salvataggio (l'elenco non chiama Google).
    Una bozza cambiata da Gmail nel frattempo non si sovrascrive in
    silenzio: 409 `draft_changed`, e solo il gesto «Tieni la mia»
    (`overwrite: true`) scrive sopra. Bozze e invii sono di chi scrive: il
    suo id nella WHERE, una riga altrui è 404.
  - **Invia = una riga `mail_outgoing`, 10 s, e il worker la manda**
    (`mail-sender.ts`): claim `queued → sending` con SKIP LOCKED, MAI un
    ritentativo automatico (Riprova è un gesto), e all'avvio una riga
    rimasta `sending` diventa `failed`/`interrupted`, mai rimandata (non si
    sa se Gmail l'abbia mandata). I controlli (destinatari, indirizzi,
    allegati, casella, scope, file del Drive ancora visibili) stanno PRIMA
    di accodare.
  - ⚠️ **Annulla ferma SEMPRE l'invio entro i 10 s** (correzione di 46): la
    riga va a `cancelled` per prima, sulla riga bloccata. Se lo slot è di
    un'altra bozza, il contenuto torna NON salvato (`unsaved`) e la copia di
    Stubwise se ne va; la bozza resta fra quelle di Gmail. Nessun esito
    della bozza lascia partire un'email annullata — chi tocca `undoSend` non
    reintroduca un rifiuto che lasci la riga `queued`.
  - **La posta mandata entra solo in un thread già noto o se l'ha mandata
    Stubwise** — e da lì, dal 3 dic 2026 (decisione del maintainer), si
    tratta IN TUTTO come la ricevuta: entra AMMESSA (`admitted = true`,
    `status = 'new'`), si classifica, può proporre e chiudere le voci del
    thread (`resolutions`). Prima entrava come contesto e non si
    classificava mai (vedi «Il CONTESTO del thread…» qui sotto).
  - **Un file del Drive allegato è un riferimento**, riletto a ogni
    salvataggio e ricontrollato a Invia col permesso di chi scrive: chi non
    vede più il progetto (o il file è eliminato) riceve
    `attachment_unavailable`, mai i byte.
  - **Un allegato di un'email entra nel Drive, e SOLO lì** (29 nov 2026,
    `POST /api/me/mail/:source/:id/attachments/:index/save-to-drive`): il
    server lo scarica da Gmail con l'account della casella, in memoria, e lo
    carica nel Drive del progetto con `uploadDriveFile`. Nessun'altra copia:
    `email_bodies.attachments` resta nome e tipo, nessuna tabella o oggetto
    di passaggio. Lo fa solo il proprietario della casella (`mailbox_owner`,
    mai un admin: 404 come una casella che non c'è) con `drive.upload` nel
    progetto, e i controlli vengono PRIMA di parlare con Google: anche lo
    storage, l'interruttore degli allegati, la casella non disattivata, il
    peso dichiarato da Gmail (oltre 100 MB: 413 senza scaricare) e al più
    due salvataggi in volo per persona (i byte stanno in memoria fino al
    Drive). Test negativi: `me-mail-save-to-drive.test.ts`.
    **Contenuto esterno nel Drive** (revisione della #162, M5): l'allegato
    lo ha scritto chi ha mandato l'email, fuori dal team. Nel Drive diventa
    un file come gli altri: il worker ne estrae il testo e Claude lo legge e
    lo cita. È contenuto NON FIDATO come il corpo di un'email, e chi tocca
    la lettura dei file del Drive da parte di Claude lo tratti così.
    **TOCTOU** (M6): i permessi si controllano prima del download, che può
    durare; un `drive.upload` tolto o una casella scollegata in quei secondi
    non fermano il salvataggio già partito. Accettato: l'esito è lo stesso
    di un salvataggio fatto un attimo prima.
  - **La firma di Gmail si legge con `gmail.modify`**
    (`users.settings.sendAs`), mai con `gmail.settings.basic` (ristretto, e
    serve solo a scrivere le impostazioni). Il server la mette nel MIME a
    ogni salvataggio, sotto il corpo e prima della citazione, una volta sola;
    non entra mai in `body`. La copia sulla casella serve al compositore.
  - **La bozza di Claude è solo un testo** (`mail-claude-draft.ts`): legge
    con gli occhi di chi chiede (la sua casella, i progetti attribuiti che
    vede, le task aperte), il testo delle email e i titoli delle task stanno
    in blocchi delimitati con `<`, `>` e `&` scappati e dichiarati DATI; non
    salva e non manda niente.
  - **`fillMailBody` è SEMPRE B e non manda mai**: B perché dichiarata e
    perché senza inverso; nella transazione (e a secco) solo letture; Gmail
    è un seguito dopo il commit, e se fallisce lo dice
    (`claude_actions.effect_failure = mail_not_saved`, nella vista dei
    gruppi) invece di un «fatto» falso. Il test sul sorgente del catalogo
    vieta `sendDraftLater`, `sendDraft` e `retrySend`.
- **Nessuna scrittura verso Google senza un gesto della persona, e lo stato
  locale solo dopo il sì di Google (area 6, F1.3).** La prima scrittura è il
  letto/non letto: `POST /api/me/mail/threads/:threadId/read` chiama
  `threads.modify` col token della casella di chi guarda (`user_id` nella
  WHERE: un thread altrui è 404 senza chiamare Google) e scrive
  `email_messages.unread` SOLO dopo la risposta positiva; un rifiuto lascia
  la riga com'era (test «un rifiuto di Google NON cambia lo stato locale»).
  Senza `gmail.modify` (una casella di prima) 409 `google_scope_missing` con
  `missing`, PRIMA di qualunque chiamata. Il poller non scrive mai su Google:
  rilegge `UNREAD` dalla history. Chi aggiunge una scrittura (bozze, invio,
  calendario) la fa partire da una rotta chiamata da un gesto, con lo stesso
  ordine. **La regola riguarda le caselle delle PERSONE** (sviluppo prodotti,
  fetta 5, decisione del maintainer del 18 dic 2026): il service account
  dell'istanza, che crea le cartelle dei traguardi in un Drive condiviso
  (`docs/invariants/drive.md`), ne è fuori per costruzione: non è la casella
  di nessuno, e la sua creazione parte anche da un passo d'automazione o
  dall'API.
  **Aprire una conversazione È il gesto che la segna letta** *(O)*,
  decisione dell'orchestratrice dalla review del renderer della F1, come il
  prototipo con D5 = b): il renderer chiama la rotta dopo 1 s di permanenza
  sulla conversazione aperta, non al passaggio. «Segna come non letta» la
  lascia non letta finché non la si RIAPRE: il renderer non la risegna letta
  mentre resta aperta. Nessun altro percorso (anteprima, notifica, ricerca,
  il worker) segna letta una conversazione.
- **Scrivere sul calendario (area 6, F4): un gesto, i no prima di Google, la
  riga dopo il sì.** Le sole scritture su Google Calendar sono le rotte di
  `/api/me/calendar/events…` (`services/calendar-writes.ts`,
  `services/calendar-project.ts`): nessun poller, job o azione di Claude
  scrive sul calendario (i nomi sono nel `NEVER` di
  `claude-actions-never.test.ts`). Solo le PROPRIE caselle: un evento altrui
  è 404, anche per un admin. Chi non organizza non modifica, sposta o
  elimina (`not_organizer`); l'organizzatore non risponde (`organizer`), chi
  non è invitato nemmeno (`not_invited`); un etag diverso da quello della
  riga è `changed_on_google` — e in questi casi Google NON viene chiamato
  (verificato negativamente: risposta E nessuna chiamata). Le modifiche
  portano l'etag in `If-Match` (un 412 è `changed_on_google`, si rilegge:
  Q4). La riga si scrive nella stessa richiesta DOPO il sì di Google. **La
  creazione è idempotente** (review F4): l'id dell'evento lo genera il
  client (`eventId`, base32hex) e Riprova lo rimanda; un 409 `duplicate` di
  Google vuol dire «già creato» e si rilegge — solo se lo organizza la
  casella. Senza, un DB che fallisce dopo il sì creerebbe una SECONDA
  riunione al Riprova, con gli inviti agli esterni mandati due volte (Q6).
  «Tutta la serie» scrive sul PADRE e riscrive le date da
  `events.instances`: lo spostamento parte dall'inizio ORIGINALE della data
  trascinata ed è in ore d'orologio nel fuso del padre (l'ora legale non lo
  sposta), e una data che cambia id porta con sé progetto, candidatura e card
  della riga vecchia (abbinata per data originale); si chiude solo una data
  sparita DENTRO la finestra. ⚠️ Limite dichiarato (review F4, punto 11): su
  «tutta la serie» l'`If-Match` è l'etag del PADRE appena riletto, quindi
  l'etag del client protegge solo la data trascinata, non le altre.
  Eliminare chiude le righe come il poller chiude un evento cancellato (la
  card aperta si chiude, Q5) e toglie `calendar_series`. Il progetto messo a
  mano (Q1) passa alle righe degli altri invitati SOLO se senza progetto o
  con uno che chi lo mette vede, mai su una messa a mano da un altro, e solo
  se il proprietario vede il progetto; e a lettura un progetto che chi guarda
  non vede esce come `null` (id, nome e `projectBy`), qualunque sia la fonte.
- **⚠️ ECCEZIONE DICHIARATA a «Posta e Calendario personali»: il
  libero/occupato dei colleghi (area 6, F4, task 5; D8 = b, Q3 = a).** `GET
  /api/me/calendar/freebusy` lo legge CHIUNQUE nell'istanza *(O, 46)*, per
  organizzare una riunione — è l'unico punto in cui una riga del calendario
  di una persona produce qualcosa per un'altra. Il perimetro, che non si
  allarga: escono SOLO `personId`, `availability` (`connected` /
  `not_connected` / `expired`) e intervalli `{ startsAt, endsAt }` FUSI e
  tagliati all'intervallo chiesto — mai un titolo, un luogo, una descrizione,
  un invitato, un organizzatore, un id di evento o di casella, nemmeno di un
  evento `private` (che occupa, e basta). Dalle righe salvate, nessuna
  chiamata a Google; una casella disattivata non conta. Occupa un evento con
  orario, non cancellato, non `transparent`, non rifiutato; un tutto il
  giorno no, un fuori ufficio sì (`services/calendar-freebusy.ts`). I test
  (`me-calendar-freebusy.test.ts`) controllano le CHIAVI ESATTE della
  risposta e che nessun dettaglio compaia nel corpo: chi aggiunge un campo
  «utile» (il titolo per chi è nello stesso progetto, il numero di eventi)
  rompe l'eccezione, non solo il test — è una decisione del maintainer.
- **⚠️ ECCEZIONE DICHIARATA a «Posta e Calendario personali»: il riassunto e
  le proposte di una riunione registrata li vedono TUTTI GLI INVITATI (area
  6, F5a, decisione del maintainer del 12 nov 2026).** Una persona di
  Stubwise invitata alla riunione — con qualunque risposta, anche declined —
  vede il riassunto del Doc di Gemini, il link al Doc e le proposte nate
  dalla riunione, anche se l'evento non sta nel SUO calendario e anche se
  non ha ricevuto lei l'email; le decide se ha i permessi nel progetto, e la
  prima decisione chiude per tutti (Q1). Senza un evento collegato le vede
  chi ha ricevuto l'email. **Mai** un membro del progetto che non c'era,
  **mai** un admin non invitato (nessun ruolo nel calcolo), **mai** un
  invitato tolto da Google (dal giro dopo del poller). Il calcolo sta in UN
  posto, `meetingViewerIds` (`packages/notifications/src/meeting-visibility.ts`,
  condiviso da server e worker): gli invitati ATTUALI di QUELLA occorrenza —
  stesso iCalUID **e stessa data** (`meeting_notes.event_starts_at`):
  ⚠️ le occorrenze di una serie condividono l'iCalUID, e senza la data chi è
  invitato a un'altra settimana vedrebbe tutte le riunioni registrate della
  serie (review F5a, punto 1, CRITICO) — dalla riga dell'organizzatore, o la
  più recente, non cancellata, in qualunque casella (così un invitato senza
  casella collegata c'è), più l'organizzatore; lo snapshot
  `meeting_notes.attendee_emails` solo come ripiego. Chi decide una proposta
  di riunione è chi la vede ADESSO, derivato a lettura (punto 9), non chi ha
  una riga fra i destinatari. Il resto resta personale: la trascrizione intera non esce (né in
  colonna né al client), l'email di Gemini resta di chi l'ha ricevuta (a
  chi l'ha inoltrata e non c'era, `meeting.visible` è falso e il resto
  null), `meetingOrigin.threadId`/`eventId` sono solo della PROPRIA copia e
  della PROPRIA riga. Test NEGATIVI: `meeting-visibility.test.ts` e
  `me-meetings.test.ts` (membro che non c'era, full admin, email inoltrata,
  invitato tolto: 404 sul riassunto, `visible: false`, nessuna proposta,
  nessuna decisione).
- **Il Doc di Gemini si legge SOLO con la casella che ha ricevuto l'email
  (area 6, F5a).** La riga di `meeting_notes` è una per Doc, e
  `source_message_id` è la PRIMA copia vista: il worker legge il Doc col
  token di QUELLA casella e `drive.readonly`, mai con un'altra (nemmeno di un
  invitato che ha accesso). L'email si riconosce SOLO con mittente
  `gemini-notes@google.com`, la PRIMA `Authentication-Results` di
  `mx.google.com` con DMARC o DKIM di google.com, e il link a un Google Doc
  (`gemini.ts`), con `header.from=google.com` esatto: fail-closed. **I link
  ai Doc dell'email sono CANDIDATI** (review F5a, punto 2): il titolo della
  riunione, che sceglie l'organizzatore, è ripetuto nel corpo e può
  contenere il link a un altro Doc che chi riceve può leggere. Il worker
  legge solo un candidato VERIFICATO su Drive — un Google Doc nato fra un
  giorno prima e poco dopo l'email, di proprietà di chi era alla riunione, e
  fra gli allegati dell'evento se l'evento ne ha —, altrimenti
  `not_verified`; `doc_file_id` è un segnaposto finché non ne verifica uno.
  **Il riassunto nasce da un run SENZA alcun contesto di progetto** (punto
  3): lo leggono tutti gli invitati, quindi un'istruzione nascosta nel Doc
  non deve avere task o membri da far trapelare; le proposte vengono da un
  secondo run. Da una riunione il registro decisioni scrive SOLO il template
  `decision.meeting.*` (punto 4), e un commento nato da lì non porta il link
  alla casella sorgente (punto 6). Il collegamento all'evento è CONSERVATIVO
  *(O, 46)*: un evento col Doc fra gli allegati, altrimenti UN solo evento
  della casella con Meet, finito nelle 12 ore prima e col titolo
  dell'oggetto; nessuno o più di uno = nessun legame, e la riunione resta
  dei soli destinatari dell'email. Chi rende più generoso l'abbinamento per
  titolo allarga chi vede la riunione. Il testo del Doc è NON FIDATO (fra
  delimitatori, senza strumenti) e non si salva; il riassunto è NARRATIVA,
  mai nel registro decisioni.
- **Un file di Google in un'email è un LINK, mai un allegato (area 6, F5b,
  B6).** Un riferimento del Drive con `source: google` entra in una bozza
  come `as: "link"`: fuori dai 10 file e dai 25 MB (bozza e invio), una riga
  «nome: link» in fondo al corpo, nessuna parte MIME; il link è
  `googleOpenUrl` (`@stubwise/shared`) e chi lo riceve lo apre coi permessi
  che Google gli dà. A ogni salvataggio il file deve essere ancora vivo e nel
  progetto di chi scrive, come una copia.
- **«Aggiorna ora» non ha un percorso a parte (area 6, F1.2).** La rotta porta
  `next_sync_at` a adesso e fa un `pg_notify` (`google_sync_request`) nella
  stessa transazione; il worker si sveglia e il claim di sempre (`SKIP
  LOCKED`, richieste prima delle altre dovute) prende la casella: il payload
  non decide chi sincronizzare, quindi un NOTIFY non può far girare la
  casella di un altro né due giri della stessa. A fine giro si azzera la
  richiesta VISTA al claim; una scritta a giro in corso resta e torna dovuta.
  Limite accettato: con `GMAIL_POLL_MINUTES=0` (poller spento, il rollback)
  una richiesta resta in attesa per sempre.
- **L'audience `mailbox_owner` non include MAI gli admin.** (Per le proposte CONDIVISE della classificazione nuova vedi la voce in testa: la card usa la stessa audience, un destinatario alla volta.) È un'audience a
  sé nell'enum di `routing.ts` (`packages/notifications/src/routing.ts`),
  non un caso speciale di `requester` (che invece gli admin li include
  sempre): `recipientsFor` per `mailbox_owner` restituisce **un solo**
  destinatario, `ctx.mailboxOwner`, risolto da chi pubblica
  (`PublishOpts.mailboxOwnerUserId`) — senza quel valore non c'è nessun
  destinatario, non un fallback sugli admin. È la stessa privacy-by-
  construction della fase 6: una proposta nata dalla casella di qualcuno la
  vede SOLO quel qualcuno. Verificato in
  `packages/notifications/src/routing.test.ts` (un caso con un admin E un
  follower presenti nel contesto, per essere sicuri che nessuno dei due
  compaia). Chi aggiunge un'audience nuova non la faccia ereditare da
  `requester` "per comodità": se deve escludere gli admin, è un caso a sé
  come questo. **Un evento `mailbox_owner` non esce mai dal perimetro del
  proprietario: inbox, DM Slack e push suoi; mai webhook d'istanza.**
  `shouldSendWebhook` (`packages/notifications/src/dispatch.ts`) ritorna
  sempre `false` per quell'audience, PRIMA di consultare qualunque toggle o
  configurazione del webhook: un canale Slack/Discord/generico condiviso
  leggerebbe `from`/`subject`/`question` della posta di un collega, che è
  esattamente ciò che l'audience esiste per impedire. Non è un caso limite
  scoperto dopo: il toggle `notifyGoogleProposal` che in origine governava
  anche questo canale è stato **rimosso** da UI, schema di risposta e body
  di `PUT /api/settings/notifications` (la colonna `notify_google_proposal`
  resta in DB, innocua, sempre `true` di default) proprio perché un toggle
  suggerirebbe che spegnerlo o accenderlo cambi qualcosa — mentre la
  risposta è sempre e comunque "mai". Chi tocca `shouldSendWebhook` o
  `publishNotification` non reintroduca un ramo che, per una audience
  `mailbox_owner`, arrivi a scrivere una riga `channel: "webhook"`.
  **Non è un'eccezione** la card dei decisori di una proposta condivisa
  PASSATA (rimandi, lotto 4, §2, 23 nov 2026): `google.proposal_handed` va
  anche ai full admin (membri impliciti del progetto) col permesso di ogni
  azione, perché la proposta passata è del PROGETTO, non della casella. Non
  usa `mailbox_owner` (audience `project_deciders`, ristretta da
  `onlyUserIds`) e non porta niente della casella: né mittente, né oggetto,
  né chi l'ha passata nel jsonb (`shared: true`).
- **L'audience `event_invitees`: la proposta del calendario CONDIVISA fra
  gli invitati (lotto 9, voce 2 (d), 24 nov 2026).** Un appuntamento SINGOLO
  (`recurring_event_id` nullo) è UNA proposta per (`ical_uid`, progetto),
  `calendar_proposals` (unique sulla coppia, `ON CONFLICT` di chi la crea):
  la riunione è la richiesta, e le copie dello stesso appuntamento nei
  calendari degli invitati sono un evento solo — la stessa regola di «UNA
  PROPOSTA PER RICHIESTA, NON PER MESSAGGIO» qui sotto. La prima casella il
  cui giro trova il candidato la crea; le altre copie ci si LEGANO
  (`calendar_events.calendar_proposal_id`, il marcatore che toglie la riga
  dal percorso per casella) senza creare un'altra proposta né un'altra card
  per la stessa persona (`calendar_proposal_recipients`, chiave primaria
  proposta + persona). `apps/worker/src/google/calendar-shared.ts`.
  - **Chi la riceve** (`eventInviteeIds`), con DUE regole diverse
    (correzione di 46, 24 nov 2026, per non togliere niente a nessuno):
    - il **TITOLARE della casella** in cui l'evento è arrivato segue
      `mailbox_owner` com'era: riceve SEMPRE la sua card, anche se è solo
      membro implicito o non è membro (se non può confermare nel progetto,
      vale la regola di sempre); non la riceve solo se ha RIFIUTATO;
    - gli **ALTRI invitati** seguono `event_invitees`: persone di Stubwise
      che **non hanno rifiutato** (`hasDeclinedInvitation`) E sono **membri
      ESPLICITI** del progetto (una riga `project_members`).
    L'audience `event_invitees` non include MAI gli admin in quanto tali:
    l'appartenenza implicita di un full admin non conta (non si usa
    `projectViewerIds`), e non c'è un ramo `if (admin)`. Il calendario
    collegato non serve: basta essere invitati. Ognuno ha la SUA card
    `google.proposal`, consegnata con `mailbox_owner` un destinatario alla
    volta, come le condivise della posta; tutte portano lo stesso
    `proposalId` (`calendar_proposals.id`), la chiave del claim. Test
    NEGATIVI in `calendar-shared.test.ts` (admin non invitato, admin
    invitato non membro, invitato non membro).
  - **Chi la vede e la decide**: un destinatario che non ha rifiutato, col
    progetto visibile ADESSO (`mail-proposals-calendar.ts`); per gli altri è
    404, come una che non c'è. L'estratto «titolo · data» a tutti, l'origine
    (`calendarOrigin`, l'evento) solo a chi ha l'evento nel SUO calendario;
    `sharedWith` = gli altri destinatari che la vedono ancora. Il primo che
    conferma o ignora la decide per tutti: il claim chiude le card di tutti
    (`propagateHandled` sul `proposalId`), l'esito si scrive sulla riga
    bloccata (`FOR UPDATE`, `closeSharedCalendarProposal` in
    `google-proposal.ts`), chi arriva dopo ha `already_handled` con chi l'ha
    decisa (mascherato se non è fra gli invitati). La conferma chiede il
    permesso dell'azione nel progetto, come prima; il calendario non si
    passa né si sposta.
  - **Le serie restano fuori**: le occorrenze di una serie sono per casella
    (`calendar_series` è per casella, con la sua azione automatica) e
    passano dal percorso di prima (`runProposePhase`, ora con
    `recurring_event_id is not null`).
  - **Rifiutare chiude la card**: un invitato che rifiuta DOPO la
    pubblicazione (il poller rilegge gli invitati a ogni giro,
    `closeDeclinedCalendarRecipients`) si vede chiudere la SUA card e non la
    vede più (`declined_at`); la proposta resta agli altri, una già decisa
    non si tocca. Una copia cancellata vale come un rifiuto per chi ha
    quella casella; senza più copie vive la proposta si chiude per tutti
    (`cancelled`).
  - Le proposte del calendario pubblicate per casella PRIMA di questo
    rilascio restano com'erano finché non si decidono (nessuna migrazione
    dei dati).
- **Il progetto di un appuntamento con più candidati, e la «Quale
  progetto?» condivisa del calendario (lotto 9, voce 2 (a), 24 nov 2026).**
  Un evento SINGOLO i cui invitati portano a PIÙ progetti
  (quelli che il titolare della casella vede) non resta senza proposta.
  `apps/worker/src/google/calendar-guess.ts`, `calendar-shared.ts`
  (`publishCalendarChooseProposals`), server
  `apps/server/src/services/mail-proposals-calendar.ts`.
  - **Il modello sceglie SOLO fra i candidati, e risponde `null` quando non
    è sicuro.** Stessa dottrina della classificazione della posta (la voce
    qui sotto): titolo, descrizione (troncata, ripulita dall'HTML) e
    invitati sono NON FIDATI, stanno fra `EMAIL_DELIMITER_START/END`
    passati da `untrusted()` (lo stesso di `classify-v2.ts`), nessun tool,
    cwd vuota, `permissionMode: "default"`. La difesa vera è la
    rivalidazione (`revalidateGuess`): un id fuori dai candidati vale come
    `null`, come `extractSuggestedProjectIds`. Test con una descrizione
    OSTILE e un runner che le obbedisce (`calendar-guess.test.ts`).
  - **UNA volta per evento.** L'esito si scrive su
    `calendar_events.project_guess` (`projectId|null`, `reason`, `by`,
    `candidates`): il modello non si richiama a ogni giro, e una copia dello
    stesso `ical_uid` in un'altra casella RIUSA la scelta (vale lì solo se il
    progetto è anche fra i SUOI candidati; altrimenti quella copia non
    propone). Il sync non riscrive il progetto di una riga scelta. Un errore
    del modello lascia la riga da indovinare al giro dopo, fino a
    `CALENDAR_GUESS_MAX_ATTEMPTS` tentativi: finiti, si chiede. Un'attesa per
    quota non consuma un tentativo. Il `reason` è testo GENERATO: non si
    mostra e non entra mai nel registro decisioni.
  - **Il costo**: l'operazione resta `mail_classify` (stesso modello, stesso
    conto del mese), con la SUA phase `calendar_classify` e nessun owner:
    il tetto giornaliero della posta (`countClassifyRunsSince`, phase
    `email_classify` di un messaggio) non la conta. Il freno è il tetto per
    giro (`GMAIL_MAX_PER_TICK`).
  - **Sotto la soglia, UNA «Quale progetto?» condivisa**:
    `calendar_proposals` con `project_id` nullo e `candidate_project_ids`,
    una per appuntamento (indice unico parziale su `ical_uid`); le copie
    delle altre caselle ci si legano e aggiungono i loro candidati. La
    ricevono il TITOLARE della casella (se non ha rifiutato) e gli altri
    invitati di Stubwise che non hanno rifiutato e sono membri ESPLICITI di
    ALMENO UNO dei candidati — mai un admin in quanto tale. Ogni card offre
    SOLO i candidati in cui chi la riceve può CONFERMARE la proposta che ne
    nascerebbe (il permesso della milestone, `permissionForProposalAction`);
    chi non ne ha nessuno non la riceve — **NEMMENO il titolare** (decisione
    di 46, 24 nov 2026): è l'eccezione alla regola «il titolare riceve sempre
    la sua card» della proposta condivisa con un progetto, e vale solo qui,
    perché una «Quale progetto?» senza un candidato confermabile avrebbe il
    solo «Non fare nulla», e il calendario non si passa: una card che non
    serve a niente.
  - **Decidere** (`chooseCalendarProposalProject`, rotta
    `/api/me/mail/proposals/:id/choose-project` e la card in inbox): un
    destinatario che vede almeno un candidato (gli altri: 404); un progetto
    fuori dai candidati o che non vede è `invalid_target`, uno che vede ma in
    cui non può confermare è `forbidden` — test NEGATIVI, col DB invariato.
    La prima scelta vince (riga `FOR UPDATE`): le card di tutti si chiudono,
    l'esito è `project_chosen`, e le copie legate prendono il progetto (solo
    dove il titolare lo vede) e si SLEGANO: la proposta vera la fa nascere il
    worker al giro dopo, col percorso di progetto e i suoi destinatari. Chi
    arriva dopo ha `already_handled`. «Non fare nulla» la chiude per tutti.
    Nessuna riga nel registro decisioni (è uno smistamento, come per la
    posta). ⚠️ Non passa MAI da `dispatchAction`: `findSourceRow` non
    restituisce una riga d'origine per una proposta del calendario senza
    progetto (`proposal_stale`, niente si chiude), e il case
    `choose_project` di là continua a rifiutare il calendario — le sue due
    semantiche (voce più sotto) non si toccano.
- **Confermare una proposta chiede il permesso nel progetto; chi non ce l'ha
  la PASSA (fase permessi, 22 ott 2026; riscritta il 30 nov 2026).** La mappa
  azione → permesso è UNA, `permissionForProposalAction`
  (`packages/notifications/src/proposal-permissions.ts`): voce →
  `backlog.edit`, milestone e aggiornamento ticket → `tickets.edit`, commento
  → `tickets.comment`, decisione → `decisions.record`. È quella della ROTTA
  corrispondente, non `tickets.create` (ruling R35: nessuna azione di posta
  crea un ticket). Senza il permesso, `forbidden` e nulla si chiude.
  Dal 29 nov 2026 si decidono e si passano solo le proposte CONDIVISE
  (`apps/server/src/services/mail-proposals-decide.ts`, `handMailProposal`):
  i decisori del progetto ricevono una `google.proposal_handed`, mai il
  webhook d'istanza. Le card per casella della posta di PRIMA non si
  decidono né si passano più (`already_handled` con `retired`), e la lettura
  non offre loro azioni (`retiredMailSource`; ⚠️ una card CONDIVISA ha anche
  lei `source: "email"` e si decide: `listInbox` la esclude dalla regola,
  #167). Il loro codice (`handGoogleProposal`, R36/R39, gli indici della
  card del proprietario) è stato tolto da `google-proposal.ts` il 30 nov
  2026. **Il calendario non si passa** (ruling R37): l'azione
  `hand_to_project` dell'inbox resta solo come id fuori catalogo
  (`invalid_action`).
- **«Già fatta» è la conferma con i risultati nati già chiusi (1 dic 2026,
  `docs/plans/2026-12-01-gia-fatta.md`).** `POST
  /api/me/mail/proposals/:id/already-done` (posta, calendario per casella e
  condiviso) segue TUTTE le regole della conferma qui sopra: lo stesso
  permesso per ogni azione scelta (tranne la richiesta della posta, che
  chiede `backlog.edit`: vedi sotto) (senza, `forbidden` e nulla si chiude), gli
  stessi `indices` e `edits`, il primo che decide chiude per tutti, le
  sorelle restano aperte, il pubblico `mailbox_owner` non cambia. Cambia solo
  lo stato di ciò che nasce, e in UN posto
  (`packages/notifications/src/already-done.ts` dal 3 dic 2026, ri-esportato
  da `apps/server/src/services/already-done.ts`; condiviso da
  `mail-proposals-decide.ts`, `google-proposal.ts` e dalla chiusura
  automatica del worker): task INSERITA nello
  stato `done` con il suo `status_changed` di chi decide (`alreadyDone: true`
  nel payload è solo un dato: nessun lettore lo mostra), traguardo
  `closed` (uno che c'era già non si tocca), richiesta `archived` creata
  sincrona da `createRequestItem` **senza intake né job di stima**.
  **Ciò che nasce già fatto non accende automazioni né Chat, la doc di
  prodotto sì** (decisione del maintainer, revisione I1): il segnale è lo
  STATO della riga all'INSERT (0256 — task nata «closed», richiesta nata
  `archived`; il traguardo nato `closed` era già zitto), e il lavoro `task`
  di `product_doc_jobs` lo accoda `createTaskAlreadyDone` con
  `product_doc_enqueue`. La tabella delle righe nate sta nel piano. Commento,
  patch, decisione e promemoria girano come nella conferma. Chi aggiunge un
  tipo d'azione decida il suo stato finale lì e nella tabella del piano.
  - **Lo stato resta `confirmed`**; «già fatta» è `alreadyDone`, DERIVATO a
    lettura (`isAlreadyDoneOutcome`) da `email_proposals.outcome = {type:
    "already_done"}` o da `alreadyDone: true` nell'esito del calendario. Non
    è un valore nuovo di `mailProposalStatusSchema`: un client vecchio deve
    continuare a leggere una proposta eseguita come confermata.
  - **`canAlreadyDone` lo calcola il server** e il client lo legge: assente
    (server di prima) = niente bottone. È `canConfirm` con UNA differenza:
    una richiesta della posta chiede `backlog.edit` (nasce archiviata),
    non `backlog.create` — `permissionForMailAlreadyDone`, unica copia,
    usata da vista e rotta (revisione M3).
  - **Il registro**: UNA riga per decisione, nella sua transazione, origine
    `email`, chiave `email:already_done:<id>` / `calendar:already_done:<id>`,
    testo da `decision.alreadyDone.*` con soli dati strutturati (oggetto e
    mittente, «da una riunione», la DATA dell'appuntamento — mai il titolo di
    una riunione o di un evento — e i codici nati). `already-done.ts` è in
    `decisions-never-ai.test.ts`. Il progetto: quello della card, se no
    quello della riga del calendario (`ProposalSource.projectId`, per un
    promemoria); un appuntamento senza progetto non scrive il registro —
    l'unica eccezione, voluta: il registro è di un progetto.
  - Nessun ramo «aggiungi come Contributor»: un incaricato fuori dal
    progetto è `invalid_assignee`.
  - **Le azioni girano da UN esecutore** (`runMailProposalActions` di
    `packages/notifications/src/mail-proposal-actions.ts`, 3 dic 2026):
    la conferma, «Già fatta» e la chiusura automatica di una proposta che
    una mail del thread dice fatta (`docs/invariants/closures.md`, «Una
    proposta chiusa da sola ESEGUE le sue azioni»). Con lui si sono
    spostati nel package `patchTicket`, `addComment`/`addSystemComment` e
    `enqueueBacklogIntake`; il server li ri-esporta dai moduli di prima.
    Una regola nuova su un'azione si scrive lì, una volta per tutti e tre.
  - Le proposte su un appuntamento PASSATO restano in «Da decidere» (nessuna
    scadenza per data, scelta del maintainer): «Già fatta» è il modo di
    toglierle. La potatura della finestra del calendario
    (`pruneOldCalendarEvents`, oltre 30+1 giorni) resta com'era.
- **La classificazione dei segnali email gira con la stessa dottrina
  dell'intake, non un'eccezione per la posta.**
  `apps/worker/src/google/classify-v2.ts` (l'unica classificazione dal 29 nov
  2026: `classify.ts` tiene solo gli aiuti condivisi) lancia il run con
  `permissionMode: "default"` (MAI `"plan"`, che è la modalità di
  esplorazione read-only e invita l'agente a guardare il filesystem del
  container), una directory temporanea VUOTA come cwd e nessun tool: il
  testo di un'email lo scrive chi vuole, compreso chi vuole male, e il run
  non deve avere niente da toccare né niente da leggere oltre al messaggio
  stesso. La difesa vera però non è il prompt: è la RIVALIDAZIONE nel
  codice di ogni referente che il modello nomina (`projectId` dev'essere fra
  i candidati dei destinatari, l'incaricato fra i membri, `ticketNumber` fra
  i ticket aperti di quel progetto, `dueDate` una data vera) — un'azione che perde un referente
  sparisce, e se non ne resta nessuna il messaggio diventa `ignored` senza
  proposta. Stessa forma di `apps/worker/src/backlog/prompts.ts` per
  l'intake: chi aggiunge un nuovo punto che manda testo non fidato al
  modello copi questa dottrina, non la reinventi. (Lo fa la scelta del
  progetto di un appuntamento, `calendar-guess.ts`, lotto 9, voce 2 (a).)
- **Il modulo che scrive nel registro decisioni non importa MAI un esecutore
  AI — vale anche per `google-proposal.ts`.** La conferma di una proposta
  email o calendario registra una decisione con `source: "email"` e un testo
  da template i18n (`decision.email.*`), mai dall'output della
  classificazione: la classificazione ha già fatto il suo lavoro a monte
  (proporre), la decisione la prende la persona col tap, e il registro
  annota IL TAP, non il ragionamento del modello che l'ha preceduto. È la
  stessa regola della fase 5, estesa:
  `apps/server/src/services/decisions-never-ai.test.ts` include
  `google-proposal.ts` fra i moduli che non devono nominare alcun esecutore
  di agenti, sia a runtime (spie sull'SDK Anthropic a zero mentre il writer
  scrive davvero su un Postgres vero) sia sul sorgente.
- **Il poller Google non usa il serializer di progetto.**
  `apps/worker/src/google/poller.ts` è un poller PER-CASELLA, con un claim
  su `google_accounts.next_sync_at` e nessun lock né heartbeat di job:
  stessa famiglia di `rollupDevSummaries`
  (`apps/worker/src/notify/daily-report-poller.ts`), non quella dei fix o
  della generazione Docs, che invece serializzano per progetto perché
  toccano un worktree. I tre giri di un tick — sync Gmail, classificazione,
  sync Calendar — non prendono mai il lock di un progetto: un fix in corso
  su un progetto e la sincronizzazione di una casella che quel progetto la
  osserva nel routing procedono in parallelo senza contendersi nulla. Chi
  tocca `runAccountTick` non ci infili un accodamento per-progetto "per
  sicurezza": romperebbe l'indipendenza che il poller ha di proposito.
- **UNA PROPOSTA PER RICHIESTA, NON PER MESSAGGIO** («la posta si legge per
  conversazione», 14 set 2026; portata nella classificazione nuova il 29 nov
  2026, scelta A del maintainer, `classifyNewMessagesV2` e `classifyOne` in
  `classify-v2.ts`). Di un thread con più messaggi da classificare nello
  stesso giro si classifica **l'ULTIMO**, valutando la conversazione, non ognuno: le tre card che
  in produzione erano tre messaggi dello stesso scambio erano tre messaggi
  contati come tre richieste. I precedenti si chiudono `ignored` con un
  outcome che dice da cosa sono superati (`superseded_in_thread`), mai in
  silenzio e mai lasciati `new` — resterebbero a occupare uno slot del tetto
  per sempre.
  Quando il thread ha già una proposta APERTA, la classificazione la riceve
  e dice che rapporto ha il messaggio nuovo con essa: `integrates` e
  `replaces` chiudono la vecchia e ne lasciano UNA riscritta, `new_request`
  ne fa nascere una seconda. **Il default, quando il modello non lo dice o
  dice altro, è `new_request`**: una card in più costa un tap, una chiusa per
  sbaglio costa un pezzo di lavoro che nessuno rivede. E la vecchia si chiude
  SOLO se dalle nuove è sopravvissuto qualcosa alla rivalidazione, che questa
  aggiunta non scavalca. Chiudere la vecchia vuol dire, nella STESSA
  transazione che scrive la nuova: la riga `ignored` con l'esito
  `superseded_by_message`, le card di OGNI destinatario
  (`email_proposal_recipients`), quella del proprietario di una di prima e le
  copie PASSATE (`google.proposal_handed`); la nuova porta
  `supersedesProposalIds`. Test in `classify-v2.test.ts` («il caso del 14
  set…», «`integrates`…», «`new_request`, o il rapporto non detto…»,
  «`replaces` ma dalla rivalidazione non sopravvive niente…») e nel golden
  `mail-classify-v2` (`thread-integra`, `thread-nuova`).
- **Il CONTESTO del thread è `admitted = false`, e non diventa mai una card.**
  Il cancello dell'ammissione (fase 6c) non c'è più dal 29 nov 2026: ogni
  mail RICEVUTA entra ammessa. Entrano come contesto (`admitted = false`)
  SOLO i fratelli tirati dentro col thread quando entra un messaggio
  ricevuto (`ingestThreadContext`).
  ⚠️ **3 dic 2026, decisione del maintainer: la posta MANDATA dalla casella
  non è più contesto.** Entra come prima — solo in un thread che Stubwise
  ha o se l'ha mandata Stubwise (`threadKnown`/`outgoingOf` del poller, la
  posta che si ingerisce NON si allarga) — ma AMMESSA e in coda: si
  classifica come una ricevuta. Il prompt sa che l'ha scritta il titolare
  (`sentByOwner` di `buildClassifyV2Prompt`): un «fatto» o un «lo faccio
  io» detto da lui è il segnale più forte, e il giudizio «devo
  rispondere?» di «Clienti in attesa» non si chiede. Le righe di posta
  mandata entrate PRIMA restano contesto (nessun backfill).
  - **«Mandata» è l'etichetta `SENT` di Gmail, MAI l'header `From`**
    (`isSentByMailbox` di `apps/worker/src/google/sync.ts`, revisione di
    sicurezza della #188): il `From` lo sceglie chi scrive, e un cliente
    nel thread con `From: titolare@…` avrebbe il prompt «scritto dal
    titolare». Un `From` della casella senza `SENT` è posta RICEVUTA, col
    prompt della ricevuta. Scelta: `SENT` da solo, non «`SENT` e non
    `INBOX`» — una mail mandata a sé stessi ha entrambe ed è comunque del
    titolare. La stessa regola vale in classificazione (`labels` della
    riga), per i messaggi precedenti marcati «(the mailbox owner)», per i
    gemelli e per «Clienti in attesa».
  - **Una mail mandata da un'AUTOMAZIONE resta CONTESTO**
    (`mail_outgoing.automation_run_id`, decisione di 46): ammessa è solo
    quella scritta da una persona, dal compositore di Stubwise o da Gmail.
  - **Una lettura per mail, e guida la copia del TITOLARE**
    (`waitsForSql`, `copyFromTwin`, `doneTwin` in `classify-v2.ts`). Fra le
    copie della stessa mail (stesso Message-ID) in caselle diverse, una
    ricevuta aspetta ogni copia mandata (`SENT`) ancora in coda — al più
    `SENT_COPY_WAIT_MINUTES` (30) dal suo ingresso, perché una casella che
    non classifica (credenziali inservibili) non tenga ferma la posta dei
    colleghi — e poi copia da lei senza rifare le risoluzioni: la parte proposte (proposte e
    `supersedes`) ha UNA lettura, ed è quella del titolare. Se una ricevuta
    ha già classificato prima che la copia mandata entrasse, la mandata fa
    SOLO le risoluzioni, nel thread della SUA casella e col prompt del
    titolare (il caso VLS-4): la classificazione gira intera, ma proposte e
    `supersedes` si scartano e i campi si copiano dalla ricevuta; senza voci
    da chiudere nel thread, nessun run. E in quella modalità le mail
    precedenti del thread non si chiudono come superate (`closeOlder`): la
    lettura copiata non le ha lette, restano al giro dopo. Due copie ricevute si copiano come
    sempre, e le proposte restano una per email e progetto
    (`onConflictDoNothing`).
  - **Una risposta del titolare tirata dentro col THREAD entra ammessa**
    (`ingestThreadContext`): se è `SENT`, scritta da una persona e arrivata
    DOPO il messaggio ricevuto che l'ha tirata dentro. Altrimenti, al resync
    (le ricevute si elencano prima delle mandate) o con la mail del cliente
    e la risposta nello stesso giro, sarebbe entrata come contesto e il ramo
    della posta mandata l'avrebbe trovata già presente. Le mandate
    PRECEDENTI e i fratelli ricevuti restano contesto. E il ramo della posta
    mandata PROMUOVE una riga già presente come contesto se è `SENT`,
    scritta da una persona, mai classificata e successiva a una mail
    ricevuta del thread (al resync con X1, S, X2 entra prima X2, che tira
    dentro S come contesto).
  - Cosa NON cambia: le automazioni (`automationMailIn` è la posta
    RICEVUTA), i fratelli (restano contesto), la potatura (una mandata
    ammessa si pota al primo passo con le condizioni degli ammessi).
    «Clienti in attesa» prende progetto, stato, importanza, oggetto e
    segnale dall'ultima AMMESSA E RICEVUTA (senza `SENT`,
    `waiting-customers.ts`), come prima; il cliente e «l'ultimo è mio»
    riconoscono anche `SENT` (una risposta da un alias è mia). Il backfill
    delle chiusure segna «(the mailbox owner)» le prove `SENT`.
  **`admitted = false` non diventa mai una card, in nessun percorso**: non
  viene classificato, non genera proposte, esiste per farsi leggere. Chi
  aggiunge un percorso che parte da `email_messages` verifichi quel campo.
  Non è un valore di `status` di proposito: lo stato è un PERCORSO (`new →
  classified → …`) che un messaggio di contesto non fa mai.
- **La potatura della posta è legata al THREAD, e va in due passi.** Un
  messaggio di contesto non ha figli `email_proposals` e resta `status =
  'new'` per sempre: sulle condizioni della fase 6b produce due errori
  OPPOSTI — le soddisfa banalmente (sarebbe il primo a sparire, lasciando una
  conversazione coi buchi) ma `status <> 'new'` lo escluderebbe sempre
  (non sparirebbe mai). `pruneOldEmails` pota quindi prima gli AMMESSI con le
  condizioni di sempre, poi il contesto dei thread in cui non è rimasto nessun
  ammesso (invariato senza il cancello: cambia solo chi è ammesso) — se un ammesso non era potabile è ancora lì e trattiene il suo
  contesto. Il confronto è su `(account_id, thread_id)`: due caselle possono
  avere lo stesso thread Gmail.
- **Confermare una proposta non chiude le sorelle.** Dalla fase 6b un
  messaggio email può avere PIÙ proposte aperte contemporaneamente, una per
  progetto del perimetro (`email_proposals`): il claim di conferma
  (`propagateHandled`, poi lo stato terminale) è per RIGA FIGLIA, non per
  messaggio. Dal 29 nov 2026 la posta si decide dalle proposte condivise
  (`apps/server/src/services/mail-proposals-decide.ts`): ogni decisione
  scrive stato, esito e risultati SOLO sulla sua riga (`email_proposals.id`)
  — mai sul padre (`email_messages`), mai sulle sorelle. Confermare, ignorare
  o far fallire una proposta non cambia lo stato di nessun'altra proposta
  sullo stesso messaggio: è la proprietà verificata da
  `apps/worker/src/google/proposal.test.ts` (due proposte dallo stesso
  messaggio pubblicate indipendentemente, notifiche distinte),
  `apps/server/src/routes/me-mail-proposals.test.ts` («non tocca la SORELLA
  dello stesso messaggio su un altro progetto»), `me-mail.test.ts`
  («riproponi UNA proposta non tocca le sorelle») e
  `apps/worker/src/google/poller.test.ts` (un figlio ancora aperto blocca la
  retention dell'intero messaggio). ⚠️ Insidia per chi tocca
  questo codice in futuro: dalla classificazione in poi
  `email_messages.status`, `.proposal_notification_id`, `.outcome` ed
  `.error` sul padre **non sono più la fonte di verità per l'email** —
  restano scritti (e vanno letti) solo per il **calendario**, che è rimasto
  uno-a-uno e non ha un figlio, e per le righe **legacy pre-6b** senza una
  riga `email_proposals` equivalente. Chi ha bisogno dello stato di UNA
  proposta email guarda `email_proposals`, mai il padre; lo stato
  "aggregato" del messaggio (es. per la pagina Posta) si CALCOLA in lettura
  dai suoi figli, non si persiste da nessuna parte. ⚠️ **Aggiornamento dalla
  fase 6c** (storia: dal 29 nov 2026 lo smistamento non nasce più, la 0249
  lo ha chiuso scaduto e dal 30 nov `google-proposal.ts` non ha più i suoi
  rami; il paragrafo spiega la forma delle righe che restano): questo
  paragrafo, scritto in 6b, non è più letteralmente
  esatto — la fase 6c aggiunge un TERZO caso, oltre al calendario e alle
  righe legacy pre-6b, in cui `email_messages.status`/
  `.proposal_notification_id`/`.outcome`/`.error` sul padre TORNANO a
  essere la fonte di verità: la proposta di **smistamento**
  (`source: "email_triage"`, vedi "Fase 6c" più sopra) vive SUL PADRE per
  costruzione — non ha figli — quindi per quel caso specifico è corretto
  che `markSourceOutcome`/`markSourceFailed` scrivano direttamente lì. Il
  principio resta valido per ogni riga CON figli (`email_proposals`); non
  vale più come regola assoluta per ogni riga di `email_messages`.
- **I candidati di una mail: chi entra, in che ordine, e la scelta fuori
  dai candidati (4 dic 2026, decisione del maintainer).** Nata da una mail
  di produzione: la «Quale progetto?» proponeva due progetti, quello giusto
  era un terzo e non c'era modo di sceglierlo. Il maintainer è full admin,
  ma membro esplicito solo di tre progetti. `loadCandidateProjects`
  (`apps/worker/src/google/classify-v2.ts`) fa così:
  1. **Prima gli espliciti**: i progetti di cui un destinatario è membro
     esplicito o di workspace, i più ATTIVI prima, poi per nome. L'attività
     è l'ultima task toccata o l'ultima proposta della posta, e la finestra
     di 90 giorni vale per ENTRAMBE: una task toccata o una proposta più
     vecchia non conta, e un progetto senza niente nella finestra va dopo. Il
     tetto è `CLASSIFY_V2_MAX_CANDIDATES` (10), e taglia i progetti fermi,
     non quelli in fondo all'alfabeto.
  2. **Poi, se resta posto, gli impliciti di un admin**: se fra i
     destinatari c'è un full admin, i progetti aperti che lui vede senza
     esserne membro (attivo, non l'agente). Prima quelli con una STORIA
     nella posta (una proposta negli ultimi `CLASSIFY_V2_HISTORY_DAYS` = 90
     giorni, nello stesso thread della casella o dallo stesso mittente; per
     la posta inviata dal titolare conta solo il thread), poi i più attivi.
     Per storia e attività non contano le «Quale progetto?» (il loro
     `project_id` è solo il primo degli incerti) né le proposte chiuse per
     `no_recipients`. Attività e storia si calcolano UNA volta per mail (CTE
     con GROUP BY sulla finestra, nessuna sottoquery per progetto); misurata
     su 300 progetti, 60k task, 60k proposte e 100k mail: circa 25 ms,
     senza indici nuovi.
  3. **Il sotto-tetto: al più `CLASSIFY_V2_MAX_IMPLICIT_CANDIDATES` (4)
     impliciti**, e mai oltre il tetto di 10. Ogni candidato porta nel
     prompt fino a 10 task aperte e 30 membri (centinaia di token), e un
     admin vede tutto: senza sotto-tetto ogni mail a un admin pagherebbe
     sempre 10 candidati. ⚠️ **Non si allargano «per completezza»** né il
     sotto-tetto né la finestra: il resto lo copre la scelta manuale del
     punto 4, e il punto 2 serve solo a indovinare più spesso. Le riunioni
     (`meetings.ts`, che non passa `mail`) restano sui soli espliciti; il
     progetto dell'evento si carica direttamente (`chosenProjectId` con
     `chosenVisibleTo` = gli invitati, che devono esserne membri come
     prima), così il tetto non lo taglia.
  4. **La scelta fuori dai candidati**: la «Quale progetto?» della posta
     (`chooseMailProposalProject`) accetta qualunque progetto che chi
     sceglie VEDE (`projectPermissionsOfUser`, permessi come ovunque) e che
     ESISTE e non è archiviato (verificato a parte: un full admin ha i
     permessi anche su un id inesistente); un progetto invisibile,
     archiviato o inesistente è `invalid_target` e non cambia niente.
     ⚠️ **Se la mail ha GIÀ una proposta su quel progetto** — viva o decisa
     (`actioned`, `ignored`), di qualunque casella — la scelta si rifiuta
     con 400 `already_in_project` (lo stesso codice anche dalla card dell'inbox, `inbox.ts`), la domanda resta e niente cambia. Senza
     questo controllo la riclassificazione non potrebbe creare la proposta
     (gli indici unici email+progetto, scritti con `onConflictDoNothing`):
     la domanda sparirebbe per niente, la mail risulterebbe classificata
     senza una proposta nuova, e un run del modello sarebbe pagato a vuoto. Lock, cancellazione della
     domanda e riclassificazione restano quelli di prima. Dopo la scelta il
     worker carica DIRETTAMENTE il progetto scelto (`chosenProjectId`, da
     `email_messages.project_id`), non lo filtra dai candidati dei
     destinatari: altrimenti una scelta fuori da quell'insieme darebbe zero
     proposte. Test: `classify-v2.test.ts` («i candidati di una mail e la
     scelta del progetto») e `me-mail-proposals.test.ts` (server).
  - **Il potere che ne viene, dichiarato**: un destinatario della mail può
    spingerla su QUALUNQUE progetto che vede, anche uno che nessun altro
    destinatario vede. La proposta nata lì la ricevono solo i destinatari
    che vedono quel progetto (regola di «Chi la riceve», invariata), ma la
    mail entra nella classificazione di quel progetto per tutti: task
    aperte e membri del progetto scelto entrano nel prompt.
  - ⚠️ **Limite accettato: la gara fra «Sposta» e la scelta.** Se una
    persona sposta un'altra proposta della stessa mail sul progetto P
    (`reassignMailProposal`) mentre un'altra sceglie P sulla «Quale
    progetto?», in READ COMMITTED passano tutte e due: il controllo
    `already_in_project` non vede ancora la proposta spostata. La domanda
    sparisce, la riclassificazione per P trova la proposta già lì
    (`onConflictDoNothing`) e il run del modello è pagato a vuoto; la
    proposta spostata resta, quindi la mail non perde niente. Un lock sulle
    copie della mail non basterebbe da solo: anche «Sposta» dovrebbe
    rifiutare un progetto su cui la mail è stata appena rimessa in coda.
    Finestra di millisecondi, costo un run: non vale il codice.
  - **La scelta riscrive TUTTE le copie**: `project_id`, `scope_project_ids`
    e `uncertain_project_ids` cambiano in ogni casella che contiene la mail
    (stessa chiave), non solo in quella di chi sceglie; la mail torna da
    classificare dappertutto, e la classificazione si fa una volta.
  - ⚠️ **Limite accettato: fra la scelta e il giro del worker**, se il
    progetto viene archiviato, o se chi ha scelto perde la visibilità, la
    mail si classifica con zero candidati e finisce `ignored` senza
    proposta (per l'archivio: il worker non carica un progetto archiviato;
    la visibilità di chi ha scelto il worker non la ricontrolla). Si
    rimedia con «Riproponi».
  - ⚠️ **Limite accettato: il `summary` è condiviso fra le copie.** La
    riclassificazione dopo la scelta riscrive la lettura della mail in
    OGNI casella che la contiene, anche in quelle di chi non vede il
    progetto scelto. Il prompt vieta al riassunto di citare task e persone
    dei candidati (voce «La proposta CONDIVISA», limite del prompt), ma è
    un divieto al modello, non una garanzia: chi mostra il riassunto in
    una superficie nuova riapra questa voce.
    Riaperta il 10 dic 2026 per la card «Quale progetto?»: il server manda
    il riassunto SOLO sulle «Quale progetto?», a chi vede la mail E tutti
    i candidati della domanda
    (le regole stanno nella voce «La proposta CONDIVISA», limite del
    prompt); a chi non li vede tutti arriva null.
- **`choose_project`: la «Quale progetto?» ha un servizio SUO, mai
  `dispatchAction` (riscritta il 30 nov 2026).** Fino al 29 nov 2026 la
  stessa azione aveva due semantiche opposte nella posta di prima (sul padre
  dello smistamento riapriva, sul figlio chiudeva) e una terza cugina,
  `reassign_project`, con un nome suo apposta. Con la posta di prima sono
  uscite tutte e tre da `apps/server/src/services/google-proposal.ts`. Oggi
  la «Quale progetto?» condivisa della posta (`chooseMailProposalProject`) e
  quella del calendario (`chooseCalendarProposalProject`) portano un
  `choose_project` sulla card, ma la decide `executeAction` col loro
  servizio, prima di `answerGoogleProposal`; il case di `dispatchAction`
  resta solo a rifiutarla (`action_failed`). ⚠️ **Le due non accettano gli
  stessi progetti (4 dic 2026, decisione del maintainer)**: quella della
  POSTA accetta qualunque progetto che chi sceglie VEDE e che non è
  archiviato, non solo `choose.projectIds` (punto 4 di «I candidati di una
  mail»); quella del CALENDARIO resta fra i candidati, com'era. Non si
  allineano «per coerenza»: è una scelta per la posta soltanto. La lezione resta: un nome
  d'azione con più semantiche non si unifica «per non ripetersi», gli si dà
  un servizio o un nome suo.
- **Una serie ricorrente è spenta di default, e la sua azione automatica non
  avvia MAI lavoro.** È la lezione diretta dell'incidente del 9 settembre
  2026 (fase 7b, design §1): `calendar_series.enabled` nasce `false` — senza
  configurazione una serie è un gruppo di righe inerte in `calendar_events`,
  mai candidata da `isReadyForProposal` (`apps/worker/src/google/calendar.ts`).
  Il percorso `auto: true` (`apps/worker/src/google/calendar-auto.ts`,
  chiamato da `runProposePhase` subito DOPO la publish, mai prima) scrive
  DIRETTAMENTE la milestone o la voce di backlog — **mai** attraverso
  `enqueueBacklogIntake` del server, che per il backlog avvierebbe un job
  d'intake: è esattamente il tipo di lavoro che un'automazione ricorrente non
  deve poter far partire da sola, perché il suo costo si moltiplica per il
  numero di occorrenze. Verificato con un test esplicito
  (`apps/worker/src/google/poller.test.ts`, "il percorso auto non fa MAI
  partire un job AI") che conta le righe di `ai_jobs`/`backlog_jobs` dopo il
  percorso automatico per tutte e tre le azioni: deve restare zero. Chi
  aggiunge una quarta azione a una serie (`calendar_series.action`) faccia
  passare anche lei da `calendar-auto.ts`, non da un servizio del server.
  ⚠️ **L'unica eccezione è dell'area 7 (Q8, fetta 3)**: un passo di Claude di
  un'automazione può partire senza un umano, col budget mensile prima di
  OGNI passo e senza azioni (`docs/invariants/automations.md`, «I passi di
  Claude»). Una serie del calendario NON la prende: `calendar-auto.ts` non
  nomina esecutori di agenti (`apps/worker/src/automations/q8-exception.test.ts`).
- **Un appuntamento passato non diventa MAI una proposta (fase 9, fix di
  review).** `isReadyForProposal` (`apps/worker/src/google/calendar.ts`)
  richiede `startsAt >= now` per un evento SINGOLO esattamente come per
  un'occorrenza di serie — non solo quest'ultima, come prima del fix. Il
  motivo è la stessa lezione dell'incidente del 9 settembre da una porta
  nuova: prima della fase 9 il controllo era ridondante (la finestra di
  ingestione partiva da `now`, un evento passato non entrava mai), ma il
  Task 1 della fase 9 allarga la finestra a `now - 30gg`
  (`CALENDAR_LOOKBACK_DAYS`) — senza il controllo, ogni riunione di lavoro
  dell'ultimo mese sarebbe diventata una proposta di milestone con scadenza
  già passata, tutte insieme al primo tick. **Tre punti devono restare
  d'accordo**, verificato a fix fatto con un grep mirato dopo ogni modifica
  futura a questa regola: `isReadyForProposal` (il cancello vero), la query
  del propose phase in `apps/worker/src/google/poller.ts` (che lo replica in
  SQL — le due DEVONO dire la stessa cosa o il difetto torna dall'altra
  porta) e il conteggio `stats.ready` calcolato in fase di ingestione
  (stesso file, poco sotto: è ciò che il log espone come «N da proporre» e
  ciò che i test leggono come `calendarReady`). Un test esplicito fissa il
  caso che ha reso visibile il difetto: `apps/worker/src/google/
  calendar.test.ts`, "trenta riunioni di lavoro del mese scorso: zero
  proposte" — conta zero notifiche pubblicate.
- **Il corpo HTML di un'email: dove si conserva, e dove no.** ⚠️ Questa
  invariante diceva «non si conserva mai» (fase 9) ed è stata **riscritta,
  non cancellata**, dalla migrazione 0076 («la posta si legge per
  conversazione», 14 set 2026): il motivo che conteneva regge ancora, ed è
  il motivo per cui la cache sta dove sta.
  **Cosa è cambiato**: l'HTML originale si conserva in `email_bodies` — una
  tabella a sé, una riga per messaggio, `ON DELETE CASCADE` dal padre —
  perché ogni tap su «Mostra l'originale» ri-scaricava il messaggio da
  Gmail: si usciva dalla schermata, si rientrava, e lo ri-scaricava.
  **Si conserva GREZZO, e si sanifica a ogni lettura.** `sanitizeEmailHtml`
  (allowlist di tag/attributi, mai denylist — `packages/google/src/gmail.ts`)
  resta **nel percorso di RISPOSTA** di `GET
  /api/me/mail/:source/:id/original` (`apps/server/src/routes/me-mail.ts`) e
  gira su ogni lettura, da Google o da cache che sia. Chi è tentato di
  scrivere in colonna il sanificato «tanto è già pulito» faccia il conto
  dell'alternativa: ogni riga resterebbe congelata alla versione del filtro
  che l'ha scritta, e correggere il filtro richiederebbe una colonna di
  versione più un ri-scaricamento da Google per ogni riga. Col grezzo, una
  correzione vale retroattivamente su tutta la cache, senza migrazioni di
  dati. Il rischio dell'HTML non è stare in una colonna — lì è dato, non
  viene eseguito — è cosa esce verso il client.
  **Cosa NON è cambiato**: tutto il resto della difesa. L'HTML esce sempre
  sanificato, si rende in un `<iframe sandbox>`
  (`apps/web/src/components/mail-reading-pane.tsx`) **senza**
  `allow-scripts` né `allow-same-origin` — i due permessi che farebbero
  uscire il documento dal suo recinto — con le immagini remote neutralizzate
  di default (spostate in `data-src`, mai in `src`: sono il vettore classico
  dei pixel di tracciamento) finché chi legge non chiede di mostrarle.
  **Le immagini remote (28 nov 2026)** passano dal proxy del server
  (`GET /api/me/mail/:source/:id/images/:n`, `apps/server/src/mail-images/`):
  per POSIZIONE nel corpo, mai per URL; il corpo si legge da questa cache e
  si sanifica come per `/original`; i byte delle immagini non si conservano
  da nessuna parte, e gli URL non finiscono nei log (solo l'host). Nella
  nuova app arrivano come `data:` e la CSP del frame resta `img-src data:`.
  ⚠️ **Scelta accettata (revisione di sicurezza, M7)**: per la parità MCP la
  rotta è anche `mail.image` (`download_file`), quindi un client MCP può
  chiedere un'immagine, e con lei un pixel di tracciamento, senza il gesto
  «Show images» di una persona. Il mittente vede l'IP del server e sa che
  l'email è stata «aperta». È la stessa capacità di chi legge dall'app,
  senza il clic.
  **E soprattutto**: la ragione per cui la cache è una TABELLA A SÉ dal nome
  esplicito e non una colonna accanto a `email_messages.text_excerpt`. Un
  corpo persistito lì sarebbe un'affermazione implicita «questo è ciò che
  Stubwise ha letto», e per l'HTML non è vero — nessun codice lo legge se non
  la persona che clicca. `text_excerpt` è ciò che la CLASSIFICAZIONE ha letto
  (il testo su cui il modello ha deciso); `email_bodies` è una copia per CHI
  LEGGE. I due non vanno sullo stesso piano, e la rilettura dell'originale
  non tocca `text_excerpt` — c'è un test che lo fissa
  (`apps/server/src/routes/me-mail.test.ts`).
  **Nessuna scadenza sulla cache, e non è una svista**: un messaggio Gmail è
  immutabile, una volta inviato non cambia più. L'unico modo in cui la copia
  può diventare falsa è che il messaggio sparisca da Gmail — e allora sparisce
  la riga padre, che si porta dietro questa col CASCADE. Per la stessa ragione
  la potatura di `email_messages` non va toccata per lei.
- **Un appuntamento che hai RIFIUTATO non diventa mai una proposta, e i punti
  d'accordo sono TRE — non quattro (15 set 2026, design §1).** Il dato
  (`attendees[].responseStatus`) c'era dalla fase 9 ed era pure mostrato, ma
  nessuna condizione lo consultava. Ora il cancello vive in
  `hasDeclinedInvitation` (`packages/shared/src/calendar-attendance.ts`),
  l'UNICO posto in cui «quali risposte bloccano» è scritto, ed è applicato
  nei tre punti che devono restare d'accordo — stessa forma dell'invariante
  sull'appuntamento passato qui sopra: `isReadyForProposal`
  (`apps/worker/src/google/calendar.ts`, dove `attendees` e `mailboxEmail`
  sono OBBLIGATORI nel tipo apposta: un cancello che si spegne quando un
  chiamante dimentica un campo non è un cancello), la query del propose phase
  che lo replica in SQL (`apps/worker/src/google/poller.ts`) e il conteggio
  `stats.ready` poco sopra.
  ⚠️ **SOLO `declined` blocca.** `tentative` e `needsAction` no, ed è una
  decisione presa guardando i dati veri del maintainer, non prudenza: alle
  riunioni di lavoro ricorrenti quasi nessuno risponde formalmente, e
  allargare toglierebbe di mezzo la maggior parte degli appuntamenti veri —
  un falso negativo che nessuno noterebbe, perché una proposta che non nasce
  non lascia traccia. Non essere fra i partecipanti (l'evento è tuo e basta)
  **non è un rifiuto**: è `null`, e chi legge non deve travestirlo.
  **La clausola SQL non è una copia decorativa di `isReadyForProposal`, e il
  test che lo dimostra esiste**: togliendola i test resterebbero quasi tutti
  verdi (il controllo JS a valle dà lo stesso esito osservabile, zero
  proposte), TRANNE per una serie — l'occorrenza rifiutata verrebbe comunque
  SELEZIONATA, entrerebbe nel dedup per-tick `seriesAttemptedThisTick`, e
  solo dopo verrebbe scartata, bruciando l'unica occasione della serie in
  quel giro. In prodotto: rifiutare la riunione di lunedì zittirebbe quella
  di giovedì. Il test è `apps/worker/src/google/poller.test.ts`,
  «un'occorrenza rifiutata non consuma lo slot per-tick».
  **Il rifiuto SOPRAVVENUTO chiude la card, non la lascia lì.** Il cancello
  impedisce a una proposta di NASCERE; per una già pubblicata serve altro, o
  un appuntamento proposto lunedì e rifiutato martedì resterebbe
  confermabile, creando una milestone per una riunione a cui non si va.
  `syncCalendar` la chiude con `CALENDAR_DECLINED_OUTCOME`
  (`outcome.type = 'declined'`) e marca la notifica `handled`, nella stessa
  transazione. Due paletti: l'esito dice **da cosa** è stata chiusa
  (distinguibile da un `ignored` qualunque, stessa forma di
  `superseded_by_message`) e la card resta leggibile fra le gestite, mai
  sparita; e vale **solo per una proposta ancora aperta** — una già
  confermata non si tocca, la milestone esiste e cancellarla è un'altra
  cosa. Un appuntamento mai proposto non riceve nessun esito, ed è ciò che
  gli permette di tornare a proporre da solo se lo riaccetti. Chiudere qui è
  legittimo — mentre per la posta serviva più cautela — perché **l'ha chiuso
  il maintainer, non il modello**: rifiutare un invito è una sua azione
  esplicita su Google, e Stubwise smette di chiedergli una cosa a cui ha già
  risposto.
- **Lo stato normalizzato del calendario NON sa nulla del rifiuto, ed è
  deliberato (15 set 2026).** `calendarStatusCaseSql`
  (`apps/server/src/routes/calendar-status.ts`) dichiara nel suo docblock di
  replicare `isReadyForProposal`, quindi sembra il QUARTO punto da tenere
  d'accordo con l'invariante qui sopra. **Non lo è, e non va reso tale**:
  risponde a un'altra domanda — «in che stato è questa riga da mostrare», non
  «è pronta a proporre» — e insegnarle il rifiuto vorrebbe dire rifare
  `hasDeclinedInvitation` in SQL su OGNI lettura di `/mail` e `/calendar`,
  cioè un quinto posto da tenere allineato per guadagnare un'etichetta.
  **La conseguenza, da conoscere prima di appoggiarci qualcosa**: un
  appuntamento rifiutato che non ha mai avuto una proposta resta `new` **per
  sempre**, e non diventerà mai `proposed`. Va bene perché l'etichetta di
  quello stato è «Nuova», neutra: non promette «da proporre», quindi non dice
  una bugia. Ma chi un domani ci appoggia un **filtro** o un **contatore**
  («quante ne restano da proporre?») starebbe promettendo qualcosa che per
  quelle righe non succederà mai — e quello sì sarebbe un difetto. Chi ne ha
  bisogno guardi `attendees` più l'indirizzo della casella con
  `hasDeclinedInvitation`, mai quello stato. Il rifiuto **sopravvenuto**
  invece passa di lì, perché scrive un `outcome.type` (`declined`) che quella
  CASE deve mappare: senza, cadrebbe nell'`else` e la riga si mostrerebbe
  «Eseguita», che è falso. È mappato su `ignored` e **non** su un valore
  nuovo di `mailItemStatusSchema`: è un enum che l'app mobile legge, e non lo
  si paga per un'etichetta.
  Corollario già chiuso, da non riaprire: «Riproponi» su un appuntamento
  rifiutato era un **no-op silenzioso** (la rotta azzerava l'esito, il tick
  dopo riapplicava il cancello, la riga restava `new` dopo che la UI aveva
  detto ok). Ora `POST /api/me/mail/calendar/:id/repropose` risponde **409
  `not_reproposable`** dicendo il perché, senza toccare l'esito.
- **`cc_addresses` è NULLABLE mentre `to_addresses` non lo è, e non è
  un'incoerenza da uniformare (16 set 2026).** È la prima cosa che qualcuno
  vorrà «sistemare», e uniformarla romperebbe una cosa che non si vede.
  I due valori dicono cose diverse: `null` = «riga scritta PRIMA della
  colonna, non lo sappiamo», `[]` = «lo sappiamo, non c'era nessuno in
  copia». Su quella distinzione si regge INTERAMENTE lo script di recupero
  (`apps/server/scripts/backfill-email-cc.ts`), la cui condizione di ripresa
  è `cc_addresses is null`: con un `not null default '{}'` quella condizione
  smetterebbe di distinguere le righe mai guardate da quelle senza copia, e
  lo script tornerebbe a Gmail **a ogni lancio** per ogni email che
  legittimamente non aveva nessuno in copia — cioè la maggioranza. C'è un
  test che lo fissa da entrambi i lati: `buildEmailMessageInsert` scrive `[]`
  e mai `null` per un messaggio senza header `Cc`
  (`apps/worker/src/google/sync.test.ts`), e il recupero al secondo giro non
  chiama Google nemmeno una volta (`backfill-email-cc.test.ts`).
  Verso il client la distinzione **non arriva**: `searchMailHitSchema`
  appiattisce a `[]` (`cc: r.ccAddresses ?? []`), perché una riga di ricerca
  non ha niente di diverso da dire nei due casi. Esiste per il recupero, non
  per chi legge.
  **Lo script di recupero tocca SOLO quella colonna**, ed è l'altra metà
  della regola: mai `text_excerpt` (è ciò che la CLASSIFICAZIONE ha letto),
  mai `status`, mai `outcome`, mai una riga di `email_proposals` — una
  proposta aperta non deve accorgersi che è passato — e non fa partire nessun
  job e nessuna notifica, stessa dottrina del percorso `auto` del calendario.
  I test lo verificano sui VALORI prima/dopo, non sull'esito dello script.
- **`to` e `cc` si MOSTRANO, non si cercano (16 set 2026).** `MAIL_TSV`
  (`apps/server/src/routes/search.ts`) non li include, e allargarlo è una
  decisione di prodotto, non un'ottimizzazione: cercare un indirizzo trova
  già le email di quella persona dal mittente e dall'oggetto, mentre
  includere i destinatari farebbe comparire una mail in copia a mezza
  azienda cercando chiunque di quella mezza azienda. C'è un test negativo che
  lo fissa (una parola che esiste SOLO fra i `cc` non trova la
  conversazione).
- **La ricerca della posta non incrina `mailbox_owner`, e il test che lo
  verifica è NEGATIVO (15 set 2026, design §3).** `GET /api/search` ha un
  gruppo `mail` che cerca CONVERSAZIONI (`DISTINCT ON (account_id,
  thread_id)`, non messaggi: tre risposte dello stesso scambio sono un
  risultato, come nella pagina Posta). Il filtro è
  `google_accounts.user_id = utente corrente` dentro l'INNER JOIN, e **nessun
  ruolo scavalca** — non esiste un ramo `if (admin)` da sbagliare, perché non
  esiste affatto. È l'invariante `mailbox_owner` della fase 6, non un
  requisito nuovo: la ricerca non deve poterla incrinare.
  ⚠️ **Il test che la presidia cerca una parola che esiste SOLO nel messaggio
  dell'altro utente** (`apps/server/src/routes/search.test.ts`), e verifica
  ANCHE il verso opposto — che il proprietario quella parola la trovi — così
  un risultato vuoto non può essere una query che non funziona. Contare i
  risultati non basterebbe: con due messaggi diversi un conteggio giusto può
  nascondere la riga sbagliata.
  Due scelte di quel gruppo che non vanno «semplificate»: la `where` ha un
  ramo **ILIKE** oltre al full-text perché Postgres tokenizza un indirizzo
  come UNA parola (`mario@acme.test`), quindi cercare «mario» con
  `websearch_to_tsquery` non trova niente — e un pezzo di nome è il modo in
  cui si cerca la posta; e include i messaggi di **contesto**
  (`admitted = false`), perché quel limite esiste per non farli diventare una
  CARD, non per impedirne la lettura — e cercare è leggere.
- **La posta NON entra nella cronologia della ricerca, ed è una scelta di
  RETENZIONE prima che di enum (15 set 2026).** `searchEntityTypeSchema` non
  ha il valore `mail` e non va aggiunto senza affrontare prima il motivo
  vero: una voce di `search_history` porta `title`/`subtitle`
  **denormalizzati**, quindi registrare una conversazione copierebbe
  l'oggetto di un'email in una SECONDA tabella — fuori da `pruneOldEmails`.
  Un messaggio cancellato da Gmail e potato da noi lascerebbe il suo oggetto
  nei «recenti» per sempre. Il secondo motivo (l'`ALTER TYPE` su
  `search_entity`, con la trappola delle migrazioni batch e un binario
  vecchio che non saprebbe serializzare `/api/search/history`) è reale ma
  viene dopo. Sul web la guardia è `isRecordable` in
  `global-search-palette.tsx`, con un test che verifica che un ticket invece
  SÌ si registri: la guardia è sulla posta, non sulla cronologia in generale.
  **Nella nuova app (28 nov 2026)** la guardia è doppia: `RECENT_TYPES`
  (`apps/desktop/src/renderer/data/searchHistoryModel.ts`) non ha la posta, e
  le righe del gruppo Mail della ⌘K non portano `remember`
  (`palette/CommandPalette.tsx`). Un test apre un'email dalla ⌘K e verifica
  che non resti traccia (`CommandPalette.recent.test.tsx`, «la posta MAI»).
  Sul server, `POST /api/search/history` con `type: "mail"` risponde 400
  (`search.test.ts`).
- **Una serie resta raggiungibile anche senza occorrenze nella finestra
  visibile (fase 9, fix di review).** Spostando la configurazione di una
  serie nel pannello di dettaglio (design §3, Task 7), una serie le cui
  occorrenze cadono tutte fuori da [-30gg, +60gg]
  (`CALENDAR_LOOKBACK_DAYS`/`CALENDAR_WINDOW_DAYS`) sarebbe stata
  irraggiungibile da nessuna vista — il caso esatto delle 730 righe
  dell'incidente del 9 settembre 2026, e peggio: non sarebbe stata
  SPEGNIBILE se accesa con `auto: true`. Corretto prima del merge: la
  sidebar `CalendarSeriesSidebar` (`apps/web/src/components/
  calendar-series-sidebar.tsx`) elenca TUTTE le serie viste, senza filtro di
  finestra (stesso `GET /series` della 7b, che non ha mai filtrato per
  finestra — il buco era solo nella UI), richiudibile e chiusa di default
  per non costare un blocco fisso in una colonna stretta. Chi tocca la
  pagina calendario non rimuova questa sidebar "per pulizia": è l'unico
  punto d'accesso per una serie fuori dalla finestra della griglia.
- **«Membro ESPLICITO» vuol dire anche «persona di una workspace» (27 nov
  2026, workspace, D17).** Dove questo file dice che contano i membri
  ESPLICITI e non gli admin impliciti, le persone di una workspace che
  contiene il progetto contano come membri: hanno una riga in
  `project_access` (0239, `docs/invariants/permissions.md`). Vale per:
  - i progetti candidati di una mail (`loadCandidateProjects`);
  - i progetti dagli invitati di un appuntamento (`attendeeProjects`);
  - i destinatari delle proposte condivise del calendario, anche della
    «Quale progetto?» (`eventInviteeIds` / `inviteesOfAny`).

  Un full admin in quanto tale resta FUORI come prima: l'esclusione riguarda
  il fatto che vede tutto, non la workspace. Test:
  `apps/worker/src/google/workspace-google.test.ts`. **Eccezione dal 4 dic
  2026, solo per i candidati di una MAIL** (non le riunioni, non il
  calendario): i progetti che un destinatario full admin vede entrano dopo
  quelli espliciti, con un tetto loro (voce «I candidati di una mail»).
- **Una proposta che si decide dalla card è chiusa quando la card è chiusa,
  e lo si DERIVA a lettura (27 nov 2026).** Le proposte di prima
  (`mailbox_owner`) e quelle del calendario per casella si decidono dalla
  LORO card (`answerGoogleProposal` la reclama): se la card è `handled` la
  proposta non è più decidibile, qualunque cosa dica ancora la riga. Succede
  archiviando la card senza decidere («segnata gestita», `handled_action`
  `archive`, o nullo prima della 0186): la riga resta `proposed`. La regola
  sta in UN posto, `cardRule` in
  `apps/server/src/services/mail-proposals-legacy.ts` (con `legacyOpenSql`
  per i conteggi), e la usano la vista (`GET /api/me/mail/proposals`, quindi
  Home, «Da decidere» e `list_mail_proposals`), la decisione (`409
  already_handled` con chi ha chiuso la card) e il badge della conversazione.
  Lo stato derivato: `handed` se la card si è chiusa PASSANDOLA (esiste la
  `google.proposal_handed` della riga), altrimenti `ignored`, con chi ha
  chiuso la card e quando. Nessuna migrazione e nessuna scrittura sulla
  riga, apposta: un'archiviazione ripristinata riapre la card, e con lei la
  proposta. Le proposte condivise non ne hanno bisogno: si decidono dalla
  riga (`mail-proposals-decide.ts`), e archiviare la propria card non le
  chiude per gli altri. Test: `me-mail-proposals.test.ts`, «la card gestita
  senza decisione chiude la proposta».
- **Date e fonti di una proposta si DERIVANO a lettura** (10 dic 2026,
  richiesta del maintainer; `apps/server/src/services/mail-proposal-sources.ts`,
  test `me-mail-proposals-sources.test.ts`). La vista porta `chainCreatedAt`,
  `updatedAt` e `sources`, mai scritti nel jsonb della notifica: una card
  vecchia li ha senza riscrivere niente. Un caricatore per PAGINA (quattro
  query più le due di `resolveRecipientUserIds` per ogni mail fra thread),
  mai uno per card.
  - **`createdAt` resta la nascita della RIGA, e ordina «Da decidere»**: una
    riproposta porta novità e resta fra le recenti (scelta del maintainer,
    test «l'ordine di «Da decidere» segue la riga»). La data mostrata è
    `chainCreatedAt ?? createdAt`, su desktop e MCP.
  - **«Creata»** (`chainCreatedAt`) è la nascita della CATENA: una riproposta (`integrates`/
    `replaces`) non riscrive la proposta, ne fa nascere una nuova con
    `classification.supersedesProposalIds`. La catena si risale nello STESSO
    progetto, al più 20 passaggi (`CHAIN_MAX_DEPTH`).
  - **«Aggiornata»** è l'ultima modifica VERA: la nascita di questa se ne
    supera altre, un'azione chiusa da sola (`auto_done.at`), una chiusura
    `applied` della proposta. NON lo sono `updated_at` (si muove anche per
    decisioni, notifiche e riaperture), un «Sembra fatta» (una fonte, ma non
    cambia la proposta) e le modifiche dei campi («Edit»), che non si
    salvano prima della decisione. Mai cambiata: null.
  - **Le fonti** (in ordine cronologico): la mail d'origine, le mail
    d'origine delle superate, le mail di `auto_done` (raggruppate, con le
    azioni), le chiusure `applied` della proposta intera, le righe
    `suggested` (solo su una proposta ancora da decidere), i rilasci. La
    chiusura FINALE dopo una parziale porta `action_indices` ma non entra in
    `auto_done`: è una fonte `closure` a sé (si salta solo una riga già fra
    i `closureId` di `auto_done`).
  - **Privacy** (review della #203). Mittente e oggetto di una fonte li vede:
    un DESTINATARIO della proposta (`email_proposal_recipients`) per le mail
    dello stesso thread (la Scelta 7 vale per i destinatari); per il resto,
    cioè fra thread o per chi NON è destinatario (una proposta passata letta
    da un Project Lead, un full admin: `mailbox_owner` non include mai gli
    admin), solo chi è fra gli indirizzi di quella mail
    (`resolveRecipientUserIds`). Agli altri «Una mail» con la sola data. Mai
    il corpo. Il link (`thread` + `messageId`) è la COPIA di chi guarda:
    senza, niente link. Scelta conservativa: chi ha ricevuto la mail in
    CCN (non compare negli indirizzi) e non ne ha la copia non vede una
    fonte fra thread. Test negativi in `me-mail-proposals-sources.test.ts`
    (Project Lead e full admin su una proposta passata).
  - **Desktop**: la card (Home e Posta) mostra «Creata il … · aggiornata il
    …» e il blocco «Fonti»; una mail si apre con `/mail/<thread>?message=<id
    della riga>`, che apre quel messaggio e lo porta in vista, anche con la
    conversazione già aperta (si apre il messaggio, fuori dalla fascia dei
    chiusi). Aprendo una conversazione dall'elenco `message` si toglie. In Home, con
    le fonti, la riga d'origine email non si ripete. Le proposte di una
    riunione e del calendario non hanno fonti (restano con la loro origine).
  - **MCP**: `list_mail_proposals` le scrive dalla stessa risposta (parità).
