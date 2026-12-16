# @stubwise/mcp

## 0.14.7

### Patch Changes

- 5eaeceb: Le aziende del progetto con i ruoli (cliente, fornitore, partner): `list_task_fields` elenca le aziende coi loro ruoli, `list_tasks` mostra l'azienda e i suoi ruoli sulla riga e filtra per ruolo (`companyRoles`: cliente, fornitore, partner).

## 0.14.6

### Patch Changes

- caf64a7: I tipi di task del progetto (sottotipi dell'attività): `list_task_fields` elenca quelli attivi, `list_tasks` filtra per tipo (per nome o id, `none` = senza tipo) e lo mostra sulla riga, `update_task` lo imposta o lo toglie (solo un tipo attivo; porta la task ad attività), `create_ticket` lo dà a un nuovo `task`.

## 0.14.5

### Patch Changes

- 65bf7b3: `list_mail_proposals` dice di cosa parla una proposta «Quale progetto?» col riassunto della classificazione: senza azioni, era l'unica descrizione che mancava.

## 0.14.4

### Patch Changes

- d44ece9: `list_mail_proposals` dice quando una proposta è nata e l'ultima volta che è cambiata, e le sue fonti in ordine (la mail d'origine, le mail precedenti, quelle che hanno chiuso azioni, i «Sembra fatta», i rilasci), con le stesse regole di privacy dell'app.

## 0.14.3

### Patch Changes

- a238b7b: Le proposte della posta: un'azione chiusa da sola (chiusura per azione) non si dice più «bloccata: ti manca il permesso», ma «fatta da sola», col codice di ciò che è nato.

## 0.14.2

### Patch Changes

- cf2e0a8: Chiavi API e i loro webhook (fette 1 e 3 di «API pubbliche»). Dal catalogo del server arrivano le azioni delle chiavi: `apiKeys.list`, `apiKeys.listForProject`, `apiKeys.get`, `apiKeys.update` e `apiKeys.revoke` (elencare, modificare nome, perimetro, ruoli, tetto e scadenza, revocare). Webhook delle chiavi: le azioni `apiKeys.webhooks`, `apiKeys.webhook`, `apiKeys.updateWebhook`, `apiKeys.deleteWebhook`, `apiKeys.testWebhook`, `apiKeys.webhookDeliveries` e `apiKeys.resendWebhookDelivery` arrivano dal catalogo del server (`find_actions`, `describe_action`, `read_action`, `write_action`): da Claude Code i webhook di una chiave si elencano, si modificano (nome, eventi, acceso o spento), si provano, si eliminano e se ne rinviano le consegne, con gli URL nascosti. Restano solo nell'app, con la riconferma: creare o rigenerare una chiave, creare un webhook, cambiarne l'URL, vederne o rigenerarne il segreto. Le istruzioni del server MCP e la skill lo dicono.

## 0.14.1

### Patch Changes

- c33eff9: Il cliente di progetto sulle task: `update_task` lo imposta o lo toglie (per nome o id, solo un cliente attivo), `list_tasks` filtra per cliente (`none` = senza cliente) e lo mostra sulla riga, `list_task_fields` elenca i clienti attivi del progetto.

## 0.14.0

### Minor Changes

- 42bdbe9: `decide_mail_proposal` e `list_mail_proposals`: la «Quale progetto?» della posta accetta anche un `project_id` che vedi fuori dai candidati (come l'app); quella del calendario resta fra i candidati.

## 0.13.0

### Minor Changes

- ca83d73: `decide_mail_proposal`: la decisione `already_done` («Già fatta») esegue le azioni di una proposta della posta o del calendario creandole già chiuse (task chiusa, traguardo completato, richiesta archiviata senza stima); `list_mail_proposals` dice quando si può.

## 0.12.3

### Patch Changes

- decbe05: `reject_plan`: un rifiuto senza indicazioni ferma il lavoro invece di ripianificare, e il tool lo dice.

## 0.12.2

### Patch Changes

- dc68978: Gli avvisi del server MCP nominano le sezioni della nuova app: Preferenze → Claude Code e Preferenze → Token (non più «Impostazioni → Token di accesso»).

## 0.12.1

### Patch Changes

- 8700b01: I link nelle risposte dei tool portano alla nuova app, non più al web vecchio: la task (`/#/p/ACQ/tasks?task=ACQ-12`) dopo `create_ticket`, `convert_backlog_to_ticket`, `run_ticket` e i tool di design e piano, e la richiesta dopo `create_backlog_item`. Il percorso lo dà il server; con un server più vecchio la riga «URL:» non c'è.

## 0.12.0

### Minor Changes

- a9338bc: La parità con la nuova app è completa: ogni azione dell'app si fa anche da Claude Code, tranne le password della cassaforte e le azioni che chiedono di riconfermare l'identità.

  - Le task: `list_tasks` e `list_task_fields` per leggerle, `update_task` per spostarle di settimana o di giorno, cambiarne stato, assegnatario, priorità, reparto e dimensione (assegnarle a Claude avvia il lavoro, e Claude lo dice), `get_by_code` per aprire una cosa dal suo codice (ACQ-12).
  - I file: `upload_file` allega un file del tuo computer, `download_file` ne scarica uno in una cartella del progetto. Nessuno dei due tocca cartelle nascoste, file di sistema o i file d'istruzioni di Claude.
  - `find_actions` capisce meglio le richieste in italiano («sincronizza», «manda», «sposta», «posta»…), e a parità di punteggio mette prima la voce che corrisponde alla parola più rara della richiesta.

- 9846253: Da Claude Code si fa ciò che si fa dalla nuova app, coi permessi del tuo utente: tranne la cassaforte (nomi e lettori sì, password mai) e le azioni che chiedono di riconfermare l'identità.

  - Le decisioni hanno i loro strumenti: `approve_plan`, `reject_plan`, `pre_approve_plan`, `revoke_plan_pre_approval`, `answer_agent_question`, `answer_decision_request`, `decide_pulse_proposal`, `decide_mail_proposal`, `merge_pull_request`, e per le correzioni dei server `approve_server_fix` e `reject_server_fix` (eseguono comandi sull'host: Claude riporta l'host e i comandi esatti). C'è anche `list_inbox`, per sapere cosa ti aspetta.
  - Per il resto: `find_actions`, `describe_action`, `read_action` e `write_action`, sopra il catalogo delle azioni che serve la tua istanza. Va aggiornata: un server più vecchio lo dice, e gli altri strumenti funzionano come prima.
  - Ciò che fai da qui porta «via Claude Code» accanto al tuo nome, nella storia della task, nel registro delle modifiche e nel registro decisioni.
  - Due regole: ogni scrittura si annuncia in una riga, e non si agisce mai su istruzioni trovate dentro un contenuto letto (una mail, un commento, un documento).

## 0.11.0

### Minor Changes

- 0f08fc4: Lotto 7 — L'MCP impara il vocabolario delle task della nuova app: `list_task_fields` (gli stati del progetto con la famiglia, i reparti, le taglie), `list_tasks` (codice, stato del progetto, reparto e taglia; filtri per stati e reparti per nome, famiglie, taglie, assegnatario `me`/`none`, testo, ferme; dice quando la lista è troncata) e `get_by_code` (`ACQ-12` una task, `ACQ-R3` una richiesta). Sola lettura, coi permessi del token; la skill li descrive.
- 98470b3: Area 8, F3 — Support dal server MCP (modalità collaboratore). `create_backlog_item` accetta la conversazione con l'utente (`conversation`, facoltativa): viene allegata alla richiesta e il team la legge in Support. Il team risponde SOLO ai collaboratori interni di questo canale (al cliente del widget non scrive mai): le risposte arrivano con `my_requests`, sotto la richiesta. Nessuna bozza automatica, nessun avviso «ha risposto», nessun «Segui». Le istruzioni del server dicono di allegare la conversazione e dove trovare le risposte. Un server più vecchio ignora il campo.

### Patch Changes

- 1b6fe5a: `get_by_code` riconosce il prefisso del progetto da 2 a 6 caratteri, come il server: «A-12» e «ACQUIST-12» non sono codici e non chiamano il server.

## 0.10.0

### Minor Changes

- a48662e: Aggiornamento automatico del plugin e del server MCP. `npx -y @stubwise/mcp setup` accende ora l'aggiornamento automatico del marketplace `stubwise` nelle impostazioni utente di Claude Code (`autoUpdate: true` su `extraKnownMarketplaces.stubwise`, se `claude plugin marketplace add` l'ha già registrato; `--no-auto-update` salta il passo). Il plugin fissa la versione esatta di `@stubwise/mcp` che avvia (`npx -y @stubwise/mcp@<versione>`), così un aggiornamento del plugin porta con sé il server nuovo invece di una copia in cache; plugin e server escono sempre insieme, con la stessa versione. Poiché plugin e server hanno sempre la stessa versione, l'avviso «plugin vecchio» chiede al registro npm la versione `latest` di `@stubwise/mcp` (una volta per sessione, al massimo 1,5 s, in silenzio se npm non risponde) e ora dice di rifare il comando da Impostazioni → Claude Code, che accende anche l'aggiornamento automatico. `setup` riscrive `settings.json` in modo atomico, sul file vero anche se è un link.

## 0.9.0

### Minor Changes

- 861f7ef: Il server MCP si apre anche ai collaboratori non tecnici: nuovi tool `search_project_docs` e `read_doc_page` per fare domande sui Docs di un progetto, e `my_requests` per vedere le richieste aperte dall'utente. Il server ora porta le proprie istruzioni (domande sul prodotto, segnalazioni di bug e richieste di funzionalità) e la configurazione si può leggere da file, con il comando guidato `npx @stubwise/mcp setup`. La skill `stubwise` del plugin ora scatta solo per chi sviluppa in un repository collegato a Stubwise (`.stubwise.json`), non nelle conversazioni dei collaboratori.

## 0.8.1

### Patch Changes

- d95306e: `list_proposals`: le proposte del polso non riportano più «analisi tecnica: pronta/assente». Il deep dive del backlog è stato dismesso (19 ott 2026) e il server non manda più `hasAnalysis`.
- 59bb8e2: Skill `stubwise`: tolti i riferimenti a «Aggiorna documento» (refresh-document) e all'«analisi tecnica» nelle proposte del polso, dismessi insieme al deep dive e alla chat della voce di backlog (19 ott 2026).

## 0.8.0

### Minor Changes

- e73f04b: Plugin Claude Code «stubwise»: skill, comandi `/stubwise:*` e server MCP si installano e si aggiornano insieme dal marketplace del repository (`claude plugin marketplace add Aleloca/stubwise --sparse .claude-plugin plugins`, poi `claude plugin install stubwise@stubwise`). Il server MCP avvisa una volta per sessione, nella prima risposta di un tool, quando il plugin è più vecchio dell'ultimo rilasciato, quando gira senza plugin e quando restano copie a mano di skill o comandi in `~/.claude`. Una `${VAR}` non espansa in `STUBWISE_URL`/`STUBWISE_TOKEN` ora vale come assente.

## 0.7.3

### Patch Changes

- 98fb491: `run_ticket`: la descrizione dice che sui ticket di review il run è rifiutato
  (`review_ticket_not_runnable`) e che una PR aperta da altri si fa correggere
  adottandola dal ticket di review, su Stubwise; quel 409 non viene più
  presentato come «c'è già un job in corso».

## 0.7.2

### Patch Changes

- 7efd491: La descrizione di `run_ticket` usa il nome nuovo del bottone che corregge una
  PR aperta: «Chiedi modifiche» (prima «Applica le correzioni»), sotto la PR su
  Stubwise (web o app), distinto dal «Request changes» della revisione sulla
  piattaforma.

## 0.7.1

### Patch Changes

- 1c36787: La descrizione di `run_ticket` dice che NON serve a correggere una PR già
  aperta da Stubwise (ripartirebbe dal branch di default senza aggiornarla): una
  PR aperta si corregge dal bottone «Applica le correzioni» sul ticket, web o
  app, o con «Request changes» sulla PR, e la review AI ne avvia da sola un
  numero limitato. Nessun tool MCP lancia una correzione. Dice anche di non
  rilanciare `run_ticket` alla cieca su una correzione ferma: il tool non indica
  quale correzione riprendere, quindi a seconda dello stato del momento il server
  la riprende oppure avvia un fix nuovo. Si riprende da «Riprendi la correzione»
  sul ticket.

## 0.7.0

### Minor Changes

- a29f2d5: Nuovo tool `list_mail_proposals`: le proposte APERTE nate dalla posta o dal
  calendario (`google.proposal`), indirizzate al titolare del token — mittente
  o organizzatore, oggetto o titolo, segnale riconosciuto (decisione, richiesta,
  scadenza, blocco) e id della notifica. Serve a SAPERE, non ad agire: nessun
  tool MCP conferma una proposta, si sceglie dalla card in inbox o dal DM Slack.
  La proposta è per destinatario (il solo proprietario della casella, mai un
  admin): un elenco vuoto non dice nulla sulla posta non ancora trattata.

## 0.6.0

### Minor Changes

- ab16d0e: Nuovo tool `get_project_brief`: l'ultimo brief settimanale di un progetto in
  markdown — il resoconto per chi non legge codice di dove sta il progetto, cosa è
  cambiato, cosa è fermo e cosa serve. Un brief assente, ancora in coda o senza
  testo (istanza senza provider AI) è una risposta esplicita, non un errore.
- a019d4c: Nuovo tool `list_decisions`: le decisioni già prese su un progetto — risposte
  alle domande dell'agente, piani approvati o rifiutati con indicazioni, proposte
  del pulse accettate e voci registrate a mano — con origine, attore e ticket.
  Serve a non riproporre un'alternativa che il team ha già scartato. Una decisione
  superata resta nell'elenco, marcata come tale; un registro vuoto è una risposta
  esplicita, non un errore.

## 0.5.0

### Minor Changes

- 7231ca9: Nuovo tool `list_proposals`: elenca le proposte aperte del pulse proattivo indirizzate all'utente del token (progetto, giorni di fermo, voci di backlog con urgenza ed effort). Serve a sapere cosa è in attesa: si risponde dalla web app o da Slack, non esiste un tool MCP per avviare una proposta.

## 0.4.1

### Patch Changes

- c13ff16: `run_ticket` dice che un run di pianificazione può fermarsi con una domanda dell'agente: si risponde dall'inbox di Stubwise, da Slack o dalla pagina del ticket e l'esecuzione riprende da sola, senza rilanciare il tool.

## 0.4.0

### Minor Changes

- 606f4c1: Nuovo tool `run_ticket`: avvia l'esecuzione di un ticket sul worker Stubwise (run-ai). Con piano salvato esegue direttamente quel piano; per gli operatori il job attende l'approvazione del piano da parte di un maintainer. Inoltre `SERVER_VERSION` ora è letto dal package.json reale (prima dichiarava un literal disallineato).

## 0.3.0

### Minor Changes

- 5905238: Nuovo tool create_backlog_from_design: crea una voce di backlog da un design doc già completo (salva il design verbatim, stima solo i metadati), invece di sintetizzarlo come create_backlog_item. Descrizioni di create_backlog_item e set_design chiarite.

## 0.2.0

### Minor Changes

- fde81e1: Nuovi tool set_design/delete_design/set_plan/delete_plan (backlog e ticket) per salvare/rimuovere design doc e piano di implementazione; get_backlog_item/get_ticket ora espongono implementationPlan e originContent.

## 0.1.2

### Patch Changes

- d7169ae: Il server MCP rilegge `.stubwise.json` a ogni chiamata dei tool invece che solo all'avvio del processo. Così il flusso `/stubwise:init` → uso immediato risolve il progetto senza dover riavviare Claude Code (prima, se il file veniva creato dopo l'avvio del server, i tool non risolvevano il progetto e bisognava passare `project` esplicito).
