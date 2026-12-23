# Deploy: voci per fase e per rilascio

> Estratto da `CLAUDE.md` (14 ott 2026) per tenerlo sotto il limite di
> dimensione: il contenuto è invariato. I rimandi «sopra»/«sotto», «qui sopra»
> e «vedi la voce …» si riferiscono alla struttura originale: le voci di
> deploy stanno in `docs/operations/deploy-log.md`, le invarianti trasversali
> in `CLAUDE.md` (sezione «Invarianti e trappole»), quelle per area in
> `docs/invariants/*.md`.

Ogni voce dice cosa ribuildare, in che ordine, migrazioni, env, passi
manuali post-deploy e **rollback**. Leggi la voce pertinente PRIMA di un
deploy o di un rollback che la tocca.

- **Fase 0 (inbox/notifiche)**: rebuild **server+worker+caddy insieme**
  (migrazione 0063 all'avvio del server; senza il worker nuovo le notifiche
  restano in outbox); env opzionale `NOTIFY_POLL_SECONDS` (default 5, 0 = spegne
  la consegna, webhook incluso); app Slack: aggiungere gli scope `chat:write` e
  `im:write`, reinstallarla nel workspace e risalvare il bot token in
  Impostazioni → Slack; poi collegare gli account Slack in /team (chi è collegato
  inizia a ricevere DM subito, preferenza disattivabile dall'Account).
- **Fase 1 (domande dell'agente, `ask_user`)**: rebuild **server+worker+caddy
  insieme** (migrazione 0064 all'avvio del server; il worker nuovo è l'unico che
  sa parcheggiare e riprendere i job in `awaiting_input`, il server nuovo l'unico
  che accetta le risposte, il bundle nuovo l'unico che le mostra). Env opzionale
  `AGENT_QUESTION_MAX_ROUNDS` (default 5, **minimo 1**: `0` è rifiutato all'avvio
  del worker — non esiste un interruttore per disattivare le domande). ⚠️ La
  ripresa del piano può lanciare due run di pianificazione (un `--resume`
  fallito più il fallback pieno), quindi **l'invariante di staleness sale da
  129' a 139'**: se in `.env` c'è un `WORKER_STALE_MINUTES` esplicito ≤ 139 il
  worker si rifiuta di partire (il default 150 va bene). **Nessun
  passo Slack manuale**: i bottoni delle domande usano gli scope già installati
  con la fase 0. Post-merge: ricopiare la skill aggiornata in
  `~/.claude/skills/stubwise/SKILL.md` (finché non lo fai, le sessioni Claude
  Code locali girano con la skill vecchia, senza la guardia che vieta di
  rilanciare `run_ticket` su un job fermo su una domanda) e mergiare la PR di
  versioning Changesets che pubblica `@stubwise/mcp` con la nuova descrizione di
  `run_ticket`. **Rollback**: la fase è additiva (schema e kind nuovi, niente
  rimosso), ma su un'immagine vecchia i job rimasti in `awaiting_input` non
  hanno più un consumatore e restano fermi in silenzio → vanno rilanciati a mano
  con run-ai sui ticket coinvolti.
  ⚠️ **Fino al fix del 2 ott 2026 la funzione non ha mai funzionato**: tutti i
  run che offrono `ask_user` (pianificazione, ripresa del piano, chat del
  backlog in modalità CODE) girano in `--permission-mode plan`, e in plan mode
  il CLI `claude` rifiuta ogni tool MCP che non si dichiari read-only, anche se
  è in `--allowedTools` («Cannot call mcp__stubwise_ask__ask_user while in
  plan mode.»). L'agente ripiegava decidendo da solo e nessuno se ne
  accorgeva: `agent_questions` in prod aveva zero righe. La correzione è
  `annotations: { readOnlyHint: true }` sul tool
  (`apps/worker/src/ask-user-mcp/server.ts`). Servono entrambe: l'allowlist da
  sola non basta in plan mode, e l'annotazione da sola fa chiedere al CLI un
  permesso che in `-p` nessuno concede. Rebuild del solo worker. Chi aggiunge
  un tool MCP a un run in plan mode lo annoti read-only, o non verrà mai
  chiamato.
- **Fase 2 (pulse proattivo)**: rebuild **server+worker+caddy insieme**
  (migrazione 0065 all'avvio del server; il worker nuovo è l'unico che ha il
  poller che rileva i progetti fermi e pubblica il `project.pulse`, il server
  nuovo l'unico che sa eseguire «Procedi» — convert della voce di backlog + run
  con approvazione obbligatoria del piano —, il bundle nuovo l'unico che sa
  disegnare la card delle proposte e il toggle sul progetto). Env opzionali:
  `PULSE_POLL_MINUTES` (default 15, **0 = spegne la feature**, ed è il
  rollback), `PULSE_TIMEZONE` (fuso IANA della finestra d'invio, default `UTC`,
  **in prod `Europe/Rome`**; ⚠️ un valore non valido fa **fallire l'avvio del
  worker**, di proposito: meglio un worker che non parte di un pulse mandato
  all'ora sbagliata), `PULSE_SEND_HOUR` (0..23, default 9: il pulse parte solo
  nella finestra `[ora, ora+1)` locale) e `PULSE_WEEKDAYS_ONLY` (default true,
  tace sabato e domenica). **Attivazione per progetto** dal dettaglio progetto
  in /team, **solo se il backlog di discovery è già acceso** (il pulse propone
  voci di backlog: senza backlog non ha nulla da dire — la UI tiene il toggle
  disabilitato e il poller pesca solo i progetti con **entrambi** i flag);
  default off, quindi al deploy nessun progetto riceve pulse.
  Cadenza per progetto (`pulseEveryDays`, 1..30, default 3) nello stesso form.
  **Nessun passo Slack manuale**: la card e i bottoni riusano scope e superficie
  interattiva delle fasi 0/1. Post-merge: (a) mergiare la PR di versioning
  Changesets che pubblica `@stubwise/mcp` con il tool `list_proposals` — il tool
  arriva agli utenti a quel merge, **non** al deploy dell'istanza; (b) ricopiare
  la skill aggiornata in `~/.claude/skills/stubwise/SKILL.md` **sulle macchine
  degli altri sviluppatori** (questa è già allineata). **Rollback — due strade
  che NON si equivalgono**: (1) *spegnere la feature* è la strada innocua:
  `PULSE_POLL_MINUTES=0` (o i toggle per progetto) e il pulse tace subito, senza
  toccare lo schema né le immagini, con le notifiche già in inbox che restano
  usabili; (2) *tornare all'immagine server precedente* **NON è sicuro** finché
  in `notifications` esiste anche UNA riga `project.pulse`, **incluse quelle già
  gestite** (che il binario vecchio incontra nella tab "Gestite"): il kind non
  esiste in quell'immagine, `inboxPageSchema` fa fallire la serializzazione e
  salta **tutta `/api/inbox` con un 500** — non una card degradata. È la lezione
  della fase 1 in forma nuova. Chi deve davvero scendere di immagine deve prima
  **eliminare quelle righe** da `notifications` (o metterle da parte in una
  tabella d'appoggio): segnarle gestite NON basta — non esiste uno stato che le
  nasconda, la tab "Gestite" le rilegge tutte.
- **Fase 3 (registro plugin/skill)**: rebuild **server+worker+caddy insieme**
  (migrazione 0066 all'avvio del server — 3 tabelle NUOVE, `plugins`,
  `plugin_jobs`, `project_plugins`; il worker nuovo è l'unico che materializza,
  fa lo smoke e carica i plugin nei run, il server nuovo l'unico che espone il
  registro e le abilitazioni, il bundle nuovo l'unico che disegna Impostazioni →
  Plugin e la sezione Plugin del progetto). Serve il **volume `claude-plugins`
  montato in `/plugins` SOLO sul worker** (il server legge l'inventario dal DB e
  non deve vedere i file): è già in `docker-compose.yml`, ma su un host che
  ricrea i servizi a mano va verificato. Env opzionali: `PLUGIN_POLL_SECONDS`
  (default 20, **0 = nessuna materializzazione parte**) e `PLUGINS_DIR` (default
  `/plugins`, **deve coincidere col mount**). **Nessun passo manuale
  obbligatorio**, e al deploy nessun plugin esiste: il registro nasce vuoto e i
  run hanno l'argv di sempre. Post-deploy: da Impostazioni → Plugin aggiungere
  `https://github.com/obra/superpowers.git` @ `v4.0.3`, attendere `ready` +
  smoke `passed`, poi abilitarlo sui progetti applicando il **preset
  consigliato**; e lanciare una volta gli **scenari golden** (vedi sopra).
  **Rollback — tre livelli, e solo il primo è pieno**: (1) *togliere i plugin
  dai run* si fa **dalla UI**, disabilitandoli sui progetti o rimuovendoli dal
  registro; è l'unica strada che li fa uscire davvero dai run. ⚠️
  `PLUGIN_POLL_SECONDS=0` **non** è quella strada: congela il registro (nessun
  fetch, nessuno smoke, nessun plugin *nuovo*) ma i plugin **già materializzati
  restano nei run**, perché la copia per-run legge DB e volume, non il poller.
  (2) *scendere di immagine sul worker* riporta l'argv storico (niente
  `--plugin-dir`, niente `--setting-sources`): innocuo per i run, ma i
  `plugin_jobs` restano senza consumatore e un plugin preso a metà resta
  `materializing` in silenzio finché non torna il worker nuovo (che poi lo
  recupera da sé con il recovery degli orfani). (3) *scendere di immagine sul
  server* **è sicuro qui**, al contrario della fase 2: la fase è davvero
  additiva — tre tabelle nuove, **nessun valore aggiunto a un enum esistente e
  nessun kind nuovo che entri nella risposta di una rotta già esistente**,
  quindi non esiste l'equivalente del `project.pulse` che faceva saltare tutta
  `/api/inbox`. Le rotte `/api/plugins` e `/api/projects/:id/plugins`
  semplicemente non esistono più (404) e il migratore ignora la 0066 già
  applicata; ma **il caddy va sceso insieme**, altrimenti il bundle nuovo chiama
  rotte che non ci sono. Il volume `claude-plugins` e le righe del registro
  sopravvivono a tutto: non c'è niente da ripulire.
- **Fase 4 (app mobile + notifiche push)**: rebuild **server+worker+caddy
  insieme** (migrazione 0067 all'avvio del server — nuova tabella
  `device_tokens`, nuova colonna `users.notify_push`, nuovo valore `push`
  sull'enum `delivery_channel`; il worker nuovo è l'unico che sa consegnare
  su quel canale tramite il relay, il server nuovo l'unico che espone
  `/api/auth/mobile-login`, `/api/me/devices*` e il campo `push` in
  `/api/me/notification-prefs`, il bundle caddy nuovo l'unico che disegna il
  toggle push in Impostazioni → Account). **L'app mobile stessa NON fa parte
  di questo rebuild**: si distribuisce a parte via TestFlight/Play (vedi
  `apps/mobile/README.md`) e si aggiorna dagli store, non dai nostri deploy —
  è la premessa dell'invariante "solo cambi additivi" qui sotto. Env
  opzionale sul worker: `PUSH_RELAY_URL` (assente = punta di default al relay
  pubblico che operiamo noi, `https://push.stubwise.aleloca.dev`; stringa
  vuota = push spente, **è il rollback della sola consegna** senza toccare
  schema o immagini; un URL https = quel relay — ⚠️ nel compose la sintassi è
  `${VAR-default}` col trattino nudo, non `:-`: coi due punti una stringa
  vuota in `.env` verrebbe rimpiazzata dal default). **Deploy del relay**
  (solo sul nostro VPS, mai sulle istanze self-hosted): `cp
  caddy.d/relay.caddy.example caddy.d/relay.caddy`, DNS `push.<dominio>` →
  VPS, `PUSH_RELAY_HOST=<dominio>` + credenziali APNs/FCM in `.env`, poi
  `docker compose --profile relay up -d --build push-relay caddy` (senza
  `--profile relay` il servizio non si builda né si avvia: vedi
  `apps/mobile/README.md`, sezione "Il relay push", per il dettaglio
  di ogni credenziale). **Rollback — non è simmetrico fra i due valori nuovi
  in `packages/shared`, verificato leggendo schemi e route, non assunto**:
  (1) il valore enum `push` di `delivery_channel` **non compare in nessuna
  risposta di rotta esistente** (né `deliveryChannel` né `channel` sono letti
  fuori da `packages/db` e dal poller del worker) — scendere di immagine sul
  server è sicuro quanto lo era in fase 3: un poller vecchio marca ogni riga
  `push` `skipped / channel_not_implemented` e non la ripesca più (innocuo se
  il rollback è anche del worker), ma nessuna rotta smette di rispondere.
  (2) **`notificationPrefsViewSchema` è diverso, ed è il rischio vero**: ha
  `push: z.boolean()` **obbligatorio** ed è la risposta di
  `GET /api/me/notification-prefs`, una rotta **preesistente** (dalla fase 0).
  Scendere di immagine sul server qui non fa **crashare il server** (il
  binario vecchio non sa di `push` e non lo produce, quindi non c'è
  l'equivalente del 500 di `inboxPageSchema` in fase 2) — ma l'app mobile
  **già installata** valida quella stessa risposta con lo schema `push`
  obbligatorio compilato al suo interno, e un rollback del server gliela
  fa arrivare **senza quel campo**: esattamente il caso "rimuovere un campo
  da una risposta che un client mobile già installato si aspetta", la prima
  voce della sezione "Invarianti e trappole" qui sotto. Il rollback del
  server in fase 4 è quindi sicuro per il server e per il web (rifatto
  insieme al caddy), ma **rompe l'app mobile già in mano agli utenti** finché
  non si torna avanti.
- **Fase 5 (roadmap, brief settimanale, registro decisioni)**: rebuild
  **server+worker+caddy insieme** (migrazione 0068 all'avvio del server —
  nuovo valore `project.brief` sull'enum `notification_kind` **in uno
  statement a sé** e mai usato nella stessa migrazione (vedi la trappola
  delle migrazioni batch qui sotto), colonne **nullable** su `ai_jobs`
  (`plan_summary`), `pr_reviews` (`pr_summary`) e `milestones`
  (`description`, `closed_at`), colonne con default su `projects`
  (`weekly_brief_enabled`, default `false`) e `notification_settings`
  (`notify_brief`, default `true` — è il toggle d'istanza del kind, in
  Impostazioni → Notifiche, non una preferenza per utente: `notificationPrefs`
  **non cambia**, quindi da lì la trappola della fase 4 sull'app mobile non
  passa — ci passava però da un'altra porta, `weeklyBriefEnabled` in
  `projectSchema`, che la review ha colto obbligatorio e che ora è
  `.default(false)`: vedi la regola generale in "Invarianti e trappole"), un
  `DROP NOT NULL` su
  `milestones.repository_id` (la milestone è di progetto: il repo d'origine è
  un dettaglio, e la creazione dalla UI non lo manda più) e due tabelle NUOVE
  `project_briefs` e `project_decisions`; il worker nuovo è
  l'unico che genera i riassunti "in breve" e che ha il poller del brief, il
  server nuovo l'unico che espone timeline, review, brief e decisioni — e
  l'unico che sa serializzare un'inbox che contiene `project.brief` —, il
  bundle nuovo l'unico che disegna la Roadmap, il brief e il registro
  decisioni). Env opzionali sul worker: `SUMMARIES_ENABLED` (default `true`;
  `false` spegne **solo** la generazione dei riassunti — `plan_summary` e
  `pr_summary` restano `NULL` e le card tornano a mostrare quello che
  mostravano prima), `SUMMARY_MODEL` (vuoto/assente = **lo stesso di
  `PR_REVIEW_MODEL`**: stesso profilo di run, solo testo e read-only, non ha
  senso tenerne allineati due), `BRIEF_POLL_MINUTES` (default 15, **0 =
  spegne la feature**, ed è il rollback: non nasce più nemmeno un brief
  richiesto a mano dalla UI), `BRIEF_WEEKDAY` (1 = lunedì … 7 = domenica,
  default 1 — e il **periodo segue il giorno**: spostandolo al venerdì il
  brief copre venerdì→giovedì, senza altra configurazione) e
  `BRIEF_SEND_HOUR` (0..23, default 9, finestra `[ora, ora+1)`). ⚠️ Il fuso è
  **`PULSE_TIMEZONE`, riusato e non duplicato**: è l'unico fuso
  dell'istanza — chi sposta il pulse sposta anche il brief, di proposito.
  **Attivazione per progetto** (`weeklyBriefEnabled`) dal dettaglio progetto,
  **default off**: al deploy nessun progetto riceve brief. **Passo manuale
  post-deploy — backfill una tantum degli eventi di chiusura**: fino a questa
  fase solo `PATCH /api/tickets/:id` scriveva uno `status_changed`, quindi le
  chiusure fatte dal webhook git (PR mergiata → `done`) non hanno lasciato
  traccia e la timeline mostrerebbe come chiusi i soli ticket chiusi a mano.
  Sul VPS, **dentro il container server**, prima in prova e poi davvero:
  `docker compose exec server node
  dist/scripts/backfill-ticket-done-events.js --dry-run`, poi lo stesso senza
  `--dry-run`. È **idempotente** (salta i ticket che hanno già uno
  `status_changed` verso `done`) e **non** è una migrazione di proposito:
  tocca molte righe storiche e va lanciato quando si vuole. ⚠️ In prod si
  lancia col **`node` compilato**, non con `pnpm --filter @stubwise/server
  backfill:ticket-events` (quello è la forma di sviluppo): l'immagine di
  runtime è un `pnpm deploy --prod` e **non contiene né `tsx` né pnpm**, e il
  Postgres del compose non pubblica porte sull'host, quindi non è nemmeno
  raggiungibile dal checkout in `/opt/stubwise`. Per questo il build del
  server emette anche `dist/scripts/` (`apps/server/tsconfig.scripts-build.json`):
  chi aggiunge uno script operativo lo tenga sulle sole dipendenze di
  produzione. Altri post-merge: mergiare la PR di
  versioning Changesets che pubblica `@stubwise/shared` e `@stubwise/mcp`
  (tool `get_project_brief` e `list_decisions` — arrivano agli utenti a quel
  merge, **non** al deploy dell'istanza) e ricopiare la skill aggiornata in
  `~/.claude/skills/stubwise/SKILL.md` sulle macchine degli altri
  sviluppatori. **Nessun passo Slack manuale**: la card del brief riusa scope
  e superficie interattiva delle fasi 0/1/2. **Rollback — tre strade, e solo
  le prime due sono innocue**: (1) *spegnere le feature*:
  `BRIEF_POLL_MINUTES=0` (o il toggle per progetto) e nessun brief nasce più;
  `SUMMARIES_ENABLED=false` e nessun riassunto viene generato. Nessuna delle
  due tocca schema o immagini, e quello che è già stato prodotto resta
  leggibile. (2) *scendere di immagine sul worker* è innocuo per i run: i
  brief rimasti `running` restano orfani **in silenzio** finché non torna il
  worker nuovo, che poi li recupera da sé col recovery degli stantii — nessun
  intervento manuale. (3) *scendere di immagine sul server* **NON è sicuro**
  finché in `notifications` esiste anche UNA riga `project.brief`, **incluse
  quelle già gestite**: `notificationKindSchema` è un enum **chiuso**, il
  binario vecchio non conosce quel valore, `inboxPageSchema` fa fallire la
  serializzazione e salta **tutta `/api/inbox` con un 500** — non una card
  degradata. È esattamente la lezione di `project.pulse` in fase 2, e vale
  qui identica: chi deve davvero scendere di immagine deve prima **eliminare
  quelle righe** (`delete from notifications where kind = 'project.brief';`,
  o spostarle in una tabella d'appoggio). Segnarle gestite NON basta: la tab
  "Gestite" le rilegge tutte. Le colonne e le due tabelle nuove sopravvivono
  a tutto e il migratore ignora la 0068 già applicata; ma **il caddy va sceso
  insieme al server**, altrimenti il bundle nuovo chiama rotte che non ci
  sono — e non solo: il body di creazione delle milestone dell'immagine
  vecchia esige `repositoryId`, che la UI nuova non manda più. (Le milestone
  già create senza repo, invece, non sono un problema: `repositoryId` non è
  mai stato nella *risposta*, nemmeno prima, quindi nessuna rotta smette di
  serializzare — verificato leggendo lo schema di risposta su `main`, non
  assunto.)
- **Fase 6 (Gmail e Calendar)**: rebuild **server+worker+caddy insieme**
  (migrazione 0069 all'avvio del server — nuovo valore `google.proposal`
  sull'enum `notification_kind` **in uno statement a sé**, come
  `project.pulse` in fase 2 e `project.brief` in fase 5 (vedi la trappola
  delle migrazioni batch qui sotto), sei tabelle NUOVE (`google_workspaces`,
  `google_accounts`, `oauth_states`, `project_email_routes`,
  `email_messages`, `calendar_events`), colonna
  `notification_settings.notify_google_proposal` (default `true`), colonna
  `agent_runs.email_message_id` col check allargato a
  `num_nonnulls(job_id, pr_review_id, email_message_id) = 1`, e il CHECK di
  `project_decisions.source` allargato a `email`; il worker nuovo è l'unico
  che ha il poller per-casella che sincronizza Gmail e Calendar, classifica i
  segnali e pubblica le proposte, il server nuovo l'unico che espone il
  registro Workspace, l'OAuth delle caselle, il routing per progetto e la
  pagina Posta, il bundle nuovo l'unico che disegna Impostazioni → Google,
  Account → Caselle Google, la sezione «Posta» del progetto e `/mail`). Env
  nuove sul worker: `GMAIL_POLL_MINUTES` (default 5, **0 = spento — è il
  rollback innocuo**: nessuna casella viene più sincronizzata),
  `GMAIL_MODEL` (default `haiku` — la classificazione è un run di solo
  testo, senza tool, su una directory vuota: il modello piccolo basta),
  `GMAIL_RETENTION_DAYS` (default 90, giorni di conservazione dei messaggi in
  stato TERMINALE — `actioned`/`ignored`/`failed` — oltre i quali il poller
  li cancella; `proposed` non si tocca mai, è una card ancora aperta in una
  inbox; 0 = nessuna potatura) e `GMAIL_MAX_PER_TICK` (default 20, tetto di
  messaggi classificati per casella per giro — il tetto di spesa). **Nessun
  toggle per progetto per Google in sé**: un admin deve registrare almeno un
  Google Workspace (Impostazioni → Google) prima che chiunque possa
  collegare una casella; le regole di routing per progetto (sezione «Posta»
  nel dettaglio progetto) sono opt-in per costruzione — **nessuna regola =
  nessun messaggio in perimetro per quel progetto**, il pre-filtro scarta il
  messaggio prima ancora di scaricarne il corpo. **Rollback — due livelli,
  come le fasi 2 e 5**: (1) `GMAIL_POLL_MINUTES=0` ferma la sincronizzazione
  senza toccare schema né immagini — è la strada innocua, e le caselle
  restano collegate, pronte a ripartire da dove erano; (2) *scendere di
  immagine sul server* **NON è sicuro** finché in `notifications` esiste
  anche UNA riga con `kind='google.proposal'`, **incluse quelle già
  gestite**: stesso identico problema di `project.pulse` in fase 2 e
  `project.brief` in fase 5 — `notificationKindSchema` è un enum chiuso, il
  binario vecchio non conosce quel valore, `inboxPageSchema` fa fallire la
  serializzazione e salta **tutta `/api/inbox` con un 500**, non una card
  degradata. Va eliminata prima (`delete from notifications where
  kind='google.proposal';`, o spostata in una tabella d'appoggio — segnarla
  gestita NON basta, la tab "Gestite" le rilegge tutte). **Post-deploy
  (maintainer)**: creare l'app OAuth interna in ogni Google Workspace
  dell'organizzazione (guida utente in `apps/docs`, «Integrations → Google
  Workspace»), registrarla in Impostazioni → Google, poi ogni utente collega
  la propria casella da Account → Caselle Google e un maintainer di progetto
  configura le regole di routing sui progetti che devono ricevere posta.
- **Fase 6b (un'email, più progetti)**: rebuild **server+worker+caddy
  insieme** (migrazione 0070 all'avvio del server — una tabella NUOVA
  `email_proposals` (stato e claim PER RIGA, unique `(email_message_id,
  project_id)`), colonna `email_messages.scope_project_ids uuid[]` NOT NULL
  default `{}` (il perimetro completo dei progetti che combaciano, non solo
  il vincitore), backfill nella stessa migrazione delle righe esistenti in
  `classified`/`proposed` con `project_id` non nullo verso una riga figlia
  equivalente — in prod oggi zero messaggi ingeriti, ma la migrazione resta
  corretta per il caso con dati; nessun enum nuovo, un solo batch. Il worker
  nuovo è l'unico che scrive/legge i figli e applica il tetto sul fan-out, il
  server nuovo l'unico che sa eseguire una proposta per riga figlia (claim
  indipendente) e servire la pagina Posta per proposta). **Modello
  cambiato**: un'email che tocca N progetti (il PERIMETRO completo del
  routing — `scopeProjectIds` in
  `packages/notifications/src/email-routing.ts`, tutti i progetti con
  `matchedRuleCount > 0`, non solo il vincitore né solo i pari merito) genera
  N proposte INDIPENDENTI, una per progetto (`email_proposals`), ciascuna col
  proprio ciclo di conferma — non più una sola proposta sul "vincitore", con
  tutto il resto perso in silenzio. Il **calendario resta uno a uno**: un
  evento produce sempre e solo una proposta (`calendar_events`, non toccata
  da questa fase, ancora vincitore/parità → progetto ambiguo). Env nuova sul
  worker: `GMAIL_MAX_PROJECTS_PER_MESSAGE` (default **5**,
  `apps/worker/src/config.ts`, tetto sul fan-out applicato DOPO la
  partizione per progetto — senza, una mail in copia a dieci progetti
  genererebbe dieci card; sopravvivono i progetti con più proposte valide).
  **Retention consapevole dei figli** (`pruneOldEmails`,
  `apps/worker/src/google/poller.ts`): un messaggio è potabile solo quando
  (1) è stato almeno classificato (`status <> 'new'`: un messaggio mai
  guardato non ha mai potuto avere figli), (2) OGNI figlio è terminale
  (`actioned`/`ignored`/`failed`, e l'insieme vuoto — nessun figlio —
  soddisfa banalmente la condizione) e (3) NESSUN figlio ha una notifica
  ancora aperta (`status <> 'handled'`) — quest'ultima è difesa in
  profondità, non un controllo ridondante: non si fida dell'ordine con cui
  `dispatchAction` chiude la notifica prima di scrivere lo stato terminale
  sul figlio, lo riverifica riga per riga. La soglia resta su `updated_at`
  DEL PADRE (toccato a ogni chiusura di un figlio); la cascata (`ON DELETE
  CASCADE` su `email_proposals.email_message_id`) pota i figli insieme al
  padre, nessuna azione applicativa in più. **`choose_project` deprecata in
  generazione**: il fan-out risponde già alla domanda "di quale progetto è
  questa mail", quindi non è più prodotta per le proposte nuove; resta
  ESEGUIBILE solo sulle card pubblicate PRIMA di questa fase
  (`apps/server/src/services/google-proposal.ts`, caso `"choose_project"` in
  `dispatchAction`) — confermarla chiude il figlio corrente (quello del
  progetto ambiguo/sbagliato) con un outcome `reassigned_project`, ma
  **deliberatamente NON sposta** `email_proposals.project_id` sul progetto
  scelto (violerebbe l'unique `(email_message_id, project_id)` se il fan-out
  ha già creato quella riga) e **deliberatamente NON tocca più**
  `email_messages.status`: la versione pre-6b lo rimetteva a `'new'`,
  riclassificando l'intero messaggio e azzerando le proposte sorelle ancora
  aperte — esattamente ciò che questa fase impedisce a tutte le altre azioni
  terminali. **Rollback**: nessun kind di notifica nuovo, nessun valore
  aggiunto a un enum esistente — la 6b non aggrava il problema già noto di
  `google.proposal` (fase 6 qui sopra: la riga va sempre svuotata prima di
  scendere di immagine sul server). C'è però un problema NUOVO e specifico
  alla 6b, verificato leggendo `findSourceRow` in entrambe le versioni (prima
  e dopo il commit che introduce `email_proposals`): per una proposta EMAIL
  pubblicata DOPO il deploy della 6b, il binario vecchio cerca la notifica su
  `email_messages.proposal_notification_id` — colonna che il codice nuovo
  lascia NULL per un messaggio con figli (la scrive solo su
  `email_proposals.proposal_notification_id`, sul figlio) — non trova nulla,
  e `answerGoogleProposal` risponde `proposal_stale`, la stessa risposta di
  una proposta già presa da qualcun altro: nessun crash, nessun 500, solo una
  card che il binario vecchio non sa più confermare finché non si torna
  avanti (vanno chiuse a mano o si accetta di perderle). La lista/lettura
  (`GET /api/inbox`, `/mail`) non ne risente: lo schema dell'evento non è
  `.strict()`, il campo `projectId` in più che la 6b aggiunge al payload
  viene semplicemente ignorato dal binario vecchio. Il **calendario non è
  toccato** da questo problema: `calendar_events` scrive ancora
  `proposalNotificationId` direttamente sulla riga, identico prima e dopo la
  6b.
- **Fase 6c (ammissione della posta separata dall'attribuzione)**: rebuild
  **server+worker+caddy insieme** (migrazione 0071 all'avvio del server —
  TRE colonne nuove sul singleton `instance_settings`, tutte con default,
  nessun enum e nessuna tabella, un solo batch:
  `email_admit_workspace_domains boolean` default `true`,
  `email_admission_deny_labels text[]` default
  `{CATEGORY_PROMOTIONS,CATEGORY_SOCIAL,SPAM}`,
  `email_admission_deny_automated boolean` default `true`; il worker nuovo è
  l'unico che chiama `admit()` nel poller e passa il perimetro vuoto a tutti
  i progetti in classificazione, il server nuovo l'unico che espone `GET`/
  `PATCH /api/settings/mail-admission`, il bundle nuovo l'unico che disegna
  la sezione «Posta ammessa» in Impostazioni → Google e la copy corretta
  nella sezione Posta del progetto). **Modello cambiato**: l'ingresso di
  un'email nel sistema (**ammissione**, a livello di istanza — «è lavoro?»)
  è ora separato da dove va (**attribuzione**, a livello di progetto — «di
  quale progetto parla?»). `admit()` è una funzione pura nuova
  (`packages/notifications/src/email-routing.ts`); `matchRoutes` è
  **invariata** e resta la sola attribuzione. `inScope` (il campo che prima
  faceva da ammissione, `EmailRoutingResult.inScope`) è marcato
  `@deprecated` nel docblock ma **non rimosso**: lo usa ancora il
  **calendario** (`apps/worker/src/google/poller.ts`, che non ha
  ammissione, solo attribuzione) — verificato leggendo il sorgente, non
  assunto. Nel poller, il pre-filtro sui metadati chiama `admit(...)` invece
  di guardare `matchRoutes(...).inScope`; `matchRoutes` resta dov'era, dopo
  il download del corpo. **L'ordine di `admit()`, corretto il 17 set 2026 —
  scavalca il cancello solo chi ha nominato QUALCUNO**: (1) una regola che
  nomina un INTERLOCUTORE (`sender_address`, `sender_domain`, `gmail_label`)
  ammette SUBITO, esclusioni comprese — è la decisione dell'8 set, e per un
  mittente regge: un cliente che scrive dal suo ticketing, `List-Unsubscribe`
  incluso, deve arrivare; (2) le esclusioni (etichetta in `denyLabels`, poi —
  se `denyAutomated` — gli header `List-Unsubscribe`/`List-Id`/`Precedence:
  bulk|list|junk`/`Auto-Submitted` diverso da `no`); (3) superate quelle,
  ammettono le `keyword` e il dominio di lavoro (il mittente O un destinatario
  in `to`/`cc` su un Workspace registrato, escluso il dominio della casella
  ricevente); altrimenti `no_match`.
  ⚠️ **Una `keyword` NON è più fra quelle che scavalcano**, e la riga di prima
  («qualunque regola di progetto ammette subito») è falsa dal 17 set. Il
  motivo è misurato, non teorico: una keyword non nomina un interlocutore,
  descrive un CONTENUTO, e il contenuto lo scrive chiunque. In produzione 21
  delle 41 regole erano `keyword`, e l'oggetto di ogni notifica GitHub porta
  il nome del repository (`[Aleloca/stubwise] Run failed: CI`) — risultato: 23
  delle 37 proposte aperte erano notifiche automatiche, col cancello
  anti-automatico ACCESO e `looksAutomated` che riconosceva gli header giusti
  ma non li guardava mai per quei messaggi. `admit` gira sui soli METADATI,
  quindi una keyword può combaciare solo nell'OGGETTO: esattamente dove una
  macchina scrive il nome del progetto.
  Due dettagli di implementazione da non «semplificare»: il filtro esclude la
  sola `keyword` (`route.kind !== "keyword"`) e **non elenca i tipi ammessi**,
  così un tipo nuovo scavalca per default — il comportamento storico — e chi
  lo aggiunge deve declassarlo di proposito; e `matchRoutes` **non è stata
  toccata** né `EmailRoutingResult` ha un campo nuovo: la distinzione si fa
  filtrando le regole PRIMA di chiamarla, perché il calendario la usa con
  TUTTE le regole per la sua attribuzione e non deve accorgersi di niente.
  **Il caso nuovo — proposta di smistamento** (Task 5, il più delicato):
  quando un messaggio è ammesso ma il perimetro derivato da `matchRoutes`
  è VUOTO, `classify.ts`/`loadContext` non degrada più a "niente da
  proporre": i candidati diventano TUTTI i progetti dell'istanza (col
  contesto capato alle stesse righe per progetto di sempre) e la
  classificazione decide. Verificato leggendo `writeClassification`: **non
  sono due esiti, sono TRE, e la biforcazione non è semplicemente "perimetro
  vuoto"** — è una DEVIAZIONE deliberata dal testo del piano originale,
  documentata nel codice stesso:
  1. `classification.signal === 'none'` → `ignored`, invariato;
  2. `signal !== 'none'` ma un progetto era GIÀ risolto da `matchRoutes`
     senza ambiguità (`resolvedProjectId !== null`) e zero proposte
     sopravvivono alla rivalidazione → **`ignored`, non smistamento**: la
     proposta di smistamento chiederebbe "a quale progetto appartiene?"
     quando la risposta è già certa, il che non avrebbe senso — è lo stesso
     esito di prima della fase, solo la motivazione a valle è diversa (un
     ticket citato inesistente, una data già passata…);
  3. `signal !== 'none'` E nessun vincitore (`resolvedProjectId === null`:
     perimetro vuoto da ammissione senza regole, O regole in parità) →
     **nuovo**: il padre resta `classified` **senza creare nessun figlio**
     (`email_proposals`), con `email_messages.classification` in una forma
     DIVERSA — un'unione discriminata sullo stesso campo jsonb — marcata dal
     campo `triage: true` (`EmailTriageClassification` in `classify.ts`,
     verbatim: non è un valore di enum né uno stato nuovo, solo una forma
     diversa dello stesso jsonb, letta in modo tollerante da chi la
     rilegge). Porta `suggestedProjectIds` (fino a 3, i progetti che le
     proposte SCARTATE nominavano — può essere vuoto). Il poller
     (`runProposePhase`) seleziona questi padri al giro successivo e
     costruisce la proposta di smistamento (`buildTriageProposalEvent` in
     `apps/worker/src/google/proposal.ts`) **sul messaggio padre**, riusando
     `email_messages.proposal_notification_id` (rimasto libero per la posta
     dopo il fan-out della 6b): fino a 3 progetti suggeriti più «nessuno di
     questi». Scegliere «nessuno di questi» non è un `ignored` generico:
     l'`outcome` del padre porta `{ type: "triage_dismissed" }`, distinguibile
     in lettura da un `ignored` per mancanza di segnale (`outcome: null`).
  **`choose_project` — due semantiche DIVERSE, verificate leggendo
  `apps/server/src/services/google-proposal.ts` (il case `choose_project`
  in `dispatchAction`, e `ProposalSource.source`, un'unione a tre valori
  `"email" | "calendar" | "email_triage"`, non due)**:
  - `source.source === "email_triage"` (la proposta di smistamento, il
    PADRE) — **VIVA**: attribuisce il messaggio (`projectId` **e**
    `scopeProjectIds = [projectId]`, un perimetro di UN solo progetto) e lo
    **rimette in coda** (`status: "new"`, `proposal_notification_id: null`),
    NON lo chiude con `markSourceOutcome` — il prossimo tick lo riclassifica
    con un vincitore risolto, e da lì nascono le proposte vere (fase 6b);
  - `source.source === "email"` (una proposta FIGLIA, fase 6b, storica) —
    resta **DEPRECATA in generazione** come deciso in 6b: comportamento
    INVARIATO, chiude solo il figlio corrente con l'esito
    `reassigned_project`, non sposta `email_proposals.project_id`, non
    tocca `email_messages.status`. Eseguibile solo su card pubblicate PRIMA
    della 6b.
  - `source.source === "calendar"` non genera mai questa azione: lanciare
    lì sarebbe un'anomalia, non un `target_gone`.
  **Le tre difese di costo** (Task 6, `apps/worker/src/google/classify.ts`,
  funzione `classifyNewMessages`, in quest'ordine): (1) **`GMAIL_MAX_PER_DAY`**
  (default 200, per casella, 0 = nessun tetto) — contato dai run
  `agent_runs` (`email_classify`) delle ultime 24 ore per quella casella,
  un controllo UNA VOLTA prima di guardare qualunque messaggio: raggiunto,
  la classificazione si ferma per quella casella con una riga di log, i
  messaggi `new` restano `new` e sono ripresi il giorno dopo; (2) il **gate di budget
  mensile** — la STESSA verifica già usata dai fix
  (`instance_settings.monthly_budget_usd`, `monthlyCostUsd` di
  `@stubwise/db`), applicata ORA anche alla classificazione email: chiude un
  difetto preesistente per cui la posta erodeva il budget dei fix senza
  esserne mai frenata; (3) **`GMAIL_THREAD_COOLDOWN_MINUTES`** (default 60,
  0 = disattivato) — un controllo PER MESSAGGIO dentro il loop: un thread
  già classificato nella finestra viene saltato (resta `new`) e il ciclo
  passa al successivo, così un thread attivo non blocca la coda.
  **Rollback**: `PATCH /api/settings/mail-admission` (admin) con
  `admitWorkspaceDomains: false` riporta l'ammissione al comportamento
  della fase 6/6b (solo le regole di progetto ammettono) senza toccare
  schema né immagini — è la strada innocua, verificata in
  `admit()`/`settings.test.ts` ("interruttore spento"). **Scendere di
  immagine sul server ha un rischio NUOVO e specifico alla 6c**, verificato
  leggendo `findSourceRow` prima e dopo il commit che introduce il Task 5
  (non assunto): quella funzione, per una proposta di smistamento
  (`source: "email_triage"`) pubblicata DOPO il deploy della 6c, aggiunge
  una SECONDA query — assente in ogni binario precedente, 6b incluso — che
  cerca la riga su `email_messages.proposal_notification_id`. Un binario
  pre-6c prova solo `email_proposals` (vuota: il padre di uno smistamento
  non ha figli) e poi `calendar_events` (vuota), non trova nulla, e
  `answerGoogleProposal` risponde `proposal_stale` — la stessa risposta di
  una proposta già presa da qualcun altro: nessun crash, nessun 500, solo
  una card di smistamento che il binario vecchio non sa più confermare
  finché non si torna avanti. È la STESSA famiglia di trappola della
  `proposal_stale` già documentata in fase 6b, con la stessa causa di fondo
  (una query nuova che il binario vecchio non ha) ma un punto di innesco
  diverso (qui è la SECONDA query di `findSourceRow`, non la prima). Il
  **calendario non è toccato**: `calendar_events` scrive ancora
  `proposalNotificationId` direttamente sulla riga, identico a prima della
  6c.
- **Fase 7 (workflow guidato web per non-tecnici)**: rebuild
  **server+worker+caddy insieme** (migrazione 0072 all'avvio del server —
  additiva, **nessun enum nuovo**, un solo batch: tre colonne su `tickets`
  (`plan_approved_at`, `plan_approved_by_user_id` FK→users ON DELETE SET
  NULL, `plan_approved_digest`), una colonna nullable su `ai_jobs`
  (`failure_summary`), una tabella NUOVA `backlog_questions` con indice
  unico parziale sulla domanda APERTA per voce (`answered_at IS NULL AND
  dismissed_at IS NULL`) e un CHECK che lega `answer`/`answered_at`; il
  worker nuovo è l'unico che sa parcheggiare/riprendere un turno di chat sul
  backlog fermo su una domanda `ask_user` e generare il riassunto di un job
  fallito, il server nuovo l'unico che espone le rotte di pre-approvazione e
  le domande di backlog — e l'unico a cui sei rotte del backlog (viste,
  refresh, deep dive, merge, suggeriti) rispondono per un `member`, non solo
  per un admin —, il bundle nuovo l'unico che disegna il bottone
  "Approva in anticipo", il pannello a bottoni nella chat del backlog, la
  riga "passo successivo" e la vista polso in `/projects`). **Nessuna env
  nuova**: il riassunto del fallimento riusa `SUMMARIES_ENABLED`/
  `SUMMARY_MODEL` (stesso interruttore di `plan_summary`), e il tetto di
  domande per turno riusa `AGENT_QUESTION_MAX_ROUNDS` (fase 1) — contato
  però sulle domande della VOCE di backlog, non del job (qui il job cambia a
  ogni turno di chat, contarci sopra darebbe sempre 1).
  **Pre-approvazione del piano**: un maintainer approva in anticipo il piano
  CORRENTE di un ticket (`POST`/`DELETE /api/tickets/:id/pre-approve-plan`),
  così un operatore può far partire il fix senza fermarsi sul gate. **Non è
  un interruttore**: `plan_approved_digest` è lo SHA-256 del piano al
  momento dell'approvazione (`planDigest`, `packages/db/src/plan-digest.ts`)
  e il gate (`jobs.ts`, `needsApproval = (actor.role === "member" &&
  !planPreApproved) || input.requirePlanApproval === true`) confronta quel
  digest col piano ATTUALE — qualunque riscrittura del piano (rifiuto,
  rilancio con istruzioni, ripianificazione) fa decadere l'approvazione da
  sola, senza bisogno di azzerarla esplicitamente. `requirePlanApproval`
  (i run nati da una proposta pulse) vince SEMPRE, anche su un piano
  pre-approvato: chi clicca "Procedi" non ha letto un piano specifico.
  **Domande a bottoni ancorate alla voce di backlog**: `backlog_questions`
  è un GEMELLO deliberato di `agent_questions` (fase 1), non condiviso —
  niente `job_id`/`ticket_id` NOT NULL, perché una voce non convertita non
  ha né l'uno né l'altro — con un'uscita in PIÙ: `dismissed_at` ("non ora"),
  perché qui una domanda può chiudersi SENZA risposta, cosa che
  `agent_questions` non prevede. Solo la modalità **CODE** della chat del
  backlog pone domande a bottoni (ha già l'infrastruttura MCP `ask_user`);
  la modalità DOCS resta testo libero — richiederebbe di cambiare il
  trasporto SSE, rinviato. Le domande si chiudono automaticamente (nessuna
  resta aperta a orfana) alla conversione in ticket e all'archiviazione
  della voce.
  **Il passo successivo è DETERMINISTICO, mai generato**: la riga "cosa fare
  adesso" sotto la voce di backlog convertita (`work-next-step.tsx`,
  `deriveNextStep`) è una funzione pura sullo stato di item/job — un
  `Record` esaustivo, non un prompt. Una frase sbagliata su cosa fare dopo è
  peggio di nessuna frase.
  **Navigazione filtrata per ruolo**: Monitor e Repository sono fuori dal
  MENU per un `member` (`app-layout.tsx`, `NAV_ITEMS[].memberVisible`) —
  contenuto d'infrastruttura che un operatore non tecnico non usa mai.
  **Nascosto dal menu ≠ inaccessibile**: nessuna guardia `beforeLoad` sulle
  due rotte indice — un member che ci arriva per URL diretto (un link
  mandato da un collega, quello che le notifiche di monitoraggio emettono
  verso `/monitor/servers/:id`) le vede ancora, in sola lettura, come prima
  di questa fase. Il problema che questa fase risolve è rumore visivo (non
  far inciampare in una voce che è un vicolo cieco), non un problema di
  superficie — solo le AZIONI di scrittura restano guardate
  (`/repositories/new`, preesistente). **Impostazioni resta visibile a un
  member**, apposta: la sua sotto-nav (`routes/settings/layout.tsx`) filtra
  già per ruolo (un member vede solo Account/Access tokens/Google, tre
  pagine PERSONALI — preferenze di notifica, PAT, casella Google), e non
  esiste un altro punto d'accesso nella UI (l'Avatar in sidebar è
  decorativo). Toglierla avrebbe reso irraggiungibile roba che serve a un
  member quanto a un admin: il criterio non era "meno voci ai member", era
  "niente porte chiuse".
  **Rollback — sicuro**: nessun `notification_kind` nuovo e nessun valore
  aggiunto a un enum esistente (a differenza di `project.pulse`,
  `project.brief`, `google.proposal` nelle fasi 2/5/6), quindi scendere di
  immagine sul server non richiede di ripulire righe prima. Una domanda di
  backlog rimasta aperta (`backlog_questions`) su un binario vecchio
  semplicemente non verrebbe più mostrata né risposta — inerte, non un 500
  — finché non si torna avanti; un piano pre-approvato resta tale in
  colonna, ma un binario vecchio non lo consulta né lo mostra.
- **Fase 7b (Posta e Calendario dentro la piattaforma)**: rebuild
  **server+worker+caddy insieme** (migrazione 0073 all'avvio del server —
  additiva, **nessun `ALTER TYPE`**, un solo batch: colonna
  `calendar_events.recurring_event_id` nullable e tabella NUOVA
  `calendar_series`, chiave `(account_id, recurring_event_id)`, `enabled`
  default `false`; il worker nuovo è l'unico che riconosce le serie
  (`recurringEventId`/`originalStartTime` ora nella normalizzazione di
  `@stubwise/google`), applica anche in SCRITTURA la finestra dei 60 giorni
  (non solo in lettura — è il fix dell'incidente), fa rispettare la
  configurazione della serie a `isReadyForProposal` e — per una serie
  `auto: true` — esegue l'azione subito dopo la publish
  (`apps/worker/src/google/calendar-auto.ts`); il server nuovo l'unico che
  espone `/api/me/calendar` (appuntamenti visti, serie, PUT/DELETE di
  configurazione) e le due rotte nuove di `/api/me/mail`
  (`GET /:source/:id` per il dettaglio dall'estratto, `GET
  /:source/:id/original` per la rilettura da Gmail); il bundle nuovo l'unico
  che disegna `/calendar` e `/mail/:source/:id`. **Nessuna env nuova**.
  **Nessun kind di notifica nuovo e nessun valore nuovo in
  `ProposalSource.source`** (le proposte di serie riusano `google.proposal`
  con `source: "calendar"`, l'azione la dice `calendar_series.action` letta
  dalla riga): a differenza delle fasi 2/5/6, scendere di immagine sul
  server non richiede di ripulire righe prima, nessuna trappola del 500 su
  `/api/inbox`. **Rollback**: la strada innocua per fermare le serie è
  spegnerle dalla UI — sono comunque spente di default al deploy, quindi
  nessuna serie esistente si accende da sola scendendo o salendo
  d'immagine. `GET /api/me/mail/:source/:id/original` che fallisce
  (token scaduto, messaggio cancellato, Google irraggiungibile) non tocca
  mai l'estratto già in database: resta leggibile in ogni caso. ⚠️ Questo
  non significa che nessun enum sia cambiato: `acknowledge_reminder` è un
  valore NUOVO su due enum chiusi minori, gemelli fra loro —
  `inboxGoogleActionTypeSchema` (`packages/shared/src/schemas/
  notification.ts:213`) e `storedActionSchema`
  (`apps/server/src/services/google-proposal.ts:178`) — stessa famiglia di
  trappola di `choose_project`/`triage_dismissed` nelle fasi 6b/6c, ma **non**
  la classe del 500 su `/api/inbox`: entrambi i punti di lettura degradano
  con `safeParse`. Una proposta di serie con `action: "reminder"` pubblicata
  DOPO il deploy, letta da un binario PRE-7b: `readGoogle`
  (`apps/server/src/services/inbox.ts`) torna `undefined` sul blocco di
  dettaglio (la card resta visibile, solo senza contorno) e
  `answerGoogleProposal` risponde `proposal_stale` alla conferma — nessun
  crash, ma quelle card vanno chiuse a mano o si accetta di perderle finché
  non si torna avanti.
- **Fase 8 (ambienti e coda di rilascio)**: rebuild **server+worker+caddy
  insieme** (migrazione 0074 all'avvio del server — additiva, **nessun
  `ALTER TYPE`**, un solo batch, ma **CON BACKFILL**, non cosmetica: tabella
  NUOVA `project_environments` (`kind` CHECK `test|staging|production`, un
  CHECK e non un pgEnum per restare in un solo batch — stesso pattern di
  `calendar_series.action` in fase 7b) più un ambiente `test` inserito per
  OGNI progetto esistente; colonna `project_env_files.environment_id`
  (FK cascade, NOT NULL dopo un secondo backfill che collega ogni riga
  esistente all'ambiente `test` del progetto del proprio repository — sono
  le 20 repository con `.env` già popolati che la pipeline di fix legge a
  ogni run: senza il backfill resterebbero orfane e i fix inizierebbero a
  fallire per variabili mancanti), unique index cambiato in
  `(repository_id, environment_id, path)`; due colonne nullable su
  `ticket_repositories` — `test_status` (CHECK `passed|failed|skipped`) e
  `risk`/`risk_reason` (CHECK `low|medium|high`). Il worker nuovo è l'unico
  che sa scrivere `test_status`/`risk` all'apertura di una PR e l'unico il
  cui `loadProjectEnvFiles` accetta un ambiente (tipato sul solo letterale
  `"test"`, e riverificato a runtime); il server nuovo l'unico che espone
  `/api/projects/:id/environments` (CRUD, letture per ogni utente
  autenticato — non sono un segreto, a differenza dei valori dei file
  d'ambiente — scritture `requireAdmin`), `GET /api/release-queue` e
  `POST /api/tickets/:id/repositories/:repositoryId/release`; il bundle
  nuovo l'unico che disegna la sezione ambienti del progetto e `/release`.
  **Nessuna env nuova**. **Nessun kind di notifica nuovo**: `/release` non è
  raggiunta da inbox — vedi il Task 10 più sotto — quindi non esiste
  l'equivalente del 500 su `/api/inbox` delle fasi 2/5/6/6c.
  **Questa fase costruisce la capacità di mergiare, che prima non esisteva**:
  vedi "I due divieti dell'operatore" più sotto, punto 2 — non è più vero
  per ASSENZA di funzionalità, ora è un cancello vero (`requireAdmin` sulla
  rotta di rilascio E ricontrollato dentro `releasePullRequest`, difesa in
  profondità come `preApprovePlan`). **Stubwise non fa deploy, in nessun
  caso**: l'unica azione è il merge della PR; ambienti e "già su staging"
  restano pura anagrafica, mai eseguita (vedi l'invariante nuova più sotto).
  Dopo un merge, `releasePullRequest` **non tocca `ticket_repositories`**:
  il webhook del provider (fase 3, preesistente) chiude già il ticket e
  pubblica `job.pr_closed`, la stessa strada di un merge fatto a mano —
  scriverlo anche qui aprirebbe una corsa fra due writer indipendenti.
  **"Già su staging?" (`deployedOn`) è una euristica volutamente
  conservativa**: confronta la head della PR letta dal provider (la stessa
  lettura dei check) col commit che l'agente di monitoraggio riporta come in
  esecuzione sull'ambiente, con `sameCommit`
  (`apps/server/src/services/release.ts`). ⚠️ **Corretto il 1 ott 2026**
  (correzioni post-PR): prima era `headSha.startsWith(commitSha)` — un verso
  solo, maiuscole distinte, nessuna lunghezza minima, e un `commitSha` vuoto
  combaciava con TUTTO. Ora il confronto è per prefisso **in entrambi i
  versi** (Bitbucket salva head abbreviate, GitHub complete, l'agente quello
  che il deploy gli dice), **senza distinguere maiuscole**, con **almeno 7
  caratteri** per parte (`MIN_SHA_PREFIX`), e un valore assente o troppo
  corto **non combacia**: chi chiama non afferma niente. È la stessa regola
  di `reviewStale` (verdetto su codice superato): UNA per la coda di
  rilascio. Un mancato match significa
  "non risulta", mai "sicuramente non rilasciato" — l'assenza è un array
  vuoto, mai un booleano che afferma un negativo che Stubwise non può
  verificare. **Post-deploy**: nessun passo obbligatorio — al deploy ogni
  progetto esistente riceve solo il suo ambiente `test` (dal backfill), e la
  coda parte vuota finché non ci sono PR aperte; un admin aggiunge
  `staging`/`production` dalla sezione ambienti del progetto quando vuole
  che Stubwise sappia dove sono (mai che li esegua). **Rollback — sicuro sul
  server, ATTENZIONE sul worker**: (1) scendere di immagine sul server è
  innocuo per `/api/inbox` (nessun kind nuovo) ma **rompe `/release` e la
  sezione ambienti** (404 sulle rotte nuove) — va sceso insieme al caddy,
  come sempre; le righe di `project_environments`/`ticket_repositories.risk`/
  `.test_status` sopravvivono, innocue, e il migratore ignora la 0074 già
  applicata. (2) scendere di immagine sul **worker** è più delicato di una
  fase additiva qualunque: un worker vecchio non conosce l'ambiente come
  parametro di `loadProjectEnvFiles` e la sua build precedente non ha
  l'invariante "solo `test`" — ma dato che quell'invariante è imposta dal
  TIPO più un controllo a runtime nello stesso file, e la funzione non è
  mai stata chiamata con altro che `"test"` prima di questa fase, un worker
  precedente continua semplicemente a comportarsi come prima (nessuna
  regressione, solo assenza della funzionalità nuova).
- **Fase 9 (Posta e Calendario che si guardano volentieri)**: rebuild
  **server+worker+caddy insieme** (migrazione 0075 all'avvio del server —
  additiva, **nessun `ALTER TYPE`**, un solo batch, ma **CON BACKFILL e con
  un vero cambio di tipo** su una colonna esistente, non solo un'aggiunta:
  `calendar_events.attendees` passa da `text[]` (sole email) a `jsonb`
  (`{email, responseStatus}[]`) sulle 1553 righe di produzione — stesso
  modello nullable→backfill→NOT NULL della 0074, ma con drop della colonna
  vecchia e rename della nuova alla fine, perché qui la FORMA cambia, non
  solo il vincolo; `responseStatus` backfillato a `NULL` per ogni riga
  storica (mai stato conservato, non ricostruibile); più una colonna nuova
  nullable `html_link`, additiva). Il worker nuovo è l'unico che riconosce
  `responseStatus`/`htmlLink` nella normalizzazione di `@stubwise/google` e
  li scrive nell'upsert di `calendar_events`
  (`apps/worker/src/google/poller.ts`), guarda **anche 30 giorni indietro**
  oltre ai 60 avanti (`CALENDAR_LOOKBACK_DAYS`, `apps/worker/src/google/
  calendar.ts`) sia in lettura sia nel calcolo della finestra di poll; il
  server nuovo l'unico che espone `GET /api/me/calendar/range` (un
  intervallo `[from,to)` con tetto `MAX_RANGE_DAYS=100`,
  `apps/server/src/routes/me-calendar.ts`) e che sanifica lato server il
  corpo HTML di un'estratto email (`sanitizeEmailHtml`, `@stubwise/google`,
  su `GET /api/me/mail/:source/:id/original` — **calcolato per quella sola
  risposta e mai scritto su una riga**, verificato leggendo la rotta: nessun
  `UPDATE`/`INSERT` lo tocca); il bundle nuovo l'unico che disegna la posta
  a tre colonne e la griglia giorno/settimana/mese di `/calendar`, col
  pannello di dettaglio (partecipanti con stato di risposta, link
  all'evento, e — se l'appuntamento appartiene a una serie — la
  configurazione della serie, spostata lì dall'elenco separato della 7b).
  **Nessuna env nuova**. **Nessun kind di notifica nuovo e nessun valore
  nuovo in un enum esistente**: le proposte di serie continuano a riusare
  `google.proposal`/`source: "calendar"` come dalla 7b, quindi — a
  differenza delle fasi 2/5/6/6c — non c'è l'equivalente del 500 su
  `/api/inbox`. **Il task che avrebbe spostato `inScope` dall'ingestione
  alla proposta è stato RITIRATO in corso di progettazione** (era il task
  più rischioso: avrebbe potuto trasformare ogni appuntamento personale in
  una proposta, la stessa famiglia dell'incidente del 9 settembre 2026) —
  l'ingestione del calendario resta quella della 7b, non toccata da questa
  fase.
  **Rollback — un rischio NUOVO rispetto a ogni fase additiva precedente,
  proprio per il cambio di tipo su `attendees`, e per la PRIMA VOLTA nel
  programma una migrazione che DROPPA una colonna**: scendere di immagine
  sul **worker** dopo la 0075 non è sicuro come nelle fasi puramente
  additive — un worker precedente dichiara ancora `attendees` come
  `text().array()` (via drizzle), e quella colonna ora è `jsonb`. **In
  SCRITTURA il fallimento è RUMOROSO, ed è la notizia buona**: l'upsert su
  `calendar_events` (`apps/worker/src/google/poller.ts`) fallisce con un
  errore Postgres esplicito (`column "attendees" is of type jsonb but
  expression is of type text[]`) — Postgres non offre un cast implicito fra
  array e jsonb — quindi la sincronizzazione del calendario si ferma con un
  errore in log, non scrive mai dati nel formato sbagliato. **In LETTURA**
  la descrizione precedente resta esatta: un binario vecchio che LEGGA la
  colonna (`apps/worker/src/google/calendar.ts`,
  `apps/server/src/routes/me-calendar.ts`) riceve oggetti `{email,
  responseStatus}` dove il suo codice si aspetta stringhe — un uso scorretto
  del dato (routing calcolato su un valore che non è più l'indirizzo email),
  non un crash. Non è la stessa classe di rischio delle fasi 2/5/6/6c
  (nessun 500 su `/api/inbox`), ma resta un motivo per **non** scendere di
  immagine sul worker dopo questa fase: la sincronizzazione del calendario
  si ferma (rumorosamente) finché non si torna avanti. **Deploy PARZIALE —
  per la prima volta nel programma, non è solo incompletezza, è
  correttezza**: "server+worker+caddy insieme" nelle fasi additive
  precedenti significava "funzionalità nuova incompleta se dispari"; QUI
  significa che un deploy del **solo server** lascia il worker VECCHIO in
  esecuzione contro uno schema che quel worker non sa più scrivere — lo
  rompe attivamente, rumorosamente, dal momento in cui la 0075 viene
  applicata, non da un futuro rollback. Scendere di immagine sul **server**
  resta sicuro per `/api/inbox` (nessun enum toccato) ma perde `/calendar`
  e `/mail` nuove (rotte 404) — va sceso insieme al caddy, come sempre. La
  colonna `html_link` e il campo `bodyHtml` (aggiunto a
  `mailOriginalSchema`, `.nullable().default(null)`) sono invece
  puramente additivi, nessun rischio.
- **«La posta si legge per conversazione» (14 set 2026)**: rebuild
  **server + worker + caddy insieme** (migrazioni 0076 e 0077 all'avvio del
  server — additive, **nessun `ALTER TYPE`**, un solo batch ciascuna e
  nessun backfill: `email_bodies` (la cache del corpo originale, `ON DELETE
  CASCADE` dal messaggio) e `email_messages.admitted boolean not null
  default true`, dove il default È il backfill corretto perché prima ogni
  riga passava dal cancello. Il worker nuovo è l'unico che tira dentro il
  thread e classifica per conversazione, il server nuovo l'unico che espone
  `/api/me/mail/threads*` e serve l'originale dalla cache, il bundle nuovo
  l'unico che disegna la posta per conversazione). **Nessuna env nuova.**
  **Nessun kind di notifica nuovo e nessun valore aggiunto a un enum
  esistente**: a differenza delle fasi 2/5/6/6c non c'è l'equivalente del
  500 su `/api/inbox`, e scendere di immagine sul server non richiede di
  ripulire righe prima. **Parte A deployabile da sola** (la sola cache): è
  stata mergiata e deployata il 14 set, prima della parte B.
  ⚠️ **Sul web `/mail` elenca SOLO conversazioni** (decisione del maintainer,
  14 set): la vista per messaggio non c'è più, e con lei i filtri per stato
  e per progetto e la lista fusa col calendario (gli appuntamenti hanno
  `/calendar`). **La rotta `GET /api/me/mail` per messaggi NON si tocca**:
  non ha più un chiamante nel bundle web, ma la legge l'app mobile già
  installata — è la solita asimmetria «l'app si aggiorna dagli store, non
  dai nostri deploy». Chi ripulisce codice morto lato web si fermi al
  confine di `packages/api-client`. Resta viva anche `/mail/:source/:id`,
  dove atterrano una card di notifica e un link condiviso.
  ⚠️ **«Riproponi» vive sul singolo MESSAGGIO dentro la conversazione
  aperta** (web e app), ed è l'UNICA via di recupero da una proposta
  `failed`, da una ignorata per sbaglio e da uno smistamento chiuso con
  «nessuno di questi»: non esiste da nessun'altra parte nella UI — in
  particolare **non** sulla card in inbox, dove non c'è mai stata. Chi la
  toglie da lì non sposta un bottone: lascia quelle proposte raggiungibili
  solo con una chiamata HTTP a mano. Sta sul messaggio e non sulla riga
  della conversazione perché dal fan-out della 6b un messaggio può avere più
  proposte, una per progetto, e l'azione deve sapere quale.
  **Quali siano possibili lo decide il SERVER**, in
  `mailThreadMessageSchema.reproposals` (`GET /api/me/mail/threads/:id`),
  con le STESSE condizioni del cancello di `POST
  /:source/:id/repropose` — un client che le rideducesse da `status`
  produrrebbe bottoni da 409 al primo scostamento fra le due copie.
  **Rollback**: scendere di immagine sul server perde le rotte per thread
  (404) — va sceso col caddy, come sempre — e l'originale torna a chiedersi
  a Gmail ogni volta, ignorando `email_bodies`, che resta innocua. Scendere
  di immagine sul **worker** riporta la classificazione per messaggio: le
  righe `admitted = false` già scritte non verrebbero più classificate
  (l'`admitted` non lo conosce, ma quelle righe hanno `status = 'new'` e
  nessun figlio, quindi un worker vecchio le CLASSIFICHEREBBE come messaggi
  normali, producendo le proposte in più che questa fase esiste per
  togliere). Non è distruttivo, ma è il motivo per non scendere di immagine
  sul solo worker dopo questa fase.
- **«Righe di ricerca per tipologia» (16 set 2026)**: rebuild **server +
  worker + caddy insieme** (migrazione 0079 all'avvio del server — additiva,
  **nessun `ALTER TYPE`**, un solo batch, nessun backfill nella migrazione:
  una sola colonna `email_messages.cc_addresses text[]`, **nullable**. Il
  worker nuovo è l'unico che scrive il `cc` sulle righe nuove, il server nuovo
  l'unico che espone `to`/`cc` nel gruppo `mail` di `/api/search`, il bundle
  nuovo… non serve, in realtà: **la palette web non cambia** — riceve i due
  campi e li ignora, che è ciò che deve fare un client che non li usa. Il
  caddy si ribuilda comunque per non lasciare il bundle indietro rispetto al
  server). **Nessuna env nuova. Nessun kind di notifica nuovo e nessun valore
  aggiunto a un enum esistente**, quindi niente della famiglia del 500 su
  `/api/inbox` delle fasi 2/5/6.
  **Nessuna chiamata nuova a Gmail**: l'header `Cc` era GIÀ in
  `DEFAULT_METADATA_HEADERS` e arrivava nella stessa risposta
  `format=metadata` — l'ammissione della 6c lo guardava già. Il worker
  smetteva solo di scriverlo, per mancanza di una colonna.
  **⚠️ Passo manuale post-deploy — il recupero delle righe storiche.** Il
  `cc` dei messaggi già ingeriti (163 in prod al 16 set, dal 4 agosto) non è
  ricostruibile dal database: sta solo su Gmail. Sul VPS, **dentro il
  container server**, prima in prova e poi davvero:
  `docker compose exec server node dist/scripts/backfill-email-cc.js
  --dry-run`, poi lo stesso senza `--dry-run`. Come il backfill della fase 5
  si lancia col **`node` compilato** e non con `pnpm` (l'immagine è un `pnpm
  deploy --prod`: niente `tsx`, niente pnpm, e il Postgres del compose non
  pubblica porte sull'host). ⚠️ Serve anche `ENCRYPTION_KEY` nell'ambiente
  del container — c'è già, ma a differenza degli altri script questo decifra
  i refresh token delle caselle.
  **Rollback — simmetrico e innocuo**: scendere di immagine sul server perde
  `to`/`cc` dalla risposta (i client li ricevono assenti e mostrano le righe
  come prima); scendere sul worker smette di scrivere il `cc` sulle righe
  nuove, che restano `null` — cioè esattamente il valore che significa «non
  lo sappiamo», e che un lancio futuro del recupero riempirà. La colonna
  sopravvive a tutto.
- **«Una keyword non scavalca il cancello» (17 set 2026)**: rebuild del **solo
  worker** — `admit()` gira lì, il server non la chiama (unico chiamante:
  `apps/worker/src/google/poller.ts`). **Nessuna migrazione, nessuno schema
  toccato, nessuna env nuova, nessun interruttore nuovo in UI**: è un cambio
  di ORDINE dentro una funzione pura, più i test che lo fissano.
  **Rollback = l'immagine precedente**, e non c'è nient'altro da fare: nessuna
  riga da ripulire, nessun flag da spegnere. Un worker precedente torna ad
  ammettere troppo, senza rompere niente.
  **Le proposte già aperte non sono toccate dal codice**: la modifica vale da
  qui in avanti. L'arretrato del 17 set (20 notifiche da `github.com`,
  `*.atlassian.net`, `vercel.com`) è stato chiuso a mano sui dati di
  produzione con `outcome.type = 'bulk_closed_automated'` — leggibile fra le
  gestite, nessuna riga cancellata, e sul padre solo `updated_at` (invariante
  della 6b). Le 3 commerciali NON sono state chiuse: le ha scritte una
  persona, e quella è una decisione sul contenuto che prende chi legge.
  **Come si verifica che sia servito** — non «i test passano», ma il conteggio
  rifatto dopo **qualche giorno di posta NUOVA** (l'arretrato è già stato
  spazzato a mano, quindi oggi quei domini sono a zero per un altro motivo):

      select split_part(m.from_address,'@',2) dominio, count(*)
      from email_messages m
      join email_proposals p on p.email_message_id = m.id
      where p.status not in ('actioned','ignored','failed')
      group by 1 order by 2 desc;

  Atteso: `github.com`, `*.atlassian.net` e `vercel.com` a **zero**; i domini
  dei clienti **invariati**. Il primo numero dice che il cancello morde, il
  secondo che non morde troppo. Controllo incrociato utile: `netdata.cloud` e
  `twilio.com` erano rimasti aperti perché fuori dall'elenco chiuso a mano —
  se il cancello funziona, smettono di produrne di nuovi da soli.
- **«Spostare una proposta sul progetto giusto» (17 set 2026)**: rebuild
  **server + worker + caddy insieme** — il server esegue l'azione, il worker
  riclassifica prima di pubblicare la proposta nuova, il bundle disegna la
  scelta del progetto. **Nessuna migrazione, nessuna colonna, nessuna env
  nuova, nessun toggle**: l'unica cosa nuova è un'AZIONE, più un marcatore
  dentro un jsonb che esisteva già (`email_proposals.classification`).
  **Cosa fa**: una mail che il routing ha attribuito al progetto sbagliato si
  sposta dalla card in inbox. La proposta corrente si chiude `ignored` con
  `outcome.type = 'reassigned_to'` (mai un `ignored` nudo: fra le gestite deve
  restare leggibile DOVE è andata) e sul progetto scelto nasce una riga
  `email_proposals` nuova, `classified` e senza notifica, con
  `{ reassignedFrom, needsReclassification: true }` nella classificazione. Al
  giro dopo il poller vede il marcatore, rifà i suggerimenti col contesto del
  **solo progetto nuovo** e poi pubblica. **Le sorelle e il padre non si
  toccano** (invariante della 6b): sul padre solo `updated_at`, mai `status`,
  `project_id`, `scope_project_ids` o `proposal_notification_id` — quei due
  ultimi sono ciò che il ROUTING aveva dedotto, e restano anche dopo che una
  persona ha corretto UNA proposta.
  ⚠️ **Il conflitto è RIFIUTATO, non risolto.** Se sul progetto scelto una
  proposta aperta c'è già, la risposta è `already_proposed` (409) e **niente
  viene scritto**: l'insert ha un `onConflictDoUpdate` su `(email_message_id,
  project_id)` che altrimenti sovrascriverebbe in silenzio una card legittima.
  Il controllo sta in DUE punti e non è ridondanza: quello in transazione è
  l'autorità, il **pre-check prima del claim** esiste perché senza,
  `propagateHandled` avrebbe già chiuso la card e `markSourceFailed` l'avrebbe
  marcata `failed` per un gesto che non cambia niente. L'errore va **mostrato**
  a chi ha confermato, non ingoiato: è un'informazione utile.
  ⚠️ **Il progetto scelto viaggia dal CLIENT, e l'invariante «solo l'indice
  viaggia» non è aggirata — è letta per il suo scopo.** Vedi il docblock di
  `inboxGoogleActionSchema` (`packages/shared/src/schemas/notification.ts`),
  riscritto nello stesso commit: quell'invariante protegge dal client che
  rimanda MODIFICATO un campo della proposta letta, e qui è il contrario —
  l'utente sceglie deliberatamente qualcosa che nella proposta non c'è.
  L'azione persistita **non porta il `projectId`** (al momento della publish il
  progetto non è conoscibile): è un marcatore di CAPACITÀ come
  `acknowledge_reminder`, e il progetto arriva in
  `AnswerGoogleProposalInput.projectId` alle tre condizioni che il server fa
  rispettare — `optionIndex` obbligatorio, `projectId` **rifiutato e non
  ignorato** su ogni altra azione, progetto validato.
  ⚠️ **Su Slack l'opzione si LEGGE ma non si preme**, ed è deliberato: un
  bottone non sa chiedere quale progetto, quindi darebbe SEMPRE
  `invalid_answer` — il "bottone che dà sempre errore" da cui il docblock di
  `KINDS_WITH_OPTIONS` mette in guardia. `buildQuestionBlocks`
  (`packages/notifications/src/slack-blocks.ts`) omette quel bottone **senza
  ricompattare gli indici** (`inbox:answer:<i>` porta ancora l'indice VERO) e
  tiene la riga nella sezione, numerata, con scritto dove si fa. Toglierla del
  tutto nasconderebbe l'unica via per correggere un'attribuzione sbagliata.
  **Rollback — innocuo, e nulla da ripulire**: nessun kind di notifica nuovo e
  nessun valore aggiunto a un enum che entri in una risposta di rotta
  esistente, quindi niente della famiglia del 500 su `/api/inbox` delle fasi
  2/5/6. `reassign_project` è un valore nuovo sui due enum chiusi MINORI e
  gemelli (`inboxGoogleActionTypeSchema` e `storedActionSchema`), stessa
  famiglia di `acknowledge_reminder` in 7b: entrambi i punti di lettura
  degradano con `safeParse`, quindi su un binario vecchio una card già
  pubblicata resta visibile e `answerGoogleProposal` risponde `proposal_stale`
  alla conferma — nessun crash, ma quelle card vanno chiuse a mano finché non
  si torna avanti. Scendere di immagine sul **worker** lascia le righe col
  marcatore `needsReclassification` senza nessuno che lo guardi: verrebbero
  pubblicate con la classificazione del progetto VECCHIO — è il motivo per non
  scendere di immagine sul solo worker dopo questo deploy.
- **«Far vedere cosa ha generato una proposta» (18 set 2026)**: rebuild
  **server + caddy** — il server DERIVA il campo nuovo, il bundle disegna il
  blocco. **Il worker non c'entra**: non pubblica niente di diverso, ed è il
  punto di tutta la funzione (vedi l'invariante «derivati a lettura» più
  sotto). **Nessuna migrazione, nessuna colonna, nessuna rotta nuova, nessuna
  env**: l'estratto era già in `email_messages.text_excerpt` e la rotta
  (`GET /api/me/mail/:source/:id`) esisteva dalla 7b.
  **Cosa fa**: il dettaglio di una proposta di POSTA mostra l'estratto che la
  classificazione ha letto — non l'email come si vede in Gmail. La distinzione
  è il valore della funzione, non un dettaglio: l'estratto è troncato a
  `CLASSIFY_TEXT_MAX_CHARS` e di un thread si guarda **l'ultimo messaggio
  ammesso**, quindi quando i suggerimenti sembrano fuori bersaglio è spesso la
  fonte a spiegarlo — il modello ha letto meno di quanto c'è. È la stessa
  distinzione fra `text_excerpt` ed `email_bodies` già scritta più sotto:
  questa schermata vuole il PRIMO.
  **Il calendario resta fuori, e si dice perché**: una proposta di calendario
  non ha una classificazione AI (nasce da regole su titolo e partecipanti),
  quindi «cosa ha letto il modello» lì non vuol dire niente. Il campo è `null`
  anche per lo SMISTAMENTO, che vive sul padre senza riga `email_proposals`.
  ⚠️ **Le due superfici si comportano DIVERSAMENTE, e non è un'incoerenza da
  uniformare.** Sull'app il blocco si carica subito, perché lì il dettaglio è
  una SCHERMATA — una proposta alla volta. Sul web la card d'inbox è già
  espansa DENTRO l'elenco, quindi un caricamento automatico farebbe una
  richiesta per ogni proposta di posta visibile: lì l'estratto si chiede al
  click. È lo stesso conto che il design fa per non mettere l'estratto nella
  risposta della lista, applicato al client.
  **Degrado, uguale su entrambe**: id assente, rotta che fallisce o estratto
  vuoto ⇒ il blocco non compare (o dice che non c'è) e **le scelte restano
  premibili**. Non sapere cosa ha letto il modello è un peccato; non poter
  decidere è un guasto.
  **Rollback — innocuo**: nessun kind di notifica nuovo e nessun valore
  aggiunto a un enum, quindi niente della famiglia del 500 su `/api/inbox`
  delle fasi 2/5/6. Scendere di immagine sul server fa sparire il campo dalla
  risposta: l'app (che parsa) legge `null` dal `.default`, il web legge
  `undefined` e lo difende con `?? null` — in entrambi i casi il blocco non
  compare e la card resta intera. Va sceso col caddy come sempre.
- **«Far vedere ciò che è fermo» (21 set 2026)**: rebuild **server + caddy** —
  il server DERIVA i due campi nuovi del polso, il bundle li disegna. **Il
  worker non c'entra**: nessun poller nuovo e **nessuna notifica nuova** (il
  pulse proattivo della fase 2 avvisa già quando un PROGETTO è fermo; questo è
  a livello di TICKET e vive in una vista, non in inbox — che stiamo cercando
  di alleggerire, non di riempire). **Nessuna migrazione, nessuna colonna,
  nessuna rotta nuova, nessuna env, nessun toggle**: «fermo» si calcola a
  lettura da dati che ci sono già (`tickets`, `ai_jobs`,
  `ticket_repositories`, `agent_questions`), a ogni `GET /api/projects/pulse`.
  **Cosa fa**: il polso di un progetto guadagna DUE campi additivi, entrambi
  `.default([])` — `stalled` (i ticket che non si muovono, dal più vecchio, con
  la data dell'ultimo movimento e il MOTIVO) e `waitingForMerge` (le PR aperte,
  che NON sono ferme: aspettano una decisione umana precisa, il merge).
  Prima di questa aggiunta i tre secchi del polso erano TUTTI basati su un job
  in volo: dieci ticket non chiusi in produzione, zero con un job vivo, quindi
  zero nel polso — e il più vecchio fermo da 21 giorni.
  ⚠️ **Il criterio del «fermo» sta in UN posto solo**,
  `packages/notifications/src/project-pulse-summary.ts` (NON
  `project-signals.ts`, che sono i segnali del pulse proattivo): non chiuso,
  nessun job vivo, nessuna PR aperta, nessuna domanda dell'agente in sospeso.
  Chi ne ha bisogno altrove chiami quella funzione invece di ricopiarlo in SQL:
  il repo ha già due regole scritte in due lingue (`isReadyForProposal` e la
  query del propose phase) e reggono solo perché documentate con insistenza.
  La condizione sulla PR aperta è la STESSA della coda di rilascio
  (`prState = 'open'` E `prUrl` valorizzato), così `stalled` e
  `waitingForMerge` non possono né sovrapporsi né lasciare un ticket fuori da
  entrambi.
  ⚠️ **Il MOTIVO si deriva dai JOB, non dallo STATO** — lo stato è una
  DICHIARAZIONE di qualcuno, i job sono un FATTO, e una vista che legge solo lo
  stato manda un operatore a cercare lavoro che non esiste. Il caso che l'ha
  insegnato è il ticket #25 in produzione: `in_progress` con ZERO job,
  `created_at` e `updated_at` a tre secondi di distanza, e il suo contenuto
  (fase 7) già in produzione dal 9 settembre. Per questo esiste
  `declared_no_work` («nessun lavoro registrato», dove l'azione giusta è spesso
  «chiudilo») distinto da `interrupted` («cominciato e mai arrivato ad aprire
  una PR»), che in produzione al 21 set non ha NESSUNA occorrenza: non è il
  caso normale e non va trattato come tale.
  ⚠️ **I GIORNI li conta il CLIENT, dalla data**: il server manda
  `stalledSince` (l'ultimo MOVIMENTO, non la creazione) e mai un numero — un
  conteggio calcolato a monte invecchia dentro una risposta in cache e dice «da
  3 giorni» su una pagina aperta da una settimana. Gli helper sono
  `apps/{mobile,web}/src/lib/stalled.ts`, gemelli deliberati come i due
  `pulse-line.ts` accanto.
  ⚠️ **`canMerge` lo calcola il SERVER, col ruolo — mai il client**: vedi «I due
  divieti dell'operatore» più sotto, punto 2, che da questa data vale anche in
  lettura.
  **L'app mobile NON fa parte di questo rebuild**: si aggiorna dagli store, non
  dai nostri deploy — è la premessa dell'invariante «solo cambi additivi», ed è
  il motivo per cui entrambi i campi nascono `.default([])`.
  **Costo, dichiarato**: `summarizeProject` passa da 4 a 7 query per progetto.
  Non introduce il «limite noto v1» già scritto nel commento di quella funzione
  (un admin apre questa vista su OGNI progetto dell'istanza, senza cap né
  paginazione), ma ne alza il coefficiente: se un'istanza crescesse a centinaia
  di progetti, è lì che si guarda.
  **Rollback — innocuo, e niente da ripulire**: nessun kind di notifica nuovo e
  nessun valore aggiunto a un enum che entri in una risposta di rotta esistente,
  quindi niente della famiglia del 500 su `/api/inbox` delle fasi 2/5/6.
  Scendere di immagine sul server fa sparire i due campi dalla risposta: l'app
  (che parsa davvero, via `readerSchema`) legge `[]` dal `.default`, il web —
  che NON parsa, `lib/api.ts` fa un cast — li difende con `?? []` nel punto di
  lettura. In entrambi i casi il blocco non compare e il resto del polso resta
  intero. Va sceso col caddy come sempre.
- **«Hub di progetto, tappa 3: monitor e impostazioni» (23 set 2026)**:
  rebuild **server + caddy**. **Il worker non c'entra.** Nessuna migrazione,
  nessuna rotta nuova, nessuna env, nessun kind di notifica né valore di enum.
  Due cose distinte, in due commit, da non confondere: (1) **SPOSTAMENTO** di
  `serverViewSchema`/`serverDetailSchema` da `apps/server/src/routes/servers.ts`
  a `packages/shared/src/schemas/server.ts` — nessuna forma cambiata, i test
  esistenti di `servers.test.ts` sono passati senza essere toccati, e il web
  ha smesso di tenerne una terza copia a mano in `lib/api.ts`; (2) **CAMBIO DI
  RISPOSTA additivo**: `GET /api/servers/:id` aggiunge `memUsedBytes`/
  `memTotalBytes` dell'ultimo campione (stessa query di `services`/`disks`),
  `.nullable().default(null)` nello schema. Serviva perché la memoria il web
  la prende da `/metrics`, un'unione che `readerSchema` non attraversa.
  ⚠️ `null` lì ha DUE significati — nessun campione mai ricevuto, oppure
  server più vecchio che il campo non lo manda — e l'app li distingue
  (`memoryReading`, `apps/mobile/src/lib/server-health.ts`): in nessuno dei
  due casi è «0». Il web oggi non legge quei due campi; se lo facesse, `??
  null` nel punto di lettura (fa un cast, non un parse).
  **L'app mobile NON fa parte di questo rebuild** (si aggiorna dagli store).
  **Rollback — innocuo**: scendere di immagine sul server fa sparire i due
  campi, e l'app li legge `null` dal `.default` («non disponibile»). Va sceso
  col caddy come sempre.
- **«Le mail tenute fuori» (25 set 2026)**: rebuild **server + worker**. Il
  caddy no: il web non cambia (la rotta c'è, la legge solo l'app). Migrazione
  **0080** all'avvio del server — additiva, **nessun `ALTER TYPE`**, un solo
  batch, nessun backfill: una tabella NUOVA `email_rejections`, una riga per
  mail scartata dal cancello di ammissione (`admit()`), con il solo MOTIVO e
  il DOMINIO del mittente — mai oggetto né indirizzo completo. Il motivo è un
  CHECK, non un pgEnum. **Nessuna env, nessun kind di notifica, nessun valore
  aggiunto a un enum esistente, nessuna risposta esistente toccata**: per
  l'app è una rotta NUOVA, `GET /api/me/mail/rejections?days=7`.
  ⚠️ **Il worker scrive gli scarti FAIL-OPEN** (`recordRejection`/
  `forgetRejections`, `apps/worker/src/google/poller.ts`): un errore si logga
  e non sale, perché un'eccezione dal ciclo di sync verrebbe letta come guasto
  della CASELLA (backoff, poi `sync_failed`). È anche ciò che rende innocuo
  l'ordine di deploy: un worker nuovo davanti a uno schema senza la 0080
  prosegue. L'unique `(account_id, gmail_message_id)` è l'idempotenza — una
  mail scartata viene riletta a ogni resync, e non deve contare due volte —, e
  una mail che poi ENTRA (ammessa, o come contesto del thread) smette di
  essere uno scarto. Potatura a 30 giorni nel tick (`REJECTIONS_RETENTION_DAYS`,
  costante), indipendente da `GMAIL_RETENTION_DAYS`.
  ⚠️ **`mailbox_owner` senza eccezioni per gli admin**: la rotta filtra su
  `google_accounts.user_id = utente corrente` e non ha un ramo per ruolo — i
  domini da cui scrive la gente a un collega non sono affare di un admin.
  Test negativo in entrambi i versi, col verso positivo accanto
  (`apps/server/src/routes/me-mail.test.ts`).
  **L'app mobile NON fa parte di questo rebuild** (si aggiorna dagli store).
  **Rollback — innocuo in ogni direzione**: server vecchio → 404 → l'app non
  mostra la riga; worker vecchio → nessuno scrive né pota più, le righe già
  scritte restano ferme finché non torna il nuovo. La tabella sopravvive.
- **«Una mail, più azioni e più progetti» (26 set 2026)**: rebuild **server +
  worker + caddy**; l'app si aggiorna dagli store. **Nessuna migrazione,
  nessuna env, nessun kind di notifica, nessun valore aggiunto a un enum che
  entri in una risposta esistente.** Due cose: (1) le azioni del MODELLO di
  una proposta di posta (`multiSelectableIndices`,
  `packages/shared/src/multi-select.ts`, almeno due) si confermano insieme —
  caselle su web e app, «Crea tutte (N)» su Slack — con `optionIndices`, in
  UNA transazione (o tutte o nessuna) e l'esito `multiple`; gli indici li
  deriva il server a lettura (`multiSelectIndices`, mai scritto
  nell'evento) e Slack li ricalcola dal payload persistito; (2) il worker
  ammette in classificazione TUTTI i progetti, col perimetro del routing solo
  come ordinamento (primo nel prompt, vince sul tetto del fan-out). Su Slack
  `MAX_OPTIONS` è salito a 6: col 4 «Non fare nulla» spariva dalle card piene.
  **Rollback**: server vecchio → `multiSelectIndices` sparisce e i client
  tornano alla scelta singola (app dal `.default`, web dal `?? []`); solo una
  card già aperta al momento del rollback può mandare `optionIndices` e
  prendersi `invalid_answer` (accettato), e un «Crea tutte» premuto su un DM
  vecchio non fa niente. Worker vecchio → il perimetro torna un confine; le
  card già nate su altri progetti restano valide.
  **Come si verifica che serva** (dopo qualche giorno di posta NUOVA,
  guardando, non automatizzando): quante mail hanno card su più progetti
  (erano 2 su 48), e le card nate su un progetto FUORI dal perimetro —
  confermate o ignorate — dicono se il modello attribuisce bene.
- **«Una proposta decisa mostra la decisione» (27 set 2026)**: rebuild
  **server + caddy**; l'app si aggiorna dagli store, il worker non c'entra.
  **Nessuna migrazione, nessuna env, nessun kind né valore di enum nuovo.**
  Alla conferma, `markSourceOutcome`/`markSourceFailed` scrivono gli indici
  scelti in `outcome.chosenIndices` (posta, smistamento, calendario, anche se
  fallisce); `InboxGoogle.decision` (stato, etichette scelte, errore) si
  DERIVA a lettura in `readGoogle`, con una query per tabella e per pagina, e
  non è mai scritto nell'evento. Nell'app, una proposta appena decisa non è
  più fra le aperte: la schermata la cerca fra le gestite con una richiesta in
  più (solo la prima pagina, limite dichiarato nel docblock).
  **Rollback innocuo**: senza il campo, l'app lo legge `null` dal `.default` e
  il web con `?? null`, e tornano alla sola riga chi/quando; gli indici già
  scritti negli esiti restano, innocui (`closed-reason.ts` guarda solo `type`).
- **«Dettaglio progetto v3, a tre tab» (28 set 2026)**: rebuild del **solo
  server**; il web non cambia, il worker non c'entra, l'app si aggiorna dagli
  store. **Nessuna migrazione, nessuna env, nessuna rotta nuova, nessun kind né
  valore di enum.** Il polso aggiunge due campi additivi alla voce di merge,
  `repositoryId`/`repositoryName` in `pulseWaitingForMergeItemSchema`, entrambi
  **`.optional()`** (letti con un join su `repositories` in
  `project-pulse-summary.ts`), perché l'app ora **mergia**: il bottone Mergia
  del dettaglio progetto chiama `tickets.release` (`api-client`), cioè la
  STESSA rotta della coda di rilascio del web
  (`POST /api/tickets/:id/repositories/:repositoryId/release`) con lo stesso
  cancello — `requireAdmin` più il controllo dentro `releasePullRequest`. Il
  bottone compare solo con `canMerge` (letto dal server, mai dedotto dal ruolo)
  **e** `repositoryId`: il divieto dell'operatore non si sposta nell'app.
  **Rollback innocuo**: un server senza i due campi fa sparire il bottone
  Mergia e la riga resta premibile verso il ticket.
- **«I progetti in ordine alfabetico» (28 set 2026)**: rebuild **server +
  caddy**. Nessuna migrazione, env, rotta, kind né valore di enum. Cambia
  solo l'ORDINE di `GET /api/projects` (alfabetico, `compareProjectNames` di
  `@stubwise/shared`: Collator `it`, maiuscole e accenti ignorati, numeri
  letti come numeri) e di `GET /api/projects/pulse` («aspetta te» prima, poi
  alfabetico). Nessun campo cambia, quindi è sicuro per le app installate.
  ⚠️ L'ordine si fa in TypeScript e non con `ORDER BY name`: il Postgres del
  compose è `--locale=C`, e ordinerebbe per byte («Zeta» prima di «alfa»).
  Effetto collaterale noto: i selettori che preselezionano il primo progetto
  (web: nuovo ticket e nuova voce di backlog; app: nuova idea al primo uso)
  ora partono dal primo in ordine alfabetico invece che dal più vecchio.
  **Rollback innocuo**: torna l'ordine di prima.
- **«Correzioni post-PR: il ciclo review → correzione» (1 ott 2026)**:
  rebuild **server + worker + caddy insieme**; l'app si aggiorna dagli store.
  Migrazione **0081** (`packages/db/drizzle/0081_pr_corrections.sql`)
  all'avvio del server — additiva, **nessun `ALTER TYPE`**, un solo batch, con
  **DUE backfill**: tabella NUOVA `pr_corrections` (`trigger` e `status` sono
  CHECK, non pgEnum; `feedback_complete` dice se la fotografia dei commenti è
  stata letta davvero dal provider; due indici unici parziali per PR, uno
  sulle `pending` e uno sulle `queued`, più l'indice per
  `(repository_id, pr_number, created_at)`); colonne nullable
  `ai_jobs.correction_id` (UNIQUE — è l'unico legame job↔correzione,
  `pr_corrections` non ha `ai_job_id`), `repositories.review_git_account_id`
  (col CHECK `repositories_review_not_main_chk`: il revisore non può essere
  l'account principale), `git_accounts.provider_user_id`,
  `ticket_repositories.pr_number` (**backfill** dal `pr_url`; un URL che non
  combacia resta NULL) e, su `pr_reviews`, `started_at` (**backfill** `=
  created_at`: ogni review storica è PARTITA — senza, all'avvio il worker
  nuovo scambierebbe una `running` del vecchio per una in attesa e, non
  trovandoci i metadati del job, la chiuderebbe `failed`) più
  `pr_body`/`source_branch`/`target_branch` (per rimettere in coda una
  review in attesa al riavvio senza richiamare il provider). A parte, NON
  nullable: `projects.pr_correction_max_rounds` `integer DEFAULT 3 NOT NULL`
  con CHECK 0..10 (`projects_pr_correction_max_rounds_chk`), **0 = ciclo
  automatico spento**. Il worker nuovo è l'unico che accoda la review subito dopo
  l'apertura della PR (`enqueuePrReviewNow`), crea la riga della review al
  claim, apre un worktree sul branch della PR, esegue `runCorrection`, decide
  dopo ogni review (`afterReviewCompleted`: correzione automatica, stop al
  tetto, approvata) e scrive lo status di commit `stubwise-review`; il server
  nuovo l'unico che espone
  `POST /api/tickets/:id/repositories/:repositoryId/corrections`, ascolta
  «Request changes» nel webhook, annulla le correzioni alla chiusura della PR
  e deriva `cycle` sulla voce PR del dettaglio ticket; il bundle nuovo l'unico
  che disegna la riga del ciclo con «Chiedi modifiche» e «Riprendi»,
  l'account revisore nel form della repository, il tetto nel form del
  progetto e «superata» nella coda di rilascio. **Nessuna env nuova. Nessun
  kind di notifica nuovo** («approvata», «fermo al tetto» e «ciclo fermo per
  una review fallita» riusano `review.completed` col campo additivo `cycle`;
  una correzione fallita riusa `job.failed`) **e nessun valore aggiunto a un
  enum esistente**: niente della famiglia del 500 su `/api/inbox` delle fasi
  2/5/6. Sono ENUM NUOVI, non valori nuovi, `inboxReviewOutcomeSchema` e lo
  stato di `prCycleSchema`, ed entrano in risposte già esistenti solo come
  campi `.nullable().default(null)` letti via `readerSchema`.
  **⚠️ Passo manuale post-deploy — risincronizzare i webhook.** I webhook già
  registrati non conoscono l'evento nuovo (Bitbucket
  `pullrequest:changes_request_created`, GitHub `pull_request_review`):
  finché non si rilancia `ensureWebhook`, «Request changes» sulla piattaforma
  non arriva a Stubwise (il bottone funziona comunque). Sul VPS, **dentro il
  container server**, prima in prova e poi davvero:
  `docker compose exec server node dist/scripts/resync-webhooks.js --dry-run`,
  poi lo stesso senza `--dry-run`. **Riallinea, non crea**: prende SOLO i
  repository con `webhook_configured_at` valorizzato; i mai configurati
  entrano solo con `--include-unconfigured`, esplicito, perché creare un hook
  fa arrivare eventi che possono far partire review e correzioni. I
  repository con `webhook_secret` vuoto (legacy) restano fuori SEMPRE, anche
  con `--include-unconfigured`: senza segreto l'hook non è verificabile.
  Riscrive
  l'hook per intero come «Configura webhook» dalla UI (torna `active` se
  qualcuno l'aveva spento a mano). È **idempotente**, esce con 1 se un
  repository fallisce, vuole `DATABASE_URL`, `ENCRYPTION_KEY` e `PUBLIC_URL`
  (ci sono già nel container), e — come gli altri script operativi — si lancia
  col **`node` compilato**, non con `pnpm` (l'immagine è un `pnpm deploy
  --prod`).
  **Facoltativo, DOPO il resync — allineare le PR già chiuse.** Fino a questo
  deploy il webhook di chiusura lasciava `ticket_repositories.pr_state =
  'open'` quando il ticket non era più in review; da ora la riga si allinea
  alla chiusura in ogni caso (`markPrRowsClosed`), ma una PR chiusa PRIMA non
  manda più eventi: resterebbe `open`, nella coda di rilascio e col bottone
  della correzione acceso. Prima in prova, che chiama il provider e conta
  senza scrivere:
  `docker compose exec server node dist/scripts/backfill-pr-states.js --dry-run`,
  poi lo stesso senza `--dry-run`. Scrive SOLO `pr_state` e annulla le
  correzioni aperte di quelle PR (`cancelOpenCorrections`: `pending`/`queued`
  → `cancelled`, e i loro job `queued`/`held` → `skipped`); non tocca lo stato
  dei ticket, non notifica, non crea job (le `pending` sbloccate le prende il
  tick del worker). Dove non può verificare (errore, timeout, PR non trovata,
  credenziali, numero mancante) **lascia la riga com'è** e la conta «non
  verificata» per categoria — mai uno stato dedotto —, ed esce con 1:
  rilanciarlo è innocuo. Alla fine elenca, senza toccarli, i ticket ancora
  `in_review` con tutte le PR chiuse: da guardare a mano.
  **⚠️ Bitbucket: i token (principale e revisore) devono avere anche lo scope
  `read:user:bitbucket` — rigenerarli al deploy.** Senza, Stubwise non sa
  chi è l'account e ogni «Request changes» dalla piattaforma è scartato
  (fail-closed). Lo scarto non è muto: sul ticket compare un commento di
  sistema che dice chi ha chiesto, su quale PR e perché non è partito (uno per
  PR finché la condizione persiste), e il form della repository avvisa alla
  creazione e a ogni salvataggio se l'identità del principale non si legge.
  **⚠️ GitHub: il token dell'account principale deve avere anche «Commit
  statuses: Read and write»** — senza, lo status `stubwise-review` fallisce
  (best-effort: una riga nel log con il permesso mancante, il ciclo prosegue)
  e la review non si può rendere obbligatoria per il merge. Su Bitbucket per
  gli status basta lo scope già richiesto `write:repository:bitbucket`.
  **Account revisore — facoltativo.** Senza, la review commenta con l'account
  principale come prima e lo stato vero della PR (approvata / modifiche
  richieste) non si scrive: GitHub vieta all'autore `APPROVE`/
  `REQUEST_CHANGES` sulla propria PR. Chi lo vuole crea l'account sulla
  piattaforma, gli dà scrittura sulle repository, lo registra fra gli account
  git (stesso provider e, su Bitbucket, stesso workspace del principale) e lo
  sceglie nel form della repository; il salvataggio lo valida (permesso di
  scrittura, identità leggibile e diversa dal principale) e ne registra
  l'identità (`provider_user_id`). Permessi del suo token: **GitHub** Contents
  e Pull requests in scrittura; **Bitbucket** (API token, la credenziale che
  Stubwise si aspetta) `read:repository:bitbucket`,
  `write:repository:bitbucket`, `read:pullrequest:bitbucket`,
  `write:pullrequest:bitbucket` e `read:user:bitbucket` — i `read:` accanto
  ai `write:` finché non è verificato che un `write:` includa il suo `read:`
  (T43 del B14): fino ad allora si danno entrambi. ⚠️ Due nomenclature
  da non mescolare: quelli sono gli scope degli **API token**;
  `repository:write`/`pullrequest:write` sono i nomi di OAuth, e una **app
  password** legacy (che Stubwise accetta ancora, autenticando con lo
  username invece dell'email) li chiama *Repositories: Write*, *Pull
  requests: Write* e *Account: Read* — quest'ultimo è l'equivalente di
  `read:user:bitbucket`.
  **Comportamenti che cambiano anche senza toccare niente**: (1) le righe
  `ticket_repositories` si allineano alla chiusura della PR anche con il
  ticket non più in review (sopra); (2) «Già su staging?» (`deployedOn`)
  confronta con `sameCommit` — vedi la voce della fase 8, corretta — e la coda
  di rilascio dice se il verdetto è su codice superato (`reviewStale`, cast
  sul web con `?? false`); (3) `/api/inbox` porta `reviewOutcome` sulle card
  `review.completed`, che ne decide il tono (web e app); (4) su Bitbucket la
  coda di rilascio **non conta `stubwise-review` fra i check**
  (`BitbucketProvider.getPullRequestChecks` lo filtra per key; su GitHub lo
  status di commit non è mai stato fra i check-run letti): la coda mostra già
  il verdetto nella sua colonna, e contarlo due volte avrebbe bloccato la
  stessa PR su Bitbucket e non su GitHub — mergiare contro una review
  negativa resta una scelta del maintainer, che la vede; (5) il ciclo
  automatico, il «Request changes» della piattaforma e il bottone di un
  `member` **rispettano il budget**: lo scavalca solo un admin
  (`correctionManualTrigger`), e una correzione ferma per budget la riprende
  un maintainer.
  **Review obbligatoria per il merge — facoltativa**: dalle regole del branch
  sulla piattaforma, richiedendo lo status `stubwise-review`. L'obbligo vale
  SOLO lì (punto 4 qui sopra).
  **Golden**: cambia un prompt (`buildCorrectionPrompt`) e c'è uno scenario
  nuovo (`correction`), quindi vanno rilanciati gli scenari golden dei plugin
  (`pnpm --filter @stubwise/worker golden -- --plugin <dir>`).
  **Post-merge**: (a) mergiare la PR di versioning Changesets che pubblica
  `@stubwise/mcp` in **patch** (`.changeset/mcp-run-ticket-corrections.md`:
  la descrizione di `run_ticket` dice che una PR aperta non si corregge
  rilanciando, e di non rilanciarlo alla cieca su una correzione ferma) e
  `@stubwise/shared` in **minor** (`.changeset/shared-pr-correction-loop.md`:
  gli schemi del ciclo) — arrivano agli utenti a quel merge, non al deploy
  —; (b) ricopiare la skill aggiornata in
  `~/.claude/skills/stubwise/SKILL.md` sulle macchine degli sviluppatori.
  **L'app mobile NON fa parte di questo rebuild**: legge `cycle` dal
  `.default(null)` finché il server non lo manda, e senza ciclo la PR non ha
  né riga né bottone.
  **Rollback — il server è quasi innocuo, il worker NO** (verificato
  leggendo il codice delle due versioni, non assunto). Scendere di immagine
  sul **server** fa sparire la rotta nuova (404), `cycle`, `reviewStale` e
  `reviewOutcome` (l'app li legge dal `.default`, il web li difende con `??`):
  va sceso col caddy, come sempre. Due effetti da sapere: il webhook vecchio
  non annulla più le correzioni alla chiusura della PR (il worker ricontrolla
  lo stato prima del push: niente danno, solo un giro a vuoto); e lo
  `startRun` vecchio non conosce `correction_id`, quindi «Rilancia» su un
  ticket il cui ultimo job è di una correzione **ricicla quel job** — se la
  correzione è ancora aperta la riesegue con `manualTrigger` true (oltre il
  budget, anche per un member; un member con un piano salvato la manda invece
  in `awaiting_plan_approval`), se è chiusa il worker chiude il job `skipped`
  e il fix chiesto non parte. Scendere sul **solo worker** con correzioni in
  coda **non è sicuro**: un worker vecchio prende quei job come fix normali —
  ripartono dal branch di default, fanno lavoro inutile e falliscono al push.
  Prima di scendere, in quest'ordine: (1) togliere dalla coda i job delle
  correzioni, così il worker nuovo non ne prende altri — `update ai_jobs set
  status='skipped' where correction_id is not null and status in
  ('queued','held');`; (2) aspettare che finiscano quelle già in esecuzione:
  `select id from ai_jobs where correction_id is not null and status in
  ('triaging','fixing','awaiting_input');` deve essere vuota; (3) fermare il
  worker; (4) a worker fermo, rilanciare l'update del punto 1 — nel
  frattempo il ciclo automatico o la promozione di una `pending` possono aver
  creato job nuovi — e annullare le richieste: `update pr_corrections set
  status='cancelled' where status in ('pending','queued');`. Solo dopo, il
  worker vecchio. ⚠️ E un worker vecchio scrive le review **senza
  `started_at`**, con due conseguenze anche dopo essere tornati avanti: la
  coda di rilascio del server nuovo non vede il loro verdetto (filtra le
  sole PARTITE), e il controllo anti-doppione di `runPrReview`
  (`apps/worker/src/review/run-review.ts`), che tratta una riga senza
  `started_at` più vecchia della soglia di staleness come un'attesa orfana,
  non le conta più — la review della stessa head si rifarebbe al webhook
  successivo. Si ripara a mano con `update pr_reviews set started_at =
  created_at where started_at is null and status <> 'running';` (le
  `running` sono escluse: le gestisce il worker nuovo all'avvio, che rimette
  in coda le review in attesa con `source_branch`/`target_branch` e chiude
  `failed` — «metadati del job assenti» — quelle senza, cioè proprio le
  `running` lasciate dal worker vecchio). Le tabelle e le colonne sopravvivono, e il migratore ignora
  la 0081 già applicata. Per **spegnere solo il ciclo automatico** senza
  toccare immagini: `pr_correction_max_rounds = 0` sui progetti (le correzioni
  manuali restano).
  ⚠️ **Card di una review fallita dopo un rollback del server**: le
  `review.completed` con `verdict: null` (review fallita dentro una serie
  automatica) su un server sceso d'immagine si leggono «Review della PR
  completata per …: modifiche richieste» — il binario vecchio non conosce `notify.reviewStopped` — e ci
  viene allegato il riassunto di una review PRECEDENTE della PR. Nessun 500,
  nessun crash: solo testo sbagliato su quelle card. Pulizia facoltativa:
  `delete from notifications where kind='review.completed' and
  event->>'verdict' is null;`.
- **«Revisore predefinito e scope di Validate» (1 ott 2026)**: **ORDINE, da
  seguire alla lettera — prima il server, poi il resto**:
  (1) `docker compose up -d --build server`;
  (2) aspetta che sia healthy — `docker inspect -f '{{.State.Health.Status}}'
  "$(docker compose ps -q server)"` deve stampare `healthy` (l'`HEALTHCHECK`
  di `apps/server/Dockerfile` interroga `/health`, e il server applica le
  migrazioni PRIMA di mettersi in ascolto, `apps/server/src/index.ts`) — e
  verifica che la **0082** sia applicata: `docker compose exec postgres sh -c
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d git_accounts"'` deve
  mostrare la colonna `is_default_reviewer` e l'indice
  `git_accounts_default_reviewer_scope_uq` (in alternativa: `docker compose
  exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select
  max(created_at) from drizzle.__drizzle_migrations"'` deve stampare
  `1790841600000`, il `when` della 0082 in `_journal.json`);
  (3) solo allora `docker compose up -d --build worker caddy`.
  **Perché quest'ordine — il danno di invertirlo è GRANDE, non marginale**:
  lo schema drizzle del worker nuovo ha la colonna
  `git_accounts.is_default_reviewer`, e drizzle NOMINA tutte le colonne quando
  una query seleziona la riga intera di `git_accounts` — cosa che il worker fa
  in quasi ogni job che tocca un repository (`select({ …, account: gitAccounts
  })` in `apps/worker/src/pipeline/fix.ts`, `pipeline/correction.ts`,
  `review/run-review.ts`, `backlog/deep-dive.ts`, `backlog/chat-turn.ts`,
  `graph/build.ts`, `docs/auto-update.ts`,
  `docs/recursive/orient-handler.ts`, `reports/daily-report-poller.ts`, oltre
  a `resolveReviewAccountWithCredentials`). Contro uno schema senza la 0082 il
  worker non crasha, ma **fallisce OGNI job di quei tipi**, fix compresi
  (`column "is_default_reviewer" does not exist`). Nel compose il worker ha già
  `depends_on: server: condition: service_healthy`, quindi un `up` di tutti i
  servizi aspetta da sé il server sano; il caddy invece dipende dal server col
  solo `- server` (avviato, non sano), ma non tocca il database. La voce resta
  comunque più prudente del compose di proposito: qualcuno può ricreare il solo
  worker, e allora l'attesa del compose non c'è. Il worker
  VECCHIO davanti allo schema nuovo invece è innocuo — la colonna è additiva e
  lui non la legge —, ed è ciò che rende sicuro il passo (1) da solo. L'app si
  aggiorna dagli store e non legge niente di nuovo (`repositorySchema` sì, ma
  i due campi nuovi nascono `.default(null)` e l'app non mostra il revisore).
  Migrazione **0082** (`packages/db/drizzle/0082_default_reviewer.sql`) —
  additiva, **nessun `ALTER TYPE`**, un solo batch, **nessun backfill**:
  colonna `git_accounts.is_default_reviewer boolean DEFAULT false NOT NULL`
  (il default È il backfill corretto: al deploy nessun account è predefinito,
  quindi **nessun comportamento cambia finché un admin non ne imposta uno**) e
  l'indice unico PARZIALE `git_accounts_default_reviewer_scope_uq` su
  `("provider", (CASE WHEN "provider" = 'bitbucket' THEN COALESCE("workspace",
  '') ELSE '' END)) WHERE "is_default_reviewer"` — al più UN predefinito per
  ambito, dove l'ambito è provider + workspace su Bitbucket e il solo provider
  altrove (vedi l'invariante «Il revisore effettivo si risolve in UN posto»).
  Il CHECK `repositories_review_not_main_chk` della 0081 resta sulla sola
  colonna esplicita. **Rotte nuove** (solo admin):
  `PUT /api/git-accounts/:id/default-reviewer` (imposta; risposta `{ account,
  replaced, warnings }`: `replaced` è il predefinito precedente dello stesso
  ambito, tolto nella STESSA transazione, e `warnings` sono avvisi per
  repository `{ repositoryId, repositoryName, code }`, con `code` =
  `default_is_main` o un codice di `checkReviewAccount` — che per il revisore
  guarda SOLO la REST delle PR, l'identità e, su Bitbucket, gli scope del
  TOKEN («non verificabili», quindi non bloccanti, se l'header manca), mai
  push/merge/webhook; il permesso di scrittura sul repository non è verificabile su Bitbucket dopo CHANGE-2770; un revisore in sola lettura si scopre al primo verdetto, con "Verdetto non apposto"; vedi la voce «I controlli del revisore:
  REST delle PR e scope del token») e
  `DELETE /api/git-accounts/:id/default-reviewer` (toglie, idempotente, 204).
  **Codici d'errore nuovi**: `default_reviewer_workspace_missing` (422,
  Bitbucket senza workspace), `default_reviewer_invalid` (422, un check di
  `validateAccount` con gli scope del revisore è ko; il messaggio porta i
  dettagli), `default_reviewer_conflict` (409, due admin in corsa: lo ferma
  l'indice), `default_reviewer_account_changed` (409, il workspace è cambiato
  mentre il PUT verificava) e `default_reviewer_workspace_locked` (409 sul
  `PATCH /api/git-accounts/:id` che cambia il workspace di un predefinito: va
  tolto prima). Il PUT riusa `review_account_identity_unresolved` (422) e
  `credentials_undecryptable` (400), già esistenti. **Campi additivi**:
  `gitAccountSchema.isDefaultReviewer` (`.default(false)`),
  `repositorySchema.effectiveReviewAccount` (`{ id, name, source: "explicit" |
  "default" }`) e `.skippedDefaultReviewAccount` (`{ id, name }`), entrambi
  `.nullable().default(null)` e DERIVATI dal server a ogni lettura (il web li
  legge con `?? null`); un valore nuovo, `default_review_account_invalid`, in
  `repositoryWarningSchema` (avviso NON bloccante del form della repository
  quando il predefinito che diventa effettivo non passa le verifiche su quella
  repository: lo legge solo il web). **Validate** (`POST
  /api/git-accounts/:id/validate`) non cambia forma: su Bitbucket aggiunge
  check a `checks`, uno per gruppo di scope che il RUOLO dell'account chiede
  («Scope repository e pull request», «Scope identità (read:user)», «Scope
  webhook» — quest'ultimo solo a un principale, o a un account non ancora
  usato), letti dall'header `x-oauth-scopes` della chiamata che già faceva;
  quando la credenziale non dichiara gli scope (header `x-oauth-scopes` assente
  o VUOTO, o `x-credential-type` diverso da `api_token`: tipicamente un'app
  password) un solo check «Scope del
  token» `ok: true` che dice che non sono verificabili. GitHub invariato.
  **Nessuna env nuova, nessun kind di notifica, nessun valore aggiunto a un
  enum che entri in una risposta letta dall'app**: niente della famiglia del
  500 su `/api/inbox`. **Nessun passo manuale obbligatorio.** Facoltativi,
  post-deploy: impostare il predefinito (Impostazioni → Account Git, casella
  «Default reviewer»/«Revisore predefinito») e rilanciare Validate sugli
  account Bitbucket, che ora segnala gli scope mancanti. **Post-merge**:
  mergiare la PR di versioning Changesets che pubblica `@stubwise/shared` in
  **minor** (`.changeset/shared-default-reviewer.md`).
  **Rollback — il SERVER NON è innocuo, il worker sì** (verificato leggendo le
  due versioni, `8ad52eb0` e questa). **Scendere col solo server**, con un
  predefinito impostato, riapre l'auto-innesco: il worker nuovo continua a
  pubblicare il verdetto con le credenziali del predefinito, ma il webhook
  vecchio considera «propri» solo il principale e la colonna esplicita
  (`accountIds = [gitAccountId, reviewGitAccountId?]`) — il «Request changes»
  del predefinito passa per una richiesta UMANA (ha scrittura, quindi supera
  anche il permesso), azzera la serie e il ciclo riparte: il tetto non lo
  ferma, perché `autoRoundsInCurrentSeries` conta i giri DOPO l'ultima
  richiesta umana; resta solo il budget, se configurato. ⚠️ La firma delle
  review di Stubwise (`hasStubwiseReviewSignature`) **non aiuta qui**: il
  controllo nel webhook è di QUESTO rilascio (97b594ce) e il server vecchio
  non ce l'ha — e comunque varrebbe solo su GitHub, perché l'evento Bitbucket
  non porta il testo della review (`reviewBody: null` in
  `packages/git/src/bitbucket.ts`). Prima di scendere col server, una delle
  due:
  (a) **materializzare** il predefinito come revisore esplicito e POI togliere
  il flag, così il worker nuovo e il server vecchio dicono la stessa cosa:
  ```sql
  update repositories r set review_git_account_id = d.id
  from git_accounts m, git_accounts d
  where r.git_account_id = m.id and r.review_git_account_id is null
    and d.is_default_reviewer and d.provider = m.provider
    and (m.provider <> 'bitbucket' or coalesce(d.workspace,'') = coalesce(m.workspace,''))
    and d.id <> m.id;
  update git_accounts set is_default_reviewer = false;
  ```
  Il secondo `update` non è facoltativo: senza, una repository creata (o il
  cui esplicito viene tolto) dal server vecchio tornerebbe a ricadere sul
  predefinito nel worker nuovo, e il ciclo ripartirebbe proprio lì. Le
  repository mantengono il revisore, ma da quel momento è esplicito: tornati
  avanti, cambiare il predefinito non le tocca più;
  (b) **togliere il predefinito** (dalla UI, o `update git_accounts set
  is_default_reviewer = false;`) e poi scendere — **anche col solo server**:
  senza nessun predefinito, worker nuovo e worker vecchio dicono la stessa
  cosa (solo la colonna esplicita conta), quindi scendere anche col worker è
  facoltativo. Le repository che lo usavano restano senza revisore (la review
  commenta col principale).
  In entrambi i casi il caddy scende col server, come sempre (il bundle nuovo
  chiama le rotte del predefinito, che sul server vecchio sono 404). La
  colonna e l'indice sopravvivono; il migratore ignora la 0082 già applicata.
  **Scendere col solo worker è innocuo**: il worker vecchio legge solo la
  colonna esplicita, quindi il predefinito non pubblica niente — nessun ciclo,
  le repository che lo usavano restano solo senza revisore (commento del
  principale). Unico effetto collaterale: la fotografia dei commenti del
  worker vecchio non esclude né il predefinito né la firma, quindi una review
  GIÀ pubblicata dal predefinito può entrare nel prompt della prima correzione
  di quella PR come feedback (un doppione della review che l'AI riceve già dal
  DB, non un innesco). Per **spegnere la funzione senza toccare immagini**:
  togliere il predefinito dalla UI.
- **«I controlli del revisore: REST delle PR e scope del token» (1 ott
  2026)**: rebuild **server + caddy**; il **worker resta fuori, verificato**:
  l'unico codice runtime toccato in `packages/git` è `validateCredentials`,
  che il worker non chiama mai (lo nomina solo il doppio di
  `apps/worker/src/review/correction-cycle.integration.test.ts`; i suoi
  chiamanti sono `checkReviewAccount` e Validate del server) — un'immagine
  worker col `packages/git` vecchio non si comporta diversamente. Caddy per
  il testo degli avvisi (web) e la guida (`apps/docs`). **Nessuna migrazione,
  env, rotta, kind né valore di enum; `packages/shared` non toccato, nessun
  changeset.** **Il difetto**, in prod dopo la #70: impostato un revisore
  predefinito Bitbucket, l'avviso diceva «won't review» su TUTTE le 22
  repository, e un revisore ESPLICITO prendeva 422 `review_account_invalid`.
  Due cause insieme: (1) dopo **CHANGE-2770** l'endpoint globale
  `/2.0/user/permissions/repositories` del check `merge` di Bitbucket risponde
  404/410 per QUALUNQUE account, quindi quel check era SEMPRE KO; (2)
  `checkReviewAccount` escludeva solo `purpose: "webhook"`, così anche `push`
  (KO per un revisore senza username Bitbucket — con un API token l'identità
  REST è l'email) e `merge` facevano fallire il revisore. **Correzione**:
  `checkReviewAccount` tiene una **ALLOW-LIST** (`REVIEWER_CHECK_PURPOSES`:
  `rest` e `scopes`), non una lista di esclusioni — un check nuovo NON entra
  per default fra quelli che bocciano il revisore. **I controlli del
  revisore, gli stessi in docblock, guida e avvisi**: (a) la REST delle PR
  (`rest`; su GitHub porta ancora `failure: "no_write_permission"` da
  `permissions.push`, il controllo giusto: approvare vuole la scrittura); (b)
  l'identità sulla piattaforma, diversa da quella del principale; (c) solo su
  Bitbucket gli **scope del TOKEN** (`BITBUCKET_REVIEWER_SCOPES`), letti
  dall'`x-oauth-scopes` della stessa risposta 200 della REST — nessuna
  chiamata in più — con la regola di Validate (`bitbucketScopeChecks`):
  header assente o vuoto, o credenziale non `api_token` (app password) = ok
  «non verificabile», mai un blocco. Ci arrivano con l'opzione
  `requiredScopes` di `validateCredentials` (gemella di quella di
  `validateAccount`) e `purpose: "scopes"`: **senza l'opzione nessun check in
  più**, quindi il principale e Validate (`validate-repo`, che non la passa)
  vedono esattamente i quattro check di prima — scelta preferita a un
  `purpose` sempre presente, che avrebbe aggiunto check alla validazione del
  principale. ⚠️ Sono gli scope del TOKEN, non il permesso dell'utente: il permesso di scrittura sul repository non è verificabile su Bitbucket dopo CHANGE-2770; un revisore in sola lettura si scopre al primo verdetto, con "Verdetto non apposto". Un utente in sola lettura con un token che ha
  `write:pullrequest` passa comunque. Prima lo fermavano push e merge, che
  però bocciavano anche chi poteva. Il check `merge` di Bitbucket con 404/410
  è un ok «non verificabile» (anche per l'account PRINCIPALE nella
  validazione della repository: mai un KO falso); gli altri status (401,
  403, 500…) restano KO. Non esiste un sostituto affidabile per un account in
  sola scrittura: gli endpoint per-repository dei permessi
  (`permissions-config`) vogliono Admin. Gli avvisi dicono cosa succede
  davvero: la review prova comunque col revisore effettivo, e se il verdetto
  non passa il commento esce dal principale con una riga che lo dice
  (`publishReview`, `apps/worker/src/review/cycle.ts`, nella lingua
  dell'istanza). Eccezione: con `review_credentials_undecryptable` il worker
  non prova affatto (`loadReviewerProject` ritorna null) e commenta col
  principale SENZA quella riga — la frase sul ripiego non compare per quel
  codice né per `default_is_main`. **Rollback innocuo**: tornano i KO falsi,
  niente da ripulire.
- **«La storia vera del ticket e le risposte ai commenti» (5 ott 2026)**:
  **ORDINE, alla lettera — prima il server**: (1) `docker compose up -d
  --build server`; (2) aspetta healthy e verifica la **0083** (`\d comments`
  mostra `reply_to_comment_id`, o `max(created_at)` di
  `drizzle.__drizzle_migrations` = `1791158400000`); (3) solo allora caddy e,
  quando lo si ribuilda, il worker. Perché: lo schema drizzle del worker nuovo
  nomina la colonna in ognuno dei 14 `insert(comments)` (triage, fix,
  correzione, review, intake, riprese…); contro un DB senza la 0083
  falliscono tutti. Il worker vecchio davanti allo schema nuovo è innocuo.
  Migrazione **0083** additiva, nessun `ALTER TYPE`, nessun backfill:
  `comments.reply_to_comment_id` nullable, FK self `ON DELETE SET NULL` (solo
  nello SQL) + indice. Rotta nuova `GET /api/tickets/:id/history` (registrata
  prima di `/:id`), calcolata dal modulo puro `buildTicketHistory`
  (`packages/notifications`); `replyToCommentId` opzionale nel POST dei
  commenti (422 `reply_target_invalid` se di un altro ticket, nessuna riga
  scritta); `replyTo` DERIVATO a lettura su `/comments`, POST e `/activity`,
  mai scritto. Campi additivi `.default`; il web li difende con `?? null`.
  Nessuna env, nessun kind, nessun valore di enum. Deployata server + caddy il
  5 ott 2026 (worker non ribuildato). Post-merge: changeset `@stubwise/shared`
  minor. Rollback innocuo: server vecchio → `/history` 404 («Storia non
  disponibile» nell'app), `replyTo` dal default, campo del body ignorato.
- **«Modificare e cancellare i commenti» (5 ott 2026)**: **ORDINE, alla
  lettera — prima il server**: (1) `docker compose up -d --build server`; (2)
  healthy, poi verifica la **0084**: `docker compose exec postgres sh -c 'psql
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d comments"'` mostra
  `edited_at`, `deleted_at`, `deleted_by_user_id` e i CHECK
  `comments_deleted_body_empty_chk`/`comments_deleted_by_requires_deleted_chk`
  (oppure `max(created_at)` di `drizzle.__drizzle_migrations` =
  `1791244800000`); (3) solo allora `docker compose up -d --build caddy
  worker`. Perché: il worker nuovo nomina le tre colonne nei 14
  `insert(comments)` e nella WHERE dei due prompt (`fix.ts`,
  `correction.ts`); senza la 0084 falliscono tutti. Il worker vecchio davanti
  allo schema nuovo è innocuo, ma un eliminato occupa un posto vuoto nel
  prompt: per questo il worker fa parte del deploy. Migrazione additiva,
  nessun `ALTER TYPE`, nessun backfill. Rotte nuove `PATCH`/`DELETE
  /api/tickets/:ticketId/comments/:commentId` (404 `comment_not_found`, 409
  `comment_deleted`, 403). Campi additivi `editedAt`, `deletedAt`,
  `deletedBy`, `canEdit`, `canDelete`, `inDecisionLog` (e
  `replyTo.deleted`), tutti `.default`. Nessuna env, kind o valore di enum.
  Deployata server + caddy + worker il 6 ott 2026. Rollback innocuo per lo
  schema: il server vecchio mostra gli eliminati come commenti vuoti, e il
  testo non ricompare perché non esiste più. Post-merge: `@stubwise/shared`
  minor.
- **«Adozione delle PR aperte da altri» (6 ott 2026)**: **ORDINE, alla
  lettera — prima il server**: (1) `docker compose up -d --build server`; (2)
  healthy, poi verifica la **0085**: `docker compose exec postgres sh -c 'psql
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d ticket_repositories"'` mostra
  `adopted_at`, `adopted_by_user_id`, `adoption_released_at`,
  `adoption_released_by_user_id` e il CHECK
  `ticket_repositories_adoption_release_chk` (oppure `max(created_at)` di
  `drizzle.__drizzle_migrations` = `1791331200000`); (3) solo allora `docker
  compose up -d --build worker caddy`. ⚠️ **Non adottare nessuna PR finché
  anche il worker non è aggiornato**: server nuovo + worker vecchio = il
  worker vecchio prende la prima correzione, non riconosce la riga adottata
  («non è una PR aperta da Stubwise») e la chiude fallita a vuoto. Perché
  l'ordine: lo schema drizzle del worker
  nuovo nomina le colonne nuove di `ticket_repositories` e `from_fork` di
  `pr_review_jobs`/`pr_reviews` in ogni select della riga intera (fix,
  correzione, review, poller delle review); contro un DB senza la 0085
  falliscono tutti. Il worker vecchio davanti allo schema nuovo è innocuo.
  Migrazione additiva, nessun `ALTER TYPE`, nessun backfill: le righe di
  prima restano mai adottate e senza verdetto sul fork (NULL = non si sa); la
  stessa 0085 aggiunge `repositories.protected_branches text[] DEFAULT '{}'
  NOT NULL` (branch protetti, lista vuota = nessuno: il comportamento di
  prima), con `protectedBranches` additivo (`.default([])`) nella risposta
  della repository e opzionale nel body di POST/PATCH (patch: assente =
  invariato).
  **Cosa fa**: un maintainer preme «Fai correggere a Stubwise» sul ticket
  `review` di una PR che Stubwise non ha aperto (`POST
  /api/tickets/:id/repositories/:repositoryId/adoption`, nota facoltativa);
  da lì le correzioni finiscono sul branch di QUELLA PR col ciclo solito, e
  «Smetti di correggere» (`DELETE` stessa rotta) la restituisce. L'adozione è
  una riga `ticket_repositories` del ticket review con `adopted_at`: il resto
  del ciclo lavora già per `(repository, numero PR)` e non ha bisogno d'altro.
  Campo nuovo `ticketDetailSchema.prAdoption` (`.nullable().default(null)`,
  derivato a lettura col ruolo di chi guarda: `canManage`), sul web letto con
  `?? null`. Codici d'errore nuovi: `not_review_ticket`, `already_adopted`,
  `not_adopted`, `pr_unverifiable`, `pr_from_fork`, `pr_fork_unverifiable`,
  `stubwise_pr`, `base_branch`, `protected_branch` (adozione),
  `adopted_pr_admin_only` (403 di «Chiedi modifiche» di un member su una PR
  adottata) e `review_ticket_not_runnable` (run-ai su un ticket review). Nessuna env, nessun kind di notifica, nessun
  valore aggiunto a un enum esistente (gli enum `prAdoptionStateSchema` e il
  motivo sono NUOVI, letti via `readerSchema`). Il prompt della correzione ha
  una prima frase diversa SOLO per una PR adottata: quello delle PR di
  Stubwise è identico, quindi gli scenari golden esistenti restano validi; uno
  scenario `correction` su un branch adottato va lanciato a mano. Webhook:
  nessun resync necessario (`from_fork` arriva dagli eventi già sottoscritti).
  Post-merge: changeset `@stubwise/shared` minor
  (`.changeset/shared-pr-adoption.md`). L'app si aggiorna dagli store.
  **Rollback — non innocuo finché c'è un'adozione attiva**: prima di scendere
  con QUALUNQUE immagine, «Smetti di correggere» su ogni PR adottata (o `update
  ticket_repositories set adoption_released_at = now() where adopted_at is not
  null and adoption_released_at is null;` più `update pr_corrections set
  status='cancelled' where status in ('pending','queued') and ticket_id in
  (select id from tickets where type='review');` e i loro job `queued`/`held`
  → `skipped`). Perché: il server vecchio non ha la guardia di `startRun`, e
  «Rilancia» da un `job.failed` di una correzione avvierebbe un FIX dal
  default su un ticket review; il worker vecchio rifiuta le correzioni su un
  branch adottato (job falliti, nessun push: non distruttivo, ma rumoroso).
  Le colonne sopravvivono, il migratore ignora la 0085 già applicata. Server
  vecchio → rotte 404, `prAdoption` dal default (app) o `?? null` (web): va
  sceso col caddy come sempre.
- **«Sessioni degli agenti dal vivo» (8 ott 2026, piano A: il backend)**:
  **ORDINE, alla lettera — prima il server**: (1) `docker compose up -d
  --build server`; (2) healthy, poi verifica la **0086**: `docker compose exec
  postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d
  agent_sessions"'` mostra `live_segment_ids`, `capabilities`, `owner_key`,
  `email_message_id` e i CHECK `agent_sessions_email_owner_chk` e
  `agent_sessions_email_message_chk` (oppure `max(created_at)` di
  `drizzle.__drizzle_migrations` = `1791417600000`); (3) solo allora `docker
  compose up -d --build worker caddy`, **senza lavoro dell'agente in
  corso**: cambia il RUNNER di ogni run, e all'avvio il worker azzera i
  segmenti rimasti aperti (`resetLiveSegmentsAtStartup`). Un riavvio non
  tratta tutti i run allo stesso modo, quindi prima si guarda:
  (a) **generazioni Docs** — `select id from doc_generations where status in
  ('running','paused');` deve essere vuota: un riavvio le FALLISCE, lavoro
  perso (vedi «Worker fail-on-restart» più sotto); (b) **fix e correzioni** —
  `select id from ai_jobs where status in ('triaging','fixing');` vuota: un
  job interrotto torna in coda solo dopo `WORKER_STALE_MINUTES` (150') e
  rifà il run da capo; (c) **review partite** — `select id from pr_reviews
  where status = 'running' and started_at is not null;` vuota: diventano
  `failed` («review interrotta: worker riavviato o run stantio») passata la
  soglia di staleness, e la review si rifà al webhook successivo (quelle
  ancora in ATTESA, `started_at` NULL, le riaccoda da sé
  `requeueWaitingReviews` all'avvio); (d) **job di backlog** —
  `select id from backlog_jobs where status = 'running';` vuota: deep dive,
  intake e stime tornano `queued` dopo la soglia (fino a 3 tentativi), ma un
  turno di chat (`chat_turn`) NON si ritenta e fallisce. Gli altri lavori
  dell'agente non hanno una query da guardare perché un riavvio non li
  perde, o li perde in modo innocuo: i **brief** `running` li riprende da sé
  il recovery degli stantii — ma il tentativo interrotto CONTA fra i
  `BRIEF_MAX_ATTEMPTS` (3), quindi un brief già al terzo tentativo resta
  fallito; la **classificazione della posta** scrive lo stato del messaggio
  solo DOPO il run, quindi un messaggio interrotto resta `new` e si
  riclassifica al giro dopo; il **report giornaliero** rimasto `running` è
  un orfano che il poller rigenera da sé; i **riassunti** del piano e della
  PR stanno dentro il job e la review di (b) e (c), mentre il riassunto di
  un FALLIMENTO si genera dopo che il job è già `failed`: un riavvio lì lo
  perde (`failure_summary` resta NULL, la card mostra il solo errore).
  Niente di questo è nuovo: è il prezzo di ogni riavvio del worker, qui
  scritto perché questo deploy lo richiede. Perché l'ordine: lo
  schema drizzle del worker nuovo nomina le tabelle nuove a ogni run; contro
  un DB senza la 0086 nessun job fallisce — la creazione della sessione è
  fail-open (`sessionOption`, `apps/worker/src/sessions/owners.ts`): quel
  run parte SENZA sessione, con lo STESSO runner in streaming e lo stesso
  argv, solo senza eventi registrati e senza interventi possibili, con una
  riga nel log — ma non nasce nessuna sessione, e azzeramento all'avvio,
  relay e potatura falliscono (fail-open, con una riga di log): la potatura
  a ogni tick, il poll del relay ogni 3 s. Solo `AGENT_STREAMING=false`
  riporta il runner classico — e anche lì la potatura
  (`pruneAgentSessions`) continua a girare nel tick: non è legata al flag,
  e potare le sessioni vecchie dopo un rollback è quello che si vuole. Il worker vecchio
  davanti allo schema nuovo è innocuo. Dal piano B (web, 9 ott 2026) il
  caddy PORTA la UI: la sezione **Agenti** (`/agents`, visibile anche ai
  `member`), la vista di una sessione dal vivo, il link «Guarda/Rivedi la
  sessione» sul ticket e l'«Apri» della card d'inbox di una domanda
  dell'agente (apre la sessione alla domanda); la guida utente è
  `ai-pipeline/agent-sessions` in `apps/docs` (anche questa nel caddy). Quindi
  ribuilda il caddy per averla, non solo per non lasciare il bundle indietro.
  **Il piano B tocca anche il backend, in modo additivo e nello stesso
  ramo**: (1) server — le domande di una sessione portano le `options` e
  `canAnswer`, e gli interventi del dettaglio `interrupt`
  («Ferma e scrivi»), tutti campi `.default`; nessuna migrazione (la colonna
  `agent_session_inputs.interrupt` c'è dalla 0086); (2) worker (P6) — una
  riga in `apps/worker/src/sessions/store.ts` (`onEvents`): il parziale in
  attesa di invio si scarta quando arriva `assistant_text` o `turn_end`,
  altrimenti partiva DOPO il messaggio completo e il client mostrava un
  frammento duplicato. Server prima, come sopra; il worker nuovo non
  cambia lo schema.
  Migrazione **0086** (`packages/db/drizzle/0086_agent_sessions.sql`)
  additiva, **nessun `ALTER TYPE`**, nessun backfill, un solo batch: TRE
  tabelle NUOVE, `agent_sessions` (una riga per LAVORO, non per processo:
  `owner_key` UNIQUE è l'idempotenza fra i punti che la creano; `kind` è un
  CHECK, non un pgEnum; FK facoltative verso job, review, generazione Docs,
  job di backlog — `ON DELETE SET NULL` quelle che servono solo a derivare
  l'esito — e `email_message_id` verso il messaggio classificato, ⚠️ in
  **CASCADE di proposito**: la sessione contiene il testo dell'email e
  sparisce con lei quando `pruneOldEmails` la pota o Gmail la cancella, come
  `email_bodies`; obbligatoria per `kind = 'email_message'`, CHECK
  `agent_sessions_email_message_chk`; il server legge l'oggetto da lì, per
  chiave primaria), `agent_session_events` (la trascrizione, `type` CHECK,
  con due indici PARZIALI `(session_id, id)` — `type = 'segment_end'` e
  `type in ('tool_use','assistant_text')` — per le sottoquery correlate
  dell'esito e dell'ultima azione, che senza scorrerebbero una sessione viva
  da decine di migliaia di eventi a ogni lettura: i predicati delle query e
  degli indici sono gli stessi letterali, e vanno cambiati insieme) e
  `agent_session_inputs` (gli interventi, `status`
  `pending|delivered|undelivered`). Nessuna colonna toccata su tabelle
  esistenti. **Env nuova sul worker `AGENT_STREAMING`** (default `true`:
  runner in streaming bidirezionale, `StreamingClaudeRunner`; `false` = argv
  e parsing storici, `ClaudeCliRunner`, nessuna sessione nuova). ⚠️ È passata
  dal compose (`- AGENT_STREAMING=${AGENT_STREAMING:-true}` nel blocco del
  worker) e documentata in `.env.example`: il compose elenca le env del
  worker una per una, e senza quella riga il rollback non arriverebbe mai al
  processo (preflight H1). **Rotte nuove** (`/api/agent-sessions`, lettura
  per ogni utente autenticato): `GET /` (`live` + `recent`, filtri
  `?projectId=&ticketId=&aiJobId=` in AND), `GET /:id`, `GET /:id/events`
  (cursore `before`/`after`), `GET /:id/stream` (SSE) e `POST /:id/messages`
  (`{ text, interrupt }`, **solo admin**: `requireAdmin` sulla rotta E
  `actor.role !== "admin"` nel servizio; 409 `session_ended`,
  `not_interactive`, `interrupt_unsupported`; la posta altrui è 404
  `not_found`, mai 403). **Nessun kind di notifica, nessun valore aggiunto a
  un enum esistente, nessuna risposta esistente toccata**: niente della
  famiglia del 500 su `/api/inbox`. Retention **14 giorni**
  (`AGENT_SESSION_RETENTION_DAYS`, costante, non env) sull'ULTIMA attività
  (`coalesce(last_event_at, started_at)`), potata nel tick del worker
  (`pruneAgentSessions`), eventi e interventi compresi. **Il client**:
  gruppo `agentSessions` di `packages/api-client` (`list`, `get`, `events`,
  `send`, `streamPath`) e `isAgentSessionsUnavailable` (il 404 SENZA `code`
  di una rotta che non esiste = server più vecchio: l'app dirà «non
  disponibile su questa istanza», né vuota né rotta).
  **Golden OBBLIGATORI**, perché cambia l'argv di OGNI run (`--input-format
  stream-json`, stdin aperto): i golden ora girano col runner di produzione
  (`StreamingClaudeRunner`; `--classic` per il rollback) e con la versione
  pinnata del CLI (`--claude <path>`, vedi il README dei golden), più lo
  scenario nuovo **`intervene`** (un messaggio a metà turno assorbito nello
  stesso turno; «Ferma e scrivi» che dà un `result` `error_during_execution`
  e poi cambia direzione) e **`intervene-plan`** (un intervento non
  sostituisce il piano), da lanciare 3 volte ciascuno. Vanno rilanciati
  anche quando cambia `apps/worker/src/agent/streaming-cli.ts`.
  **Post-merge**: mergiare la PR di versioning Changesets che pubblica
  `@stubwise/shared` in **minor** (`.changeset/shared-agent-sessions.md`).
  L'app si aggiorna dagli store.
  **Rollback — innocuo in ogni direzione, e c'è la strada senza immagini**:
  (1) `AGENT_STREAMING=false` in `.env` più `docker compose up -d worker` (il
  restart, con le stesse cautele: niente job né generazioni in corso) — argv
  e parsing storici, nessuna sessione nuova, quelle salvate restano
  leggibili; (2) worker vecchio → stesso effetto; (3) server vecchio → rotte
  404 (l'app lo legge come «non disponibile»), va sceso col caddy come
  sempre; sul web `/agents` dice «non disponibile su questa istanza» e il
  ticket non mostra il link (`isAgentSessionsUnavailable`), mentre un server
  senza i campi del piano B (`options`, `canAnswer`, `interrupt`) li manda
  assenti e il web li difende nel punto di lettura (`?? []`, `?? false`):
  la sessione resta leggibile, senza i bottoni delle domande. Un intervento rimasto `pending` al
  momento del rollback non arriva a nessuno e resta `pending` finché non torna un worker in streaming, il cui
  relay al primo giro lo marca `undelivered` (`session_not_live`): mai
  consegnato in ritardo a un run diverso, mai perso in silenzio. Le tabelle
  sopravvivono a tutto e il migratore ignora la 0086 già applicata.
- **«Sessioni degli agenti nell'app» (9 ott 2026, piano C)**: nessun rebuild
  dell'istanza — l'app si aggiorna dagli store, non dai nostri deploy, ed è
  UNA per tutte le istanze. Contro un server senza le rotte delle sessioni
  (404 SENZA `code`: `isAgentSessionsUnavailable`) la tab AGT dice «non
  disponibile su questa istanza», il ticket non mostra il link e la push di
  una domanda (`job.awaiting_input`) apre comunque la card, come prima.
  **Nessuna migrazione, env, rotta, kind né valore di enum.** Le schermate
  della posta e del calendario si aprono ora dal profilo (Impostazioni);
  `stubwise://mail/…` e `stubwise://calendar/…` non cambiano. Rollback:
  innocuo, vale quello della voce «Sessioni degli agenti dal vivo» sopra.
  **Prima del rilascio dell'app, a mano sul telefono** (non coperto dai
  test, che usano un XHR finto e un true-sheet finto): lo stream arriva a
  parziali attraverso Caddy (`encode zstd gzip` potrebbe bufferizzare
  `text/event-stream`), la posta dal profilo su iOS e Android con la
  tastiera, il tap su una push di domanda, background e ritorno senza
  doppioni.
- **«Sessioni di refinement del backlog» (14 ott 2026, piano A: il
  backend)**: design `docs/plans/2026-10-14-backlog-refine-sessions-design.md`,
  invarianti in `docs/invariants/backlog-refine.md`. **ORDINE, alla
  lettera**: (1) **server** — applica la migrazione **0087**
  (`packages/db/drizzle/0087_backlog_refine_sessions.sql`); prima di andare
  avanti verifica che sia applicata e che il server sia healthy:
  `select count(*) from backlog_refine_sessions;` risponde (0), e
  `select pg_get_constraintdef(oid) from pg_constraint where conname =
  'agent_sessions_kind_chk';` contiene `backlog_refine`; (2) **worker e
  caddy**, col worker SENZA lavoro dell'agente in corso: il controllo
  d'inattività di sempre (job, generazioni Docs `running`/`paused`, job di
  backlog) **più le sessioni vive**, in più campioni a distanza di qualche
  minuto, perché l'auto-aggiornamento delle Docs e le chat non compaiono
  nelle tabelle dei job: `select count(*) from agent_sessions where
  cardinality(live_segment_ids) > 0 and heartbeat_at > now() - interval
  '90 seconds';` deve dare 0 in ogni campione.
  Migrazione **0087** additiva, **nessun `ALTER TYPE`**, nessun backfill:
  due tabelle nuove, `backlog_refine_sessions` (una per voce, `UNIQUE` su
  `item_id` e su `agent_session_id`, FK verso `agent_sessions` in
  **CASCADE**; `status` e `closed_reason` sono CHECK) e
  `backlog_item_revisions` (il valore precedente di design, piano o metadati
  a ogni sovrascrittura dell'agente), più il CHECK `agent_sessions_kind_chk`
  ricreato con `backlog_refine`. I motivi nuovi degli input
  (`turn_failed`, `budget_exceeded`) e l'etichetta di segmento `refine` sono
  colonne `text` senza CHECK: bastano gli enum Zod.
  **Rotte nuove** (`requireAuth`, chiunque lavori sul backlog):
  `POST /api/backlog/:id/refine-session` (`{ message? }`, apre o riprende la
  sessione della voce e col messaggio accoda il primo turno; 409
  `item_closed` su una voce convertita o archiviata) e
  `DELETE /api/backlog/:id/refine-session` (204, idempotente). Il dettaglio
  della voce porta `refineSession` (`.nullable().default(null)`), quello di
  una sessione `canClose` (`.default(false)`) e lo stato nuovo `idle`.
  ⚠️ **`POST /api/agent-sessions/:id/messages` non ha più `requireAdmin`
  sulla rotta**: il ruolo si decide nel servizio (`sendAgentMessage`), per
  kind — fuori da `MEMBER_WRITABLE_SESSION_KINDS` (= `backlog_refine`) resta
  da maintainer, con test negativi a due ruoli. Client: gruppo
  `backlogRefine` di `packages/api-client` (`start`, `close`); la UI arriva
  col piano B.
  **Env nuove del worker, tutte con default** (nel compose come
  `${VAR:-default}`, vuote in `.env.example`): `BACKLOG_REFINE_MAX_CONCURRENT`
  (2, turni contemporanei d'istanza; gli altri restano `queued`),
  `BACKLOG_REFINE_IDLE_MINUTES` (30, poi la sessione si chiude per
  inattività e si riprende scrivendo), `BACKLOG_REFINE_TURN_TIMEOUT_MS`
  (900000). I turni massimi riusano `BACKLOG_CHAT_TURN_MAX_TURNS`.
  ⚠️ **Le sessioni di refinement richiedono `AGENT_STREAMING` attivo (il
  default, `true` in `apps/worker/src/config.ts`); con lo streaming spento i
  messaggi restano in coda e nessun turno parte**: senza streaming il worker
  non crea né il relay né lo scheduler dei turni, quindi gli input restano
  `pending` e la sessione si mostra `queued` per sempre. Il log d'avvio del
  worker lo dice (`backlog-refine disabilitato (AGENT_STREAMING=false)`).
  Lo stesso succede, fail-open, se il ponte su loopback del worker non parte
  (riga `ponte del refinement non avviato` nel log, e nel log d'avvio
  `backlog-refine disabilitato (ponte non avviato)`; il resto del worker
  gira): dopo il deploy, controlla che il log d'avvio dica
  `backlog-refine max …`.
  **Golden**: scenario nuovo **`refine`** (3 lanci, col plugin
  `superpowers`: una chiamata a `Skill` in errore è rossa, e almeno 1 run su
  3 deve esercitarla, altrimenti il lotto è inconcludente e si ri-lancia), da
  rilanciare anche quando cambia `apps/worker/src/backlog/refine/` o
  `apps/worker/src/refine-mcp/`. Il contratto del plugin base ha una riga in
  più (`apps/worker/plugins/stubwise-base/hooks/session-start.sh`): rilanciare
  anche gli scenari di sempre.
  **Post-merge**: mergiare la PR di versioning Changesets che pubblica
  `@stubwise/shared` in **minor** (`.changeset/shared-backlog-refine-sessions.md`).
  **Limiti noti**: (1) il costo dei turni di refinement **non entra nel
  budget mensile** (`monthlyCostUsd`): i run di backlog non scrivono
  `agent_runs`. Il budget sforato FERMA i turni il cui messaggio è di un
  non admin (`undelivered`/`budget_exceeded`; un admin passa), ma non li conta.
  (2) **Retention**: `pruneAgentSessions` (14 giorni sull'ultima attività)
  cancella la sessione e, in cascata, la riga di `backlog_refine_sessions`
  col `cli_session_id`: un «riprendi» successivo riparte vuoto, col prompt
  d'avvio (design §5.5, accettato). Design e piano restano sulla voce.
  **Rollback — il server NON è innocuo**: (1) **server vecchio**: risponde
  **500 sull'INTERO `GET /api/agent-sessions`** appena incontra una riga
  `backlog_refine` (la risposta passa dallo schema Zod con l'enum CHIUSO dei
  kind: stessa famiglia di `project.pulse` in fase 2). **Prima di
  scendere**: `delete from agent_sessions where kind = 'backlog_refine';`
  (eventi, input e righe `backlog_refine_sessions` vanno in cascata; design,
  piano e revisioni restano sulla voce). Il caddy scende **insieme** al
  server; nell'app il bottone sparisce da solo (la rotta d'avvio è un 404
  senza `code`: `isAgentSessionsUnavailable`). Senza `requireAdmin` sulla
  rotta il server nuovo è l'unico a far scrivere un member: scendendo, torna
  admin-only. (2) **worker vecchio**: il relay vecchio marca `undelivered`
  (`session_not_live`) gli input delle sessioni di refinement — rumoroso ma
  innocuo. **Prima di scendere** conviene chiuderle: `update
  backlog_refine_sessions set status='closed', closed_reason='user',
  closed_at=now() where status='active';`. Le tabelle sopravvivono a tutto e
  il migratore ignora la 0087 già applicata.
- **«Daily report su Haiku» (15 ott 2026)**: solo `worker` (nessuna
  migrazione, nessun cambio di server o caddy). Il daily report lancia UN run
  `claude` per commit più i riassunti: il 14/10 Audin AI (142 commit) e Novex
  Labs (69) hanno fatto 213 run Sonnet, ~15 $ equivalenti. Il modello ora è
  `DAILY_REPORT_MODEL`, default `haiku`, e non segue più `PR_REVIEW_MODEL`.
  Env nuova (con default, in compose): `DAILY_REPORT_MODEL`. Rebuild del
  worker col controllo d'inattività di sempre. **Rollback**: innocuo
  (`DAILY_REPORT_MODEL=sonnet` nel `.env`, oppure l'immagine precedente).
  Nota: la stessa indagine ha trovato la causa del consumo dell'abbonamento —
  gli **aggiornamenti automatici dei Docs** (tetti a 100000 in compose, diff
  bloccato sul commit vecchio, limite dell'account non riconosciuto) — e
  `doc_auto_update` è stato spento su tutti i progetti il 15 ott 2026 alle
  16:41, in attesa del ridisegno della pipeline. NON riaccenderlo prima.
- **«Quota degli account» (15 ott 2026)**: `server`, poi `worker`, poi
  `caddy`. Ogni run `claude` del worker sceglie l'account in UN posto
  (`apps/worker/src/providers/select.ts`): l'account del progetto è
  **preferito** (non più rigido), poi gli abbonamenti in ordine; un account
  «al limite» (`ai_providers.limited_until`) non è scelto da nessun lavoro.
  **Ordine**: (1) `server` — migrazione **0088** (`0088_provider_quota`,
  additiva: colonne `ai_providers.limited_until` e
  `projects.ai_provider_exclusive`; `doc_generations.pinned_provider_id`
  esiste dalla 0030/0032, cambia solo che ora si scrive soltanto per i
  progetti con «solo questo»), aspetta healthy e migrazione
  applicata; (2) `worker`, col controllo d'inattività di sempre; (3)
  `caddy`, per i testi della form web («solo questo») e per la guida utente
  (`apps/docs`, sezione «Failover» di `claude-setup.md`). **A4 (failover di
  fix e correzione) non va MAI in produzione senza A6 (la ripresa che legge
  `limited_until`)**: stanno nello stesso deploy del worker, mai separati.
  Env nuove (con default, in compose): `BACKGROUND_WEEKLY_THRESHOLD`
  (default 90, 1–100) e `DOCS_BACKGROUND_PAUSE_MAX_HOURS` (default 6, intero
  ≥ 1: dopo quante ore una generazione Docs ferma per la soglia riparte come
  interattiva). (A4 = failover di fix e correzione, A6 = la ripresa
  che legge `limited_until`.)
  **Cambi di comportamento da sapere prima del deploy**:
  - Il provider fissato su un progetto passa da **rigido a preferito**: chi
    vuole il comportamento di prima accende «solo questo» sul progetto
    (`ai_provider_exclusive`, vale solo con un provider valorizzato; il
    server lo azzera se il provider viene tolto o cancellato).
  - **La chiave API non si usa MAI nel passaggio automatico finché c'è
    almeno un abbonamento abilitato, nemmeno con tutti gli abbonamenti al
    limite** (decisione D3, il conteggio è fatto prima dei filtri). Oggi in
    produzione la chiave è in catena in posizione 4, come ultimo ripiego:
    dopo il deploy un lavoro aspetta il reset invece di spendere a consumo.
    Resta usata se è il provider esplicito del progetto, o se l'istanza non
    ha nessun abbonamento abilitato (self-hosted con sola chiave).
  - La generazione Docs **completa** e il brief settimanale sono lavori di
    sfondo: non scelgono un abbonamento con lettura settimanale fresca
    (≤ 15 minuti) ≥ `BACKGROUND_WEEKLY_THRESHOLD`; una generazione senza
    margine va `paused` e riprende.
    ⚠️ **Una pausa per la soglia dura al più circa
    `DOCS_BACKGROUND_PAUSE_MAX_HOURS` ore** (env nuova, default 6, intero
    ≥ 1; follow-up F2a): oltre, il resume poller la riprende come lavoro
    **interattivo** (account fino al limite vero) e lo resta fino alla fine
    (`doc_generations.stats.interactiveSince`). Prima di F2a durava fino al
    reset settimanale (giorni). Finché è in pausa la generazione resta
    `paused` con il worktree registrato in memoria, quindi **blocca i
    riavvii del worker** (vedi «Worker fail-on-restart» in CLAUDE.md) —
    ora per qualche ora, non per giorni. L'admin «Riprendi ora» riprende una
    generazione come lavoro di SFONDO: può rimettersi in pausa per la soglia
    e scalare a interattiva N ore dopo la NUOVA pausa (caso peggiore ~2N ore
    dalla prima); una generazione che porta già `interactiveSince` resta
    interattiva anche dopo «Riprendi ora»; resta ferma oltre le N ore solo se
    anche gli account fino al limite vero sono esauriti, come una pausa per
    il limite (che F2a non tocca). Si riconosce dalla reason:
    `select id, pause_reason, paused_at from doc_generations where
    status='paused';` — `background_threshold` è la soglia,
    `provider_limit` il limite vero (F2b: codici stabili; una generazione in
    pausa da prima del deploy può ancora portare la frase storica,
    «soglia del limite settimanale (lavoro di sfondo)…» per la soglia,
    «limite di rate/usage…» per il limite, e il poller le legge entrambe).
    **Cambio visibile per chi consuma il webhook generico**: il `reason` del
    payload `generic` di `docs.limit_paused` porta da F2b un codice stabile
    (`provider_limit` / `background_threshold`) al posto della frase in
    italiano, anche per gli eventi pubblicati prima del deploy (l'export li
    mappa). Chi filtra o legge quella frase va aggiornato. Rollback del worker sotto F2b:
    innocuo, il worker vecchio legge `background_threshold` come «limite»
    (non scala a interattivo dopo le N ore, come prima di F2a). Se un deploy non
    può aspettare, falla fallire a mano: `update doc_generations set
    status='failed', error='paused over background threshold, failed before
    worker deploy' where id=...;` (il lavoro della generazione è perso). Le generazioni Docs **già in corso** con
    un pin al momento del deploy restano rigide fino alla fine;
    `pinned_provider_id` si scrive solo per i progetti con «solo questo».
  - «Nessun account disponibile» non fallisce il lavoro: la coda rimette
    l'elemento in attesa restituendo il tentativo. Eccezioni: il deep dive
    senza account fallisce senza i 3 tentativi di prima; la review senza
    account prima dell'avvio si riaccoda col cooldown di 30′, senza riga
    `failed`; il daily report resta `queued` (anche in un giorno senza
    commit).
  - Fase **product** dei Docs: è **interattiva** (usa gli account fino al
    limite vero, non la soglia del 90% settimanale dello sfondo, che vale per
    il resto della generazione); al limite cambia account; se non ce n'è
    nessuno viene saltata e il salto sta in
    `doc_generations.stats.productSkipped` (visibile da API, non ancora
    nella UI web) — la generazione finisce comunque `succeeded`.
    L'orientamento invece, al limite, tiene il trigger invece di cambiare
    account (un run brief+orient sprecato).
  - Lo stato «al limite» dell'**auth storica** (nessun provider abilitato)
    è IN MEMORIA: un riavvio del worker lo perde, costo al più un run in più.
  - `auto-update.ts` risolve ancora il provider alla vecchia maniera (si
    ferma al primo limite): eccezione dichiarata finché il Piano B non la
    toglie (`doc_auto_update` resta spento, vedi la voce precedente)
    (tolto nello stesso rilascio, vedi «Giro notturno»).
  **Rollback**: innocuo per il server (colonne additive, il migratore ignora
  la 0088 già applicata). Il worker vecchio torna al provider rigido e alla
  chiave API in catena, ignorando `limited_until`. Un worker più
  vecchio ignora anche `doc_generations.stats.interactiveSince` (innocuo: il
  riavvio del rollback fa comunque fallire le generazioni `paused`/`running`).
  Il rilascio esce insieme a «Giro notturno» (sotto): per l'ordine dei
  passi, compreso lo spegnimento dei daily report prima del worker, vale
  quella voce.
- **«Giro notturno» (16 ott 2026, piano B)**: `server` (0089 e 0090), poi
  `worker`, poi `caddy`. Esce nello **stesso rilascio** della voce «Quota
  degli account» qui sopra (piano A, stesso branch): le due voci si leggono
  insieme e non si separano. Il giro notturno sceglie l'account con
  `select.ts` del piano A, quindi A4+A6 vanno comunque insieme nello stesso
  worker, e il piano B non può andare in produzione senza il piano A. **Un
  solo avvio del server** applica 0088, 0089 e 0090 nello stesso batch: è
  lecito perché la 0090 (`ALTER TYPE notification_kind ADD VALUE
  'docs.nightly_attention'`, da sola) non usa il valore in nessuna
  migrazione — lo usa solo il worker, a runtime. Cosa cambia: un giro a
  `NIGHTLY_START` (default `02:00`, ora di Roma) riassume ogni commit nuovo
  una volta sola (Haiku, `commit_summaries`), accoda i daily report del
  giorno UTC chiuso (li scrive il poller di sempre, dai riassunti), poi per
  i progetti con **«Docs aggiornati ogni notte»** (la colonna
  `doc_auto_update` di sempre, significato nuovo) scrive la nota di
  rilascio e aggiorna/crea le pagine dei Docs, a turno fra i repository,
  fermandosi alla quota e riprendendo dalla coda (`nightly_items`). **Il
  webhook push NON accoda più lavoro Docs** (restano recount dei report e
  build del grafo); `auto-update.ts`/`auto-update-poller.ts` sono rimossi.
  La tabella `doc_auto_update_jobs` RESTA (la sua rimozione è una migrazione
  a parte, dopo che il giro notturno è in produzione): le righe che ci sono
  non le legge più nessuno.
  **Primo deploy con i daily report SPENTI** (decisione del maintainer, 16
  ott 2026). La fase 1 gira se almeno uno dei due interruttori («Daily
  report», «Docs aggiornati ogni notte») è acceso, e il primo giro NON
  aspetta la notte: un worker che si avvia dopo `NIGHTLY_START` senza nessun
  elemento con la notte di oggi parte SUBITO, al primo tick
  (`initialSchedulerState`, `nightly/orchestrator.ts`). Con un daily report
  acceso, il primo avvio del worker dopo `NIGHTLY_START` riassumerebbe in un
  colpo solo fino a `COMMIT_SUMMARY_WINDOW_DAYS` (30) giorni di commit di
  ogni repository di quei progetti (il 14/10 Audin AI ne ha fatti 142 in un
  giorno: migliaia di run Haiku sull'abbonamento, frenati solo dalla soglia
  del 90%). Per questo il worker nuovo parte quando NESSUN progetto ha un
  interruttore acceso: il giro non trova niente da fare. I «Docs aggiornati
  ogni notte» sono già spenti dal 15 ott (`doc_auto_update`); i daily report
  si spengono nel passo 3 e si riaccendono a mano nel passo 5. La finestra
  resta 30 (si può abbassare con `COMMIT_SUMMARY_WINDOW_DAYS` e un worker
  ricreato, ma non fa parte della procedura).
  **Ordine** (tutti i comandi dalla radice `/opt/stubwise`, `psql` dentro
  `postgres` come nelle altre voci):
  1. **Salva l'elenco** dei progetti col daily report acceso — è l'elenco da
     riaccendere, e dopo il passo 3 non lo si ricostruisce più:
     `docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d
     "$POSTGRES_DB" -c "select id, name from projects where
     daily_report_enabled = true order by name"' | tee
     ~/daily-report-enabled-2026-10-16.txt`. Verifica che il file non sia
     vuoto (se lo è, i passi 3 e 5 non servono).
  2. **`server`**: `docker compose up -d --build server`, aspetta healthy.
     Applica 0088, 0089 e 0090 in un solo avvio (lecito: la 0090,
     `ALTER TYPE notification_kind ADD VALUE 'docs.nightly_attention'` da
     sola, non usa il valore in nessuna migrazione, lo usa solo il worker a
     runtime). **Verifica** (stesso wrapper `psql` del passo 1):
     - `docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d
       "$POSTGRES_DB" -tAc "select max(created_at) from
       drizzle.__drizzle_migrations"'` deve stampare `1792195200000` (il
       `when` della 0090 in `_journal.json`);
     - 0088: `docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER"
       -d "$POSTGRES_DB" -tAc "select count(*) from
       information_schema.columns where table_schema = '"'"'public'"'"' and
       table_name = '"'"'projects'"'"' and column_name =
       '"'"'ai_provider_exclusive'"'"'"'` = 1;
     - 0089: stesso wrapper, `select count(*) from
       information_schema.tables where table_schema = 'public' and
       table_name in ('commit_summaries','nightly_items',
       'doc_page_pending_commits')` = 3;
     - 0090: stesso wrapper, `select count(*) from pg_enum e join pg_type t
       on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace
       where n.nspname = 'public' and t.typname = 'notification_kind' and
       e.enumlabel = 'docs.nightly_attention'` = 1.
     (Dentro `sh -c '...'` gli apici della query vanno scritti `'"'"'`, o
     più semplice: apri `docker compose exec postgres sh -c 'psql -U
     "$POSTGRES_USER" -d "$POSTGRES_DB"'` e incolla le query a mano.) Il
     server nuovo non accoda più lavoro Docs al push, quindi spegnere i
     daily report al passo 3 non ha controindicazioni.
  3. **Spegni i daily report**: `docker compose exec postgres sh -c 'psql -U
     "$POSTGRES_USER" -d "$POSTGRES_DB" -c "update projects set
     daily_report_enabled = false where daily_report_enabled = true"'`
     (deve riportare tanti `UPDATE n` quante le righe salvate al passo 1).
     Verifica: `select count(*) from projects where daily_report_enabled or
     doc_auto_update;` = 0. Il vecchio worker, ancora in esecuzione fino al
     passo 4, non genera più report per quei progetti: è voluto.
  4. **`worker` e `caddy`, col worker FERMO prima della ricostruzione.**
     Sequenza esatta: (a) controlli d'inattività, tutti a 0 / vuoti, in più
     campioni a distanza di qualche minuto: `select id from doc_generations
     where status in ('running','paused');` vuoto; job e job di backlog
     fermi; `select count(*) from agent_sessions where
     cardinality(live_segment_ids) > 0 and heartbeat_at > now() - interval
     '90 seconds';` = 0; `select count(*) from activity_reports where
     status = 'running';` = 0; `select count(*) from nightly_items where
     status = 'pending' and claimed_at > now() - interval '60 minutes';` =
     0. (b) Passati i controlli: `docker compose stop worker`. (c) Solo ora
     `docker compose up -d --build worker caddy` (il worker si ricrea per
     ultimo, già con i daily report spenti: il giro che parte al primo tick
     non trova progetti con un interruttore acceso e non fa niente).
     Controlla con `docker compose logs worker --since 10m`.
  5. **Riaccendere è MANUALE, un progetto alla volta**, dall'elenco salvato
     al passo 1: dalla UI (Progetto → Impostazioni → «Daily report») oppure
     `update projects set daily_report_enabled = true where id = '<id>';`.
     Il cancello del golden (sotto) si applica SOLO a «Docs aggiornati ogni
     notte» (`doc_auto_update`), non al daily report: i daily report si
     possono riaccendere SUBITO dopo il passo 4, un progetto alla volta, e
     senza aspettare il golden. Non in blocco: la prima notte utile di un
     progetto riassume fino a 30 giorni dei suoi commit SU TUTTI I RAMI, e
     per questo si parte dai progetti PICCOLI e non se ne riaccende un altro
     prima di aver letto il costo del precedente.
  Il caddy serve l'avviso «il codice è cambiato dopo questa pagina», i testi
  del toggle e la card `docs.nightly_attention` sul web, e la guida utente
  (`apps/docs`, «Nightly updates» in `autogenerated.md`, variabili in
  `configuration.md`, la landing). L'app mobile non va ricompilata:
  `staleSince` nasce `.nullable().default(null)` e il kind nuovo passa da
  `readerSchema`. Env nuove (con default, in compose): `NIGHTLY_START`
  (`02:00`), `NIGHTLY_ALERT_RUNS` (50), `COMMIT_SUMMARY_WINDOW_DAYS` (30),
  `COMMIT_DIFF_MAX_CHARS` (20000), `COMMIT_SUMMARY_MODEL` (`haiku`),
  `RELEASE_NOTES_MODEL` (`sonnet`), `DOCS_NIGHTLY_MODEL` (`sonnet`). Env
  TOLTE: `DOCS_AUTOUPDATE_POLL_SECONDS`, `DOCS_AUTOUPDATE_MAX_PAGES`,
  `DOCS_AUTOUPDATE_MAX_NEW_PAGES` (e i loro 100000 in compose): se sono
  ancora in `/opt/stubwise/.env` il worker le ignora, si possono togliere.
  ⛔ **CANCELLO DEL ROLLOUT, senza eccezioni: NESSUN progetto riceve
  «Docs aggiornati ogni notte» acceso finché `golden:nightly` (la sonda
  dell'allowlist per file) non è VERDE sul CLI pinnato 2.1.287.** L'allowlist
  per file è il confine di sicurezza della fase delle pagine (l'agente legge
  SOLO i file del payload) e al merge non è mai stata misurata su quella
  versione del CLI: finché il golden non la misura, non si accende nulla —
  nemmeno «per provare» su un progetto piccolo. Il cancello copre «Docs aggiornati
  ogni notte» (`doc_auto_update`), NON il daily report (riassunti e report non
  leggono file con l'agente): quello si riaccende col passo 5.
  **Rollout** (dopo il deploy, un progetto alla volta): (a) il golden
  `pnpm --filter @stubwise/worker golden:nightly -- --claude <CLI 2.1.287>`
  da un checkout con Docker (`apps/worker/scripts/golden/README.md`, «Il
  golden `nightly`»): il check dell'**allowlist per file** sul CLI pinnato
  DEVE essere verde prima di accendere le pagine notturne su un progetto
  vero (le regole per file su 2.1.287 non erano mai state misurate); rosso o
  non lanciato = il rollout si ferma qui; (b)
  con la query degli elementi reclamati del passo 4 a 0, accendi «Docs aggiornati ogni
  notte» su un progetto PICCOLO e lancia il giro a mano sul suo repository:
  `docker compose exec worker node dist/nightly/once.js --repository <id>`
  (in locale `pnpm --filter @stubwise/worker nightly:once -- --repository
  <id>`, dopo il build). Stampa il `NightResult`, il costo per modello di
  OGNI run e i riassunti scritti. È un processo a parte dal worker, col suo
  serializer: lancialo quando su quel progetto non gira nient'altro (fix,
  generazione Docs, review) e mai durante il giro delle 02:00; lancialo
  **dopo** `NIGHTLY_START` (gli elementi che scrive portano la notte di
  oggi, e prima delle 02:00 un worker riavviato dopo le 02:00 crederebbe la
  notte già partita) e sul **primo** repository del progetto (il giro
  accoda lì il daily report del progetto; lanciato su un altro, l'elemento
  finisce su quello). ⚠️ **La prima notte di un progetto
  costa in proporzione ai commit dal segnalibro** della sua generazione
  corrente, non alla finestra dei riassunti: i commit fuori finestra li
  accoda `planDocs` (un run Haiku ciascuno). Per un progetto che aveva il
  vecchio aggiornamento acceso fino al 15 ott il salto è piccolo, per uno mai
  acceso possono essere mesi: controllalo PRIMA di accendere con `select
  r.name, g.commit_sha from repositories r join doc_generations g on g.id =
  r.current_doc_generation_id where r.project_id = '<id>';` (e
  `git rev-list --count <commit_sha>..origin/<default>` sul mirror); (c) letto il
  costo reale, accendi gli altri progetti: da lì li prende il giro delle
  02:00.
  **Rollback** (invariato dall'ordine nuovo; in più, se avevi spento i daily
  report al passo 3 e scendi col worker, riaccendili dall'elenco salvato: il
  worker vecchio li genera col poller di sempre): (1) il kind nuovo rende **NON sicuro** scendere col server
  finché ne esistono righe (500 su `/api/inbox`): **prima** `delete from
  notifications where kind = 'docs.nightly_attention';`. (2) Il worker
  vecchio riprende l'aggiornamento dei Docs a ogni push e il server vecchio
  torna ad accodarlo, ma solo coi progetti a interruttore acceso: **spegni
  «Docs aggiornati ogni notte» su tutti i progetti prima di scendere** (era
  la condizione del 15 ott, e il vecchio aggiornamento è quello che
  consumava l'abbonamento) e svuota la sua coda (`delete from
  doc_auto_update_jobs;`, è solo un debounce). (3) Il caddy scende insieme
  al server. (4) Le tabelle nuove restano (il migratore ignora 0089/0090 già
  applicate) e il server vecchio non le legge; il valore d'enum non si
  toglie. Scendere col solo worker (server nuovo) lascia i Docs fermi
  finché il worker nuovo non torna: il server nuovo non accoda più nulla.
- **«Backlog solo sessioni» (19 ott 2026)**: piano
  `docs/plans/2026-10-19-backlog-solo-sessioni.md`. Su una voce di backlog
  resta UNA strada, la **sessione di refinement**: tolti ovunque (server
  compreso) la chat della voce in modalità DOCS (`POST /api/backlog/:id/chat`),
  la modalità CODE / sessione di analisi (rotte `code-session`, job
  `chat_turn`), le domande a bottoni del backlog, il **deep dive** (job
  `deep_dive`) e «Aggiorna documento» (`POST /:id/refresh-document`).
  `hasAnalysis` sparisce dal payload del polso (`project.pulse`: notifiche,
  webhook, MCP). Una voce passa da `new` a `refining` da sola al **primo
  messaggio** di una sessione di refinement. Pagina web della voce a due
  colonne (documento | card della sessione e stato). Nessuna compatibilità
  con app vecchie (decisione del maintainer: l'app non è sugli store).
  ⚠️ **Migrazione 0091 IRREVERSIBILE**
  (`packages/db/drizzle/0091_backlog_solo_sessioni.sql`): cancella i job
  `deep_dive`/`chat_turn` (anche `queued`/`running`), azzera il segmento
  attivo delle sessioni rimaste su quelle etichette, marca `undelivered`
  gli interventi `pending` delle sessioni `backlog_item` (non più
  interattive), **DROPpa** `backlog_questions`, `backlog_code_sessions`,
  `backlog_chat_messages` e il tipo `backlog_code_session_status`, e
  **ricrea** `backlog_job_kind` coi soli `intake`, `estimate` (rename del
  vecchio, `ALTER COLUMN … USING kind::text::backlog_job_kind`, drop). Lo
  storico delle chat, delle sessioni di analisi e delle domande è perso:
  **backup del DB PRIMA del deploy**, è l'unico modo per riaverlo.
  **Prima del deploy** (controllo d'inattività, in più campioni a distanza
  di qualche minuto): nessun job di backlog dismesso in volo — `select id,
  kind, status from backlog_jobs where kind::text in ('deep_dive',
  'chat_turn') and status in ('queued','running');` vuoto (la 0091 li
  cancellerebbe comunque: è lavoro perso, non un errore) —, nessuna
  sessione di refinement viva — `select count(*) from backlog_refine_sessions
  where status = 'active';` e `select count(*) from agent_sessions where
  cardinality(live_segment_ids) > 0 and heartbeat_at > now() - interval
  '90 seconds';` a 0 —, più il controllo di sempre del worker (job,
  generazioni Docs `running`/`paused`, elementi del giro notturno reclamati,
  vedi «Giro notturno»).
  **ORDINE**: (1) **backup**; (2) **`server`** — applica la 0091 all'avvio;
  aspetta healthy e verifica: `select count(*) from information_schema.tables
  where table_schema = 'public' and table_name in ('backlog_questions',
  'backlog_code_sessions', 'backlog_chat_messages');` = 0, e `select
  enum_range(null::backlog_job_kind);` = `{intake,estimate}`; (3)
  **`worker`** (col controllo d'inattività qui sopra); (4) **`caddy`** (SPA
  e guida); (5) l'**app mobile** la reinstalla il maintainer dalla build
  nuova (build manuale, `apps/mobile/README.md`): l'app vecchia chiama
  rotte che non esistono più.
  **Env**: TOLTE `BACKLOG_CHAT_TURN_POLL_SECONDS`,
  `BACKLOG_CHAT_SESSION_TTL_MINUTES`, `BACKLOG_CHAT_TURN_TIMEOUT_MS` (se
  restano in `/opt/stubwise/.env` il worker le ignora: toglile).
  **RINOMINATA** `BACKLOG_CHAT_TURN_MAX_TURNS` → `BACKLOG_REFINE_MAX_TURNS`
  (default 15, turni massimi di un turno di refinement): il worker legge
  ancora il nome vecchio come ripiego, con un avviso nel log, e il compose
  lo risolve già lui (`${BACKLOG_REFINE_MAX_TURNS:-${BACKLOG_CHAT_TURN_MAX_TURNS:-15}}`);
  rinominala comunque nel `.env`.
  **Correzioni nello stesso rilascio** (stesso branch): l'intake non scambia
  più il titolo segnaposto dell'app (i primi 300 caratteri del testo) per
  una richiesta troncata (worker); la voce catturata dall'app compare in
  lista quando l'intake finisce, senza riaprire l'app (l'app segue il job
  con `GET /api/backlog/jobs/:jobId`); nella sessione dell'agente
  nell'app: riquadro della voce compatto con foglio di dettaglio, markdown
  anche dal vivo (testo semplice solo oltre `LONG_TEXT_CHARS`), autoscroll
  che si ferma quando non sei in fondo, con «nuovi messaggi» sul bottone ↓.
  **Golden**: tolto lo scenario `refine-read-plan` (esisteva solo per chat
  CODE e deep dive); `refine`, `refine-read` e `refine-read-bash` restano.
  **Post-merge**: mergiare la PR di versioning Changesets
  (`@stubwise/shared` in **major**, export rimossi; `@stubwise/mcp` e
  `@stubwise/claude-plugin` in patch).
  **Rollback — dopo la 0091 scendere d'immagine NON è sicuro**, né per il
  server né per il worker: le immagini vecchie interrogano le tabelle
  DROPpate (dettaglio della voce, rotte della chat e delle domande, poller
  dei turni di chat) e conoscono un `backlog_job_kind` che non ha più
  `deep_dive`/`chat_turn`. Il migratore non torna indietro. L'unico
  rollback completo è **ripristinare il backup** preso prima del deploy
  (perdendo quanto scritto dopo) e poi scendere con server, worker e caddy
  **insieme**. Per un difetto dopo il deploy, si corregge in avanti.
- **«MCP per i collaboratori» (20 ott 2026)**: piano
  `docs/plans/2026-10-19-mcp-collaboratori-design.md`. Migrazioni **0092**
  (`tickets.requested_by_user_id`, tabella `backlog_item_requesters`) e
  **0093** (valore `request.created` di `notification_kind`, DA SOLO nella sua
  migrazione: non si usa nello stesso batch).
  **ORDINE**: (1) **`server`** — applica 0092 e 0093 all'avvio; aspetta
  healthy e migrazioni applicate (`select enum_range(null::notification_kind)`
  contiene `request.created`); (2) **`worker`** (pubblica le card delle
  richieste di backlog; solito controllo d'inattività, niente riavvii con
  lavoro dell'agente in corso) **SUBITO dopo il server**: da questo rilascio
  `POST /api/backlog` mette SEMPRE `requestedByUserId` nel payload del job
  di intake, e lo schema del payload manuale del worker VECCHIO è `.strict()`
  — lo rifiuta con `MalformedBacklogPayloadError` e il job fallisce in modo
  PERMANENTE (nessun retry: la richiesta è persa e va riaperta a mano). Fra
  i due rebuild non deve nascere nessuna voce di backlog (nessuno che apra
  richieste dalla web, dall'app o dal MCP); controllo dopo:
  `select id, error from backlog_jobs where status = 'failed' and error like
  '%payload intake non valido%' and created_at > now() - interval '1 hour';`
  deve essere vuoto; (3) **`caddy`** (SPA: Impostazioni → Claude
  Code, e guida). **Env**: nessuna nuova; il worker usa `PUBLIC_URL`, già
  nel compose, per il link alla voce di backlog nella card (vuoto = solo il
  path).
  **App mobile**: la reinstalla il maintainer dalla build nuova (build
  manuale, `apps/mobile/README.md`): mostra il nuovo tipo di card.
  **Post-merge**: `@stubwise/mcp` e `@stubwise/claude-plugin` (minor) escono
  mergiando la PR di versioning Changesets; poi i collaboratori installano
  dalla sezione web «Claude Code».
  **Rollback**: la 0092 è additiva e le colonne nuove sono ignorate dalle
  immagini vecchie. Ma un `notification_kind` nuovo rende **NON sicuro
  scendere d'immagine sul server finché esistono righe `request.created`**
  (500 su `/api/inbox`): prima `select count(*) from notifications where
  kind = 'request.created';` e, se > 0, cancellale (o correggi in avanti).
  Il caddy scende insieme al server, e **il worker NON scende mai da solo**:
  scende INSIEME al server (stessa finestra, nessuna voce di backlog creata
  in mezzo) — un worker vecchio dietro un server nuovo fallisce in modo
  permanente ogni intake, per la stessa ragione dell'ordine di salita.
- **«Aggiornamento automatico del plugin» (20 ott 2026)**: nessuna
  migrazione, nessuna env. **Rebuild**: solo **`caddy`** (SPA: in
  Impostazioni → Claude Code il comando ora lancia `marketplace add`,
  `plugin install` e per ultimo `setup`; e guida). **Post-merge**: mergiare
  la PR di versioning Changesets e **verificare SUBITO la pubblicazione**:
  `npm view @stubwise/mcp version` deve dire la versione nuova (0.10.0). Il
  plugin nuovo fissa `@stubwise/mcp@0.10.0` e i client con l'aggiornamento
  automatico lo prendono da `main` appena mergiato: se `changeset publish` è
  fallito, `npx` dà 404 e il server MCP non parte per nessuno di loro —
  rilancia subito il workflow Release o reverta il commit di versioning. Da
  qui `@stubwise/mcp` e
  `@stubwise/claude-plugin` sono nel gruppo `fixed` ed escono con la STESSA
  versione (il plugin salta da 0.2.0 a 0.10.0, insieme all'MCP), e il
  `.mcp.json` del plugin fissa `@stubwise/mcp@<versione>`. `setup` accende
  `autoUpdate: true` sulla voce `extraKnownMarketplaces.stubwise` delle
  impostazioni utente di Claude Code. **Chi ha già il plugin** (installato
  prima di questo rilascio) ha l'aggiornamento automatico SPENTO: rigenera il
  comando dalla pagina web e lo rilancia UNA volta (rilanciarlo è sicuro:
  `marketplace add` e `plugin install` già fatti escono con 0; ma ogni
  comando generato crea un token «Claude Code» nuovo, e quello vecchio va
  revocato in Impostazioni → Token di accesso). Nota: un
  `claude plugin marketplace add` rilanciato da solo riscrive la voce e
  toglie `autoUpdate` (CLI 2.1.304): il comando completo lo riaccende alla
  fine. **Rollback**: caddy indietro senza conseguenze (torna il comando
  vecchio); le versioni npm già pubblicate non si ritirano, si corregge in
  avanti.

- **«Rilascio senza PR di versioning» (20 ott 2026)**: solo CI, nessun
  servizio da ribuildare, nessuna migrazione, nessuna env. Il workflow
  Release non apre più la PR «Version Packages»: parte con `workflow_run`
  quando la CI del push su `main` è verde, versiona, pubblica su npm e
  **poi** pusha su `main` il commit di versione con i tag (se la
  pubblicazione fallisce non pusha nulla). La CI delle PR è divisa in job
  paralleli (check, plan, un gruppo di test per macchina) con le stesse due
  reti di sicurezza.
  **Prerequisito**: `main` ha il ruleset «protect-main» (PR obbligatoria,
  niente force-push né cancellazione). GitHub Actions non può stare fra i
  suoi `bypass_actors` su un repo personale (API: 422 «must be part of the
  ruleset source or owner organization»), quindi il push del commit di
  versione lo fa una **deploy key** dedicata: secret `RELEASE_DEPLOY_KEY`,
  deploy key con scrittura «Release (push del commit di versione)», e
  «Deploy keys» aggiunto ai bypass di protect-main (fatto il 20 ott 2026,
  accanto al bypass admin). Release verifica il secret PRIMA di pubblicare.
  Se il push venisse comunque rifiutato (GH013) il workflow fallisce con un
  `::error::` che lo dice: le versioni sono già su npm, il commit di
  versione resta sul branch `release/versione-<sha>` da cui aprire una PR, e
  i tag della pubblicazione (elencati nel log) vanno ricreati a mano.
  Revoca: togliere la deploy key (Settings → Deploy keys) e la voce «Deploy
  keys» dai bypass del ruleset.
  **Ordine del rilascio**: (1) la PR di versioning del vecchio flusso
  (#113) è mergiata PRIMA di questa, col flusso vecchio, e pubblica
  `@stubwise/mcp@0.10.0`: verificare `npm view @stubwise/mcp version` =
  0.10.0; (2) poi si mergia questa PR, ribasata su `main` dopo la #113;
  (3) il primo Release nuovo (alla CI verde del merge) deve essere un
  **no-op**: nel log del passo «Cosa c'è da fare» devono comparire
  «Changeset pendenti: nessuno» e «Non ancora su npm: nessuno», e i passi
  successivi saltati; (4) cancellare il branch remoto
  `changeset-release/main`. **Rollback**: revert dei due workflow (e degli
  script in `.github/scripts/`); le versioni npm già pubblicate non si
  ritirano.

- **«Reset e cambio della password» (21 ott 2026)**: migrazioni **0094**
  (tabella `password_reset_tokens`) e **0095** (colonna
  `personal_access_tokens.kind`, `manual`|`mobile`, testo + CHECK, default
  `manual`, con backfill a `mobile` dei token il cui nome è `Mobile · …`),
  entrambe additive, nessun enum, nessuna env nuova. **Ordine**: prima
  **`server`** (healthy e migrazioni applicate), poi **`caddy`** (Team →
  «Reimposta password», pagina pubblica `/reset-password/<token>`,
  Impostazioni → Account → «Cambia password»). Il worker non c'entra.
  Nessun passo manuale: `PUBLIC_URL` è già configurato, ed è da lì che il
  server compone il link che l'admin copia (vale 24 ore, monouso, nel DB
  solo lo sha256 come per i PAT). Cosa fa: usare il link chiude TUTTE le
  sessioni a cookie dell'utente; il cambio dal profilo chiude le ALTRE (non
  quella corrente), è rifiutato con un PAT (403 `session_required`) e
  annulla un link di reset ancora aperto. **Entrambi revocano i token
  dell'app mobile** (`kind = 'mobile'`, quelli di `/mobile-login`) e ne
  spengono i device push (`pat_revoked`): l'app torna al login e **si
  rientra con la password nuova**. I PAT creati a mano (MCP, Claude Code)
  restano validi. Limite del backfill: un PAT creato A MANO prima del
  rilascio con un nome che inizia per `Mobile · ` viene classificato
  `mobile` (e quindi revocato al prossimo reset); da qui in poi il tipo lo
  scrive solo `/mobile-login`. **Dopo il deploy** controllare cosa ha
  classificato il backfill (ogni riga dovrebbe essere davvero un telefono;
  un PAT manuale finito qui si riporta con `update personal_access_tokens
  set kind = 'manual' where id = '…';`):
  ```sql
  select p.id, p.name, u.email, p.created_at, p.last_used_at
  from personal_access_tokens p join users u on u.id = p.user_id
  where p.kind = 'mobile' order by u.email, p.created_at;
  ```
  Il link di reset si crea solo dalla sessione del browser (un PAT, anche
  di un admin, riceve 403 `session_required`), e i token nel path di
  `/api/auth/password-reset/:token` e `/api/auth/invites/:token` sono
  oscurati (`[redacted]`) nel log delle richieste del server. **Rollback**: caddy scende insieme al server;
  il server vecchio ignora la tabella nuova e la colonna `kind` (che ha un
  default, quindi i suoi insert restano validi: un token mobile emesso dal
  server vecchio nasce però `manual`), quindi scendere d'immagine è sicuro.
  I link emessi restano in tabella senza consumatore: `delete from
  password_reset_tokens where used_at is null;` se si vuole ripulire.

- **«Modelli per operazione e consumi» (21 ott 2026)**: migrazione **0096**
  (`packages/db/drizzle/0096_ai_models_and_usage.sql`): tabella
  `ai_model_settings`; `agent_runs` guadagna `operation` (NOT NULL, backfill
  dalle righe esistenti), `project_id`, `provider_id`, `run_id`,
  `cache_creation_tokens`, `phase` diventa nullable, CHECK sul proprietario
  (al più uno); `instance_settings.worker_model_defaults`. Env invariate:
  `FIX_PLAN_MODEL` e le altre restano come default. **Ordine**: prima
  **`server`** (healthy e migrazione applicata), poi **`worker`**, poi
  **`caddy`** — e fra server e worker c'è un passo SQL obbligato, sotto
  («La finestra fra server e worker»). Rotte nuove (admin): `GET/PATCH /api/settings/models`,
  `GET /api/ai-usage/breakdown`. Precedenza del modello: `ai_model_settings`
  → env del worker → default di codice; vale dal run successivo, senza
  riavvio; la generazione Docs lo fissa all'avvio (`doc_generations.model`).
  **PRIMA del deploy, il budget**: il budget mensile
  (`instance_settings.monthly_budget_usd`) ora conta OGNI consumo AI con un
  costo (Docs, giro notturno, report, backlog...), non più solo i job. Stima
  il consumo del mese corrente delle operazioni nuove e rivedi il budget. La
  query copre SOLO le due che un costo lo salvavano già (generazioni Docs e
  riassunti dei commit): note di rilascio, pagine notturne, daily report, run
  del backlog e brief settimanali prima della 0096 non lasciavano nessun
  costo da nessuna parte, quindi **non si possono stimare**. Il numero qui
  sotto è un pavimento, non una stima: lascia margine nel budget (e
  ricontrolla Utilizzo dopo qualche giorno, quando quei consumi compaiono):
  ```sql
  select
    (select coalesce(sum(cost), 0) from doc_generations
      where created_at >= date_trunc('month', now())) as docs_usd,
    (select coalesce(sum(cost_usd), 0) from commit_summaries
      where created_at >= date_trunc('month', now())) as commit_summaries_usd;
  select monthly_budget_usd from instance_settings;
  ```
  Se la somma — più il margine per ciò che non si vede — si avvicina al
  budget, i job di fix si fermerebbero (`held`) subito dopo il deploy.
  **La finestra fra server e worker**: dalla 0096 applicata al worker nuovo
  in piedi, il worker VECCHIO inserisce in `agent_runs` senza `operation`
  (NOT NULL): l'insert fallisce e viene ingoiato (best-effort). Non è solo
  spesa che manca da Utilizzo e dal budget: il tetto giornaliero della
  classificazione della posta (`countClassifyRunsSince`, che conta le righe
  `phase = 'email_classify'`) non conta più niente, quindi **il tetto per
  casella non scatta**. E la finestra può essere lunga, perché il worker non
  si riavvia con generazioni Docs `running`/`paused`. Quindi: (1) deploy del
  `server`; (2) **SUBITO** dopo che la migrazione è applicata, un default
  provvisorio, così le righe del worker vecchio entrano (etichettate
  `fix_execute`, si rietichettano al passo 4), e annota l'ora come `T0`:
  ```sql
  ALTER TABLE agent_runs ALTER COLUMN operation SET DEFAULT 'fix_execute';
  select now();  -- T0
  ```
  (3) deploy del `worker` **appena** nessuna generazione Docs è
  `running`/`paused` (tieni la finestra più corta che puoi), e quando il
  worker nuovo è in piedi annota `T1` (`select now();`); (4) togli il
  default e rietichetta le righe della finestra dalla `phase`, con lo
  STESSO `CASE` della migrazione 0096 (sulle righe di prima della 0096 è un
  no-op: hanno già quell'etichetta), più il progetto come lo backfilla la
  migrazione:
  ```sql
  ALTER TABLE agent_runs ALTER COLUMN operation DROP DEFAULT;
  BEGIN;
  UPDATE agent_runs SET operation = CASE phase::text
    WHEN 'triage' THEN 'triage'
    WHEN 'review' THEN 'pr_review'
    WHEN 'email_classify' THEN 'mail_classify'
    WHEN 'fix' THEN CASE WHEN model LIKE '%opus%' THEN 'fix_plan' ELSE 'fix_execute' END
  END
  WHERE operation = 'fix_execute' AND phase IS NOT NULL
    AND created_at >= '<T0>' AND created_at < '<T1>';
  UPDATE agent_runs ar SET project_id = t.project_id
    FROM ai_jobs j JOIN tickets t ON t.id = j.ticket_id
    WHERE ar.job_id = j.id AND ar.project_id IS NULL
      AND ar.created_at >= '<T0>' AND ar.created_at < '<T1>';
  UPDATE agent_runs ar SET project_id = r.project_id
    FROM pr_reviews pr JOIN repositories r ON r.id = pr.repository_id
    WHERE ar.pr_review_id = pr.id AND ar.project_id IS NULL
      AND ar.created_at >= '<T0>' AND ar.created_at < '<T1>';
  COMMIT;
  ```
  Una riga del worker NUOVO fra il suo avvio e `T1` con `phase = 'fix'`,
  `operation = 'fix_execute'` e un modello opus verrebbe rietichettata
  `fix_plan`: succede solo se nel frattempo un admin ha messo un opus su
  «esecuzione del fix», quindi non toccare le impostazioni dei modelli
  finché il passo 4 non è fatto. Le righe ingoiate fra la migrazione e il
  passo 2 sono perse (pochi secondi). **Prima del deploy, scenari golden**: il runner è
  cambiato (`TrackingAgentRunner` avvolge ogni run) e NON sono stati lanciati
  in sviluppo: lancia `plan-only`, `execute`, `refine` e `nightly` col CLI
  pinnato (vedi «Scenari golden»). **Worker**: niente riavvio con generazioni
  Docs `running`/`paused` o con il giro notturno in corso (query in
  `CLAUDE.md`). **Dopo il deploy**: in Utilizzo il conteggio «Esecuzioni»/job
  conta run distinti; i job storici precedenti alla 0096 che usarono due
  modelli ora contano 2 (nessun backfill di `run_id`), quindi i conteggi
  storici salgono un poco. **Rollback**: il worker vecchio inserisce in
  `agent_runs` senza `operation` (NOT NULL): l'insert fallisce e viene
  ingoiato (best-effort), quindi nessun crash ma consumi persi — e tetto
  giornaliero della posta spento, come nella finestra del deploy — finché
  si resta giù. Per non perderli è la stessa ricetta della finestra: PRIMA
  di scendere `ALTER TABLE agent_runs ALTER COLUMN operation SET DEFAULT
  'fix_execute';` e annota `T0` (`select now();`); al ritorno, col worker
  nuovo in piedi, annota `T1` e lancia il passo 4 qui sopra (`DROP DEFAULT`
  e rietichettatura con lo stesso `CASE`, nella finestra `[T0, T1)`).
  Senza il passo 4 le righe di triage, review e posta scritte da giù
  resterebbero etichettate `fix_execute`. Il server vecchio legge soltanto
  (`byProject` con inner join sui job): scendere è sicuro. Caddy scende
  insieme al server.

- **«Ruoli e membri di progetto» (22 ott 2026)**: design
  `docs/plans/2026-10-22-permessi-progetto-design.md`, invarianti
  `docs/invariants/permissions.md`. Migrazioni **0097**
  (`packages/db/drizzle/0097_roles_and_members.sql`: tabelle `roles` coi
  sette preset, `project_members`, `invite_projects`; colonne
  `users.instance_role_id` NOT NULL e `invites.instance_role_id`; la
  **conversione** — ogni `admin` → ruolo d'istanza `Admin`, ogni `member` →
  `User` + membro di **tutti** i progetti esistenti con `Legacy Member`, gli
  inviti pendenti → `User` senza progetti; i **trigger** `users_role_derived`
  — `users.role` diventa DERIVATA dal ruolo d'istanza, sincronizzata nei due
  versi per gli scrittori vecchi —, `roles_sync_users` e
  `project_members_role_scope`) e **0098** (`ALTER TYPE notification_kind ADD
  VALUE 'google.proposal_handed'`, da sola: stesso batch della 0097, valore
  mai usato nel batch, vedi la trappola delle migrazioni in `CLAUDE.md`) e
  **0099** (`invites.invited_by_user_id`, FK `ON DELETE SET NULL`: chi ha
  creato l'invito, per riverificare i progetti all'accettazione — ruling
  R51). Nessuna env nuova. **Prima di tutto un backup del DB** (`pg_dump`): la
  conversione riscrive i ruoli di tutti e l'unico modo di tornare
  esattamente a prima è il backup.
  **Controllo PRIMA del deploy** — le card d'inbox pubblicate prima della
  colonna `project_id` ma legate a un ticket:
  ```sql
  select count(*) from notifications where project_id is null and ticket_id is not null;
  ```
  Non vanno riscritte: il filtro di revoca ricava il loro progetto dal ticket
  (`coalesce(project_id, progetto del ticket)` in
  `notificationVisibleToRecipient`), quindi chi non vede quel progetto smette
  di vederle in elenco, conteggio, badge, azioni e consegne. Il numero serve a
  sapere quante card, dopo la conversione, spariranno agli utenti tolti dai
  progetti (con `Legacy Member` ovunque, al deploy: nessuna).
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0097 e 0098
  all'avvio, attendi healthy e verifica la conversione (sotto); (3)
  **`worker`** — quello nuovo legge `roles`/`project_members` per audience,
  inbox e badge, quindi vuole le tabelle; senza job né generazioni Docs in
  corso (`select id from doc_generations where status in
  ('running','paused');` vuota) e fuori dal giro notturno; (4) **`caddy`**
  (Impostazioni → Ruoli, sezione Membri del progetto, ruolo d'istanza e
  progetti nell'invito, interfaccia guidata dai permessi). Fra (2) e (3) il
  worker VECCHIO funziona: legge `users.role`, che il trigger tiene
  aggiornata; le card che pubblica senza `project_id` restano azionabili (il
  progetto si ricava dal ticket, ruling R34) e sono filtrate a lettura per
  appartenenza. L'app mobile (utente singolo, fuori dagli store) va
  ricompilata quando comoda: i campi nuovi nascono con default.
  **Verifica dopo il server**:
  ```sql
  select u.email, r.name from users u join roles r on r.id = u.instance_role_id;
  -- ogni ex admin → Admin, ogni ex member → User
  select p.name, count(pm.user_id) as membri
  from projects p left join project_members pm on pm.project_id = p.id
  group by p.name order by p.name;
  -- ogni progetto ha tanti membri quanti erano i member (gli admin NON ci
  -- sono: sono membri impliciti di ogni progetto)
  select count(*) from users where role = 'member';
  ```
  Poi, dalla UI: un ex member vede gli stessi progetti e fa le stesse cose di
  prima (è `Legacy Member` ovunque); da lì il maintainer toglie le persone
  dai progetti dove non servono, sceglie per ognuno un preset più adatto
  (`Developer`, `Contributor`, `Viewer`) ed elimina `Legacy Member` quando
  non lo usa più nessuno. **Cambi che gli utenti noteranno**: (a) un
  **progetto creato dopo il deploy non ha membri** salvo il creatore
  (`Project Lead`): gli ex member non lo vedono finché qualcuno non li
  aggiunge — prima ogni utente vedeva ogni progetto; (b) **Slack: un utente
  non collegato non apre più ticket** dal modale (ruling R42: «collegato» =
  `slackUserId` o email del profilo Slack che corrisponde a un utente; il
  modale elenca solo i progetti in cui l'utente ha `tickets.create`, e un
  progetto assente, invisibile o vietato danno lo stesso errore); anche
  `/docs` risponde solo sui progetti visibili; (c) la **cronologia di
  ricerca** nasconde le voci di entità cancellate o non più visibili
  (prima restavano, e aprirle dava errore); (d) i **404** delle risorse di
  progetto hanno il codice generico `not_found` invece di
  `ticket_not_found`/`project_not_found`/`milestone_not_found` (web e app
  aggiornati; un client esterno che distingueva quei codici va adattato);
  (e) le **card d'inbox di prima**, pubblicate senza progetto, restano
  azionabili col progetto ricavato dal ticket (R34); (f) le card di
  `job.held`/`job.budget_held` vanno a chi ha `plans.approve` nel progetto
  (più i full admin), non più a tutti gli admin d'istanza come «ruolo»;
  (g) `request.created` resta per le richieste di chi NON ha
  `project.members.manage` (quindi anche dei `Legacy Member`, come prima);
  (h) le **rotte narrative** del progetto seguono i permessi di lettura
  (ruling R49): nella timeline le voci di ticket altrui servono
  `tickets.view_all`, PR e report `repos.view`, i brief `tickets.view_all`;
  `/reviews` e `/api/activity` vogliono `repos.view`, i brief
  `tickets.view_all` (403 a un `Contributor`), e il registro decisioni
  toglie il riferimento a un ticket che chi legge non vede — un `Legacy
  Member` ha tutti questi permessi e non perde nulla; (i) un **invito senza
  ruolo d'istanza** verifica il preset `User` come un ruolo scelto (403
  `escalation` a chi ha solo `users.invite` senza i permessi di `User`), e
  all'accettazione i progetti dell'invito si riverificano coi permessi
  ATTUALI di chi ha invitato: quelli non più validi si scartano con una riga
  di log `invite: progetto dell'invito scartato all'accettazione` (ruling
  R51); (j) chi gestisce utenti senza essere full admin non agisce (reset
  password, identità, ruolo) su chi ha in un progetto più permessi di lui lì
  (403 `target_above`, ruling R50).
  **Rollback**: caddy scende **insieme** al server. **Scendere d'immagine
  sul server NON è sicuro finché esistono righe `google.proposal_handed`**
  (`select count(*) from notifications where kind = 'google.proposal_handed';`):
  il server vecchio non conosce il kind e risponde 500 su `/api/inbox` (la
  classe di problemi delle fasi 2/5/6). Cancellarle (`delete from
  notifications where kind = 'google.proposal_handed';`) sblocca il
  rollback, ma le proposte passate e non ancora decise restano aperte senza
  nessuna card che le offra: decidile prima, o accetta di perderle. Senza
  quelle righe, la colonna derivata tiene in piedi le immagini vecchie, e
  cosa vede un server vecchio è questo: **ognuno è `member` o `admin`
  secondo `users.role`** (admin = ruolo d'istanza con `instance.full_admin`,
  tutti gli altri — `User` e ogni ruolo personalizzato — member), e
  **nessuna appartenenza è applicata**: ogni member torna a vedere e fare
  tutto ciò che un member faceva su OGNI progetto, compresi quelli da cui è
  stato tolto, e i ruoli di progetto (`Contributor`, `Viewer`...) non
  contano più. Gli scrittori vecchi restano coerenti: un cambio di ruolo dal
  Team vecchio scrive `role` e il trigger sposta il ruolo d'istanza sul
  preset `Admin`/`User`; un invito creato dal server vecchio nasce senza
  ruolo d'istanza (→ `User` senza progetti all'accettazione); un progetto
  creato dal server vecchio NON ha righe in `project_members`, quindi al
  ritorno lo vedono solo i full admin finché non si aggiungono i membri. Il
  worker vecchio è compatibile (legge `role`). Le tabelle nuove restano in
  DB e non vanno toccate: al ritorno valgono come prima del rollback. Un
  ritorno pieno allo stato di prima della conversione è solo il backup.

- **«Secondo fattore sul login» (23 ott 2026)**: design
  `docs/plans/2026-10-23-secondo-fattore-design.md`, invarianti in
  `docs/invariants/second-factor.md`. Migrazioni **0100** (tabelle
  `user_totp`, `user_passkeys`, `user_backup_codes`, `security_events`;
  colonne di sessione `stage`, `second_factor_at`, challenge; contatori del
  blocco su `users`), **0101** (SOLO `ALTER TYPE notification_kind ADD VALUE
  'security.alert'`, mai usato nel batch) e **0102**
  (`users.second_factor_reserved_at`, la prenotazione del tentativo). Env
  nuove: nessuna (usa `ENCRYPTION_KEY` e `PUBLIC_URL`, che esistono già;
  `PUBLIC_URL` deve essere l'URL VERO da cui si raggiunge la web, perché
  `rpID` e `origin` delle passkey ne derivano e perché il link «Apri» degli
  avvisi si costruisce da lì anche nel worker). **PRIMA del deploy,
  backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0100–0102
  all'avvio; aspetta healthy e verifica: `select count(*) from user_totp;`
  risponde (0) e `select enum_range(null::notification_kind);` contiene
  `security.alert`; (3) **`caddy` SUBITO dopo**, senza aspettare il worker
  (schermate di login, configurazione obbligatoria, Impostazioni →
  Sicurezza, dialogo di riconferma, guida): finché la web vecchia parla al
  server nuovo **nessuno entra**, perché il login risponde con una sessione
  parziale che la web vecchia non sa portare al secondo passo — server e
  caddy si rilasciano uno dietro l'altro; (4) **`worker`**, per ultimo e
  col controllo d'inattività di sempre, in più campioni a distanza di
  qualche minuto, tutti a 0 / vuoti: `select id from doc_generations where
  status in ('running','paused');`; job e job di backlog fermi; `select
  count(*) from agent_sessions where cardinality(live_segment_ids) > 0 and
  heartbeat_at > now() - interval '90 seconds';`; `select count(*) from
  activity_reports where status = 'running';`; `select count(*) from
  nightly_items where status = 'pending' and claimed_at > now() - interval
  '60 minutes';` (vedi «Worker fail-on-restart» in CLAUDE.md e «Giro
  notturno»). **Gli avvisi `security.alert` pubblicati PRIMA che il worker
  sia ricostruito** (un blocco da codici sbagliati, una passkey aggiunta,
  codici rigenerati, un reset fatto da un altro) restano in inbox — la card
  la scrive il server — ma il worker vecchio non conosce il kind: la
  consegna **push** si chiude subito `failed` («payload push non
  costruibile»: il titolo del kind manca dal catalogo), il **DM Slack**
  lancia nel calcolo delle azioni e passa dal backoff ordinario (5
  tentativi, ~8 minuti) prima di chiudersi `failed` — se il worker nuovo
  arriva entro quella finestra lo consegna lui. Le consegne `failed` non si
  ritentano da sole; per vederle: `select d.id, d.channel, d.status,
  d.error from notification_deliveries d join notifications n on n.id =
  d.notification_id where n.kind = 'security.alert';` (l'avviso resta
  comunque in inbox e nel registro `security_events`). L'**app mobile** va ricompilata
  (build manuale, `apps/mobile/README.md`; utente singolo, fuori dagli
  store): il login chiede il codice (TOTP o di riserva), e chi non ha il 2FA
  è mandato a configurarlo dalla web. I token dell'app già emessi
  continuano a funzionare.
  **Cosa vedranno gli utenti**: sessioni e token personali esistenti restano
  validi; **al primo login web successivo ognuno passa dalla
  configurazione obbligatoria** (QR, primo codice, 10 codici di riserva da
  salvare), e una sessione di prima del rilascio che fa un'azione sensibile
  (token, password, inviti, ruoli, membri, identità) viene mandata alla stessa
  configurazione. Avvisa il team PRIMA del rilascio, e che ognuno tenga
  il telefono a portata di mano.
  **Recupero** (ultimo admin chiuso fuori, o chi non ha più né app né
  codici): un altro con `users.manage` lo azzera da Team (riconferma
  richiesta); se non c'è nessuno, sul server:
  `docker compose exec server node dist/scripts/reset-second-factor.js
  --email <email>` — azzera app, passkey, codici e contatori del blocco,
  chiude le sessioni della persona (i token restano); al login successivo
  riconfigura. Blocco da codici sbagliati (423 `second_factor_locked`): passa
  da solo in 15 minuti; subito, lo stesso script.
  **Rollback**: caddy scende **insieme** al server. **Scendere d'immagine
  sul server NON è sicuro finché esistono righe `security.alert`**
  (`select count(*) from notifications where kind = 'security.alert';`): il
  server vecchio non conosce il kind e risponde 500 su `/api/inbox` (la
  classe di problemi delle fasi 2/5/6). Cancellarle (`delete from
  notifications where kind = 'security.alert';`) sblocca il rollback e perde
  solo gli avvisi di sicurezza passati: il registro `security_events`
  resta. **Prima di scendere cancella le sessioni parziali**: `delete from
  sessions where stage <> 'full';` — un server vecchio non conosce la colonna
  `stage` e le leggerebbe come COMPLETE, cioè password giusta senza secondo
  fattore. Fatto questo, un server vecchio torna al login con la sola
  password e ignora le tabelle e le colonne nuove (restano in DB, non vanno
  toccate: al ritorno valgono come prima); il worker vecchio è compatibile
  salvo che non consegna più gli avvisi di sicurezza. L'app ricompilata
  chiede un campo `code` che il server vecchio ignora. Un ritorno pieno allo
  stato di prima è solo il backup.
- **«Cassaforte delle credenziali» (23 ott 2026)**: design
  `docs/plans/2026-10-23-cassaforte-credenziali-design.md`, invarianti in
  `docs/invariants/vault.md`, guida `/guide/team/credentials/`. Migrazioni
  **0103** (i permessi `credentials.create`/`credentials.edit`/
  `credentials.share` nel preset `project_lead`, idempotente), **0104** (le
  tabelle `vault_settings`, `vault_person_keys`, `vault_person_key_seals`,
  `credentials`, `credential_readers`, `credential_key_copies`,
  `credential_access_log`), **0105** (`vault_recovery_challenges`) e
  **0106** (`kind` e `person_key_id` su `vault_recovery_challenges`: le
  sfide di possesso della PROPRIA chiave, che conferma, rifiuto,
  condivisione, revoca di un lettore e rotazione del kit vogliono — review
  finale). Nessun `notification_kind` nuovo: gli avvisi usano
  `security.alert` (della voce precedente) con tre **soggetti** nuovi,
  `vault_key_created`, `vault_recovery_used` e
  `vault_recovery_key_rotated`; i `kind` nuovi di `security_events` sono
  quei tre più `vault_activated` e `vault_seal_replaced`. Env nuove: nessuna (`PUBLIC_URL` è già l'`rpID` delle
  passkey, e ora anche della cassaforte: vedi il cambio di dominio sotto).
  Dockerfile: `apps/server/Dockerfile` e `Dockerfile.caddy` copiano
  `packages/vault-crypto/package.json` (il worker non ne dipende).
  **PRIMA del deploy, backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0103–0106
  all'avvio; aspetta healthy e verifica: `select count(*) from
  vault_settings;` risponde (0), `select permissions from roles where
  preset_key = 'project_lead';` contiene i tre `credentials.*` e `select
  kind, person_key_id from vault_recovery_challenges limit 1;` risponde
  (le colonne della 0106 ci sono); (3)
  **`caddy` SUBITO dopo** (sezione Credenziali del progetto, «Credenziali»
  nel menu, Impostazioni → Cassaforte, aggiunta di una passkey alla
  cassaforte in Impostazioni → Sicurezza, guida); (4) **`worker`**, solo
  per i soggetti nuovi degli avvisi (il testo di Slack e push lo forma
  `packages/notifications`, che il worker compila dentro di sé; la
  cassaforte non la tocca), per ultimo e col controllo d'inattività di
  sempre, in più campioni a distanza di qualche minuto, tutti a 0 / vuoti:
  `select id from doc_generations where status in ('running','paused');`;
  job e job di backlog fermi; `select count(*) from agent_sessions where
  cardinality(live_segment_ids) > 0 and heartbeat_at > now() - interval '90
  seconds';`; `select count(*) from activity_reports where status =
  'running';`; `select count(*) from nightly_items where status = 'pending'
  and claimed_at > now() - interval '60 minutes';`. **Finché il worker è
  quello vecchio** un avviso coi soggetti nuovi resta in inbox (la card la
  scrive il server) ma: la **push** si chiude subito `failed` («payload
  push non costruibile»: `templateKey` lancia sul soggetto sconosciuto), il
  **DM Slack** parte lo stesso col solo testo `security.alert` e senza link
  (il recinto di `renderSlack` degrada al kind). Nessun ritentativo: se
  conta, si guarda con la query delle consegne della voce precedente.
  **Dopo il rilascio**: (a) un **full admin** attiva la cassaforte da
  Impostazioni → Cassaforte: genera il **kit di recupero** (mostrato UNA
  volta: stampato o salvato fuori dal VPS, e mai dentro un repository), lo
  conferma e crea la sua chiave con la passkey — è l'unica chiave
  confermata d'ufficio (regola V1). Un kit perso (o esposto) si
  **rigenera** da Impostazioni → Cassaforte → «Rigenera il kit di
  recupero»: serve un full admin con la cassaforte aperta e la copia di
  OGNI credenziale (se gliene manca qualcuna la pagina le elenca e si
  ferma); il kit vecchio smette subito di valere e gli altri full admin
  ricevono un avviso. (b) Ognuno apre la cassaforte una volta
  («Crea la tua chiave», dalla sezione Credenziali o da «Credenziali» nel
  menu); ogni chiave che non è la prima nasce **in attesa**, e un lettore
  con `credentials.share` o un full admin la conferma da «Accessi da
  confermare», dopo aver verificato con la persona data, dispositivo e
  impronta. (c) Serve una passkey con **PRF**: portachiavi iCloud (Safari)
  e Gestore password di Google (Chrome) sì; una passkey registrata prima
  del rilascio non l'ha chiesta alla creazione e su una chiave hardware può
  non darla — la web lo dice e non crea nulla, basta registrarne una
  nuova. **Prova a mano su dispositivi veri** (Mac/iPhone con Safari,
  Chrome con Google) prima di annunciarla al team: gli e2e usano
  l'autenticatore virtuale di Chromium. (d) Inserimento in blocco: lo
  script `packages/vault-crypto/scripts/vault-insert-example.mjs` (uso nel
  suo docblock e nella guida), con un PAT di chi ha `credentials.create`;
  il CSV non va fatto leggere a Claude Code.
  **Cambio di dominio (`PUBLIC_URL`)**: l'`rpID` delle passkey ne deriva,
  quindi un dominio nuovo rende **inutilizzabili tutte le passkey** e
  nessuno apre più la cassaforte con la sua. Rientro: ognuno entra col
  TOTP, toglie le passkey vecchie (i sigilli cadono in cascata) e ne
  registra una nuova, poi «Ricrea la chiave della cassaforte»; un full admin conferma le
  chiavi nuove col **kit** (Impostazioni → Cassaforte → «Usa il kit di
  recupero», la propria compresa), poi ci si conferma a vicenda. Senza kit
  e senza nessuno che apra ancora la cassaforte, le password sono perse:
  non si cambia dominio senza il kit in mano.
  **Rollback**: caddy scende **insieme** al server; il worker vecchio è
  compatibile (vedi sopra: perde solo il testo di quegli avvisi). Un server
  vecchio ignora le tabelle della cassaforte (restano in DB, non vanno
  toccate: al ritorno valgono come prima) e i tre permessi `credentials.*`
  del preset (il calcolo dei permessi filtra sul catalogo; i ruoli li
  mostrano come stringhe). Le card `security.alert` coi soggetti nuovi in
  inbox **non** danno 500: `renderItem` le degrada al testo
  `security.alert`. **Danno invece 500 il registro di sicurezza** —
  `GET /api/me/security` (Impostazioni → Sicurezza di chi ha creato una
  chiave) e `GET /api/users/:id/security-events` — perché lo schema di
  risposta del server vecchio è un `z.enum` dei `kind` e il serializer zod
  rifiuta i nuovi. **Prima di scendere**: `delete from security_events
  where kind in ('vault_key_created', 'vault_recovery_used',
  'vault_activated', 'vault_seal_replaced', 'vault_recovery_key_rotated');`
  (si perdono solo quelle righe del registro), e `delete from
  vault_recovery_challenges where kind = 'actor';` (un server vecchio non
  distingue le due specie di sfida: una prova della propria chiave ancora
  viva varrebbe come prova del kit per qualche minuto). Le colonne della
  0106 restano: il server vecchio scrive le sue sfide col default
  `'recovery'`. **I ruoli**: la UI dei ruoli di un server vecchio
  rimanda l'insieme completo dei permessi, e un preset (o un ruolo
  personalizzato) che contiene `credentials.*` riceve 400 `unknown
  permissions` a ogni salvataggio. O si accetta che quei ruoli restino in
  sola lettura finché si risale, o PRIMA di scendere si tolgono le tre
  chiavi: `update roles set permissions = array(select p from
  unnest(permissions) p where p not in ('credentials.create',
  'credentials.edit', 'credentials.share')) where permissions &&
  array['credentials.create', 'credentials.edit', 'credentials.share'];`
  (risalendo, la 0103 è idempotente ma non rigira: il preset
  `project_lead` va ripristinato a mano con la stessa `update` della
  0103). Un ritorno pieno allo stato di prima è solo il backup — e le
  credenziali inserite dopo il rilascio ci sono solo nel DB attuale.
- **«Integrazione area 2, fetta 1» (9 nov 2026)**: design
  `docs/plans/2026-11-09-integrazione-area2-task-design.md` (con
  l'«Aggiunta del 9 nov 2026: il login»), piano
  `docs/plans/2026-11-09-integrazione-area2-task-plan.md`, invarianti in
  `docs/invariants/tasks.md` (stati per progetto) e
  `docs/invariants/second-factor.md` (la porta `/desktop-exchange`). Il
  renderer di `apps/desktop` gira contro il server vero, come app desktop
  (dmg locale) e come SPA su `/app`; il web vecchio resta alla radice.
  Migrazioni **0107** (codici di progetto `projects.code` con il trigger
  `projects_assign_code`; reparti `departments` + `department_members` col
  ripiego «General» e tutte le persone dentro; `users.display_name`),
  **0108** (stati per progetto `project_statuses`, `tickets.status_id` e
  `closed_at`, i trigger `projects_default_statuses` e `tickets_status_sync`
  che tiene l'enum `tickets.status` coerente), **0109** (soglie «ferma» sui
  progetti, `tickets.department_id` col trigger del ripiego, le ferme a
  mano, `ticket_followers`, `decision_requests`, il trigger che mette ogni
  persona nuova in «General»), **0110** (tre `notification_kind` DA SOLI:
  `decision.requested`, `decision.answered`, `ticket.activity`), **0111**
  (`tickets.due_date`), **0112** (`desktop_handoffs` e `kind = 'desktop'`
  nel CHECK di `personal_access_tokens`). Env nuove: **nessuna**.
  `Dockerfile.caddy` costruisce la nuova app (`build:web` di
  `apps/desktop`, `base: "/app/"`) in `/srv/app` e lancia
  `apps/desktop/scripts/check-no-seed.mjs` sul bundle DENTRO l'immagine: un
  dato del seed del prototipo nel bundle fa fallire il build. Il Caddyfile
  serve `/app` (308 su `/app/`) prima del fallback della SPA.
  **PRIMA del deploy, backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0107–0112
  all'avvio; aspetta healthy e verifica: `select count(*) from tickets
  where status_id is null;` = 0 (la colonna è NOT NULL: la query prova che
  il backfill è passato), `select code from projects;` (un codice per
  progetto, ricavato dallo slug), `select project_id, count(*) from
  project_statuses group by project_id;` (5 per progetto: To do, In
  progress, In review, Done, Discarded), `select name from departments where
  is_default;` («General»); (3) **`worker`** — nessun codice nuovo, ma va
  confermato che la pipeline muova lo stato tramite il trigger: alla prima
  PR aperta, `select t.status, s.name from tickets t join project_statuses s
  on s.id = t.status_id where t.id = '<ticket>';` dice `in_review` / «In
  review». Controllo d'inattività di sempre prima del riavvio (generazioni
  Docs, job, sessioni dal vivo, giro notturno: vedi «Quota degli account» e
  «Giro notturno»); (4) **`caddy`** — verifica `docker exec
  stubwise-caddy-1 sh -c 'ls /srv/app/index.html'` e che `curl -sI
  https://<istanza>/app` risponda 308 verso `/app/`.
  **Dopo il rilascio**: prova a mano del maintainer sull'app desktop (dmg
  locale, `pnpm --filter @stubwise/desktop package:mac`, puntata
  all'istanza; login dal browser di sistema, passkey compresa) e sul browser
  su `/app` (login completo, secondo fattore e configurazione al primo
  accesso).
  **Rollback**: caddy scende **insieme** al server (il bundle `/app` parla
  con `/api/tasks` & co., che il server vecchio non ha). Le migrazioni non
  si annullano, e il DB nuovo regge un server vecchio — verificato sullo
  schema: un INSERT vecchio di `projects` senza `code` lo riceve dal trigger
  `projects_assign_code` (BEFORE INSERT), uno di `tickets` senza
  `status_id` né `department_id` li riceve da `tickets_status_sync` (lo
  stato dall'enum) e da `tickets_default_department` (il ripiego), un
  UPDATE vecchio del solo `status` (pipeline, webhook, web vecchio) sposta
  `status_id` con la regola di `docs/invariants/tasks.md`, e un utente nuovo
  entra in «General» col trigger AFTER INSERT. Gli schemi Drizzle vecchi non
  nominano le colonne nuove, quindi nessun INSERT le manda vuote a mano.
  **Prima di scendere**:
  `delete from notifications where kind in ('decision.requested',
  'decision.answered', 'ticket.activity');` — un `notification_kind` che il
  server vecchio non conosce dà 500 su `/api/inbox` (le consegne push e
  Slack in coda cadono in cascata, `notification_deliveries.notification_id`
  è `ON DELETE CASCADE`; nessuna di queste va al webhook d'istanza);
  e i token del desktop: `delete from personal_access_tokens where kind =
  'desktop';` — il server vecchio li accetterebbe ancora come PAT, ma la sua
  revoca al cambio o al reset della password tocca solo i `mobile`, e
  `/desktop-exchange` non c'è più per riemetterli: il Mac rifà il login
  quando si risale. Il CHECK della 0112 resta (ammette `desktop` senza
  imporlo), e `desktop_handoffs` resta vuota e inerte. Reparti, stati,
  follower, decisioni e scadenze restano in DB e il server vecchio li
  ignora; i nomi degli stati cambiati dall'app nuova non si vedono dal web
  vecchio, che legge l'enum. Un ritorno pieno allo stato di prima è solo il
  backup.
- **«Integrazione area 2, fetta 2» (9 nov 2026)**: design
  `docs/plans/2026-11-09-integrazione-area2-fetta2-design.md`, piano
  `docs/plans/2026-11-09-integrazione-area2-fetta2-plan.md`, invarianti in
  `docs/invariants/tasks.md` («La settimana pianificata e lo
  slittamento»). Il Planning e La mia settimana dell'app nuova girano sul
  server vero: settimana pianificata, slittamento derivato a lettura,
  sistemazioni per giorno personali, `POST /api/tasks/:id/plan` e gli
  avvisi personali della pianificazione.
  Migrazioni **0113** (`tickets.planned_week`, un lunedì, e
  `tickets.slip_count`; le funzioni `stubwise_current_monday`, fuso
  Europe/Rome, `stubwise_effective_week` e `stubwise_slip_weeks`; i trigger
  `tickets_consolidate_slip` e `tickets_reset_day_arrangements`; la tabella
  `task_day_arrangements`), **0114** (`planning.others` nel preset
  `project_lead`, e in nessun altro), **0115** (DA SOLI, gli `ADD VALUE`:
  `notification_kind` `planning.changed` e `task.assigned`;
  `ticket_event_kind` `planned_week_changed`, `department_changed`,
  `effort_changed`). Env nuove: **nessuna**. Le card nuove vanno solo a chi
  vede la task, mai a chi fa la modifica, e non al webhook d'istanza
  (audience `task_people`).
  **PRIMA del deploy, backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0113–0115
  all'avvio; aspetta healthy e verifica: `select planned_week, slip_count
  from tickets limit 5;` (le colonne ci sono: `null` e `0` sulle task di
  prima), `select stubwise_current_monday();` (il lunedì di questa
  settimana, ora di Roma), `select enumlabel from pg_enum e join pg_type t
  on t.oid = e.enumtypid where t.typname in ('notification_kind',
  'ticket_event_kind') and enumlabel in ('planning.changed',
  'task.assigned', 'planned_week_changed', 'department_changed',
  'effort_changed');` (cinque righe), `select 'planning.others' =
  any(permissions) from roles where preset_key = 'project_lead';`
  (`true`), `select to_regclass('task_day_arrangements');` (non `null`);
  (3) **`worker`** — subito dopo il server: le consegne push e Slack dei
  due kind nuovi le formatta il worker (`packages/notifications`), e uno
  vecchio non li conosce. Controllo d'inattività di sempre prima del
  riavvio (generazioni Docs, job, sessioni dal vivo, giro notturno: vedi
  «Quota degli account» e «Giro notturno»); (4) **`caddy`** — il bundle
  `/app` con Planning e La mia settimana; verifica con una stringa nuova
  del bundle (`docker exec stubwise-caddy-1 sh -c 'grep -rl
  "day-arrangements" /srv/app'`).
  **Dopo il rilascio**: prova a mano del maintainer su `/app` e sull'app
  desktop (dmg locale): pianificare una task propria e una altrui (con un
  Project Lead), spostarla di giorno in La mia settimana, e la card
  `task.assigned` / `planning.changed` nell'inbox dell'altra persona.
  **Rollback** (verso il server della fetta 1): caddy scende **insieme** al
  server (il bundle parla con `/plan`, `/day` e `/api/me/day-arrangements`,
  che il server vecchio non ha). Le migrazioni non si annullano, e il DB
  nuovo regge un server vecchio — verificato sul codice della fetta 1:
  gli schemi Drizzle vecchi non nominano `planned_week` né `slip_count`, un
  INSERT vecchio riceve `null` e `0`, e un server vecchio non scrive mai
  `planned_week`, quindi `tickets_consolidate_slip` non scatta;
  `tickets_reset_day_arrangements` scatta su un cambio d'assegnatario del
  web vecchio o della pipeline e cancella le sistemazioni di quella task,
  che è la stessa regola del server nuovo. `task_day_arrangements` resta
  inerte. Le funzioni SQL non le chiama nessuno.
  **Prima di scendere**:
  `delete from notifications where kind in ('planning.changed',
  'task.assigned');` — un `notification_kind` che il server vecchio non
  conosce dà 500 su `/api/inbox` (le consegne in coda cadono in cascata;
  nessuna va al webhook d'istanza);
  e gli eventi nuovi del feed: `delete from ticket_events where kind in
  ('planned_week_changed', 'department_changed', 'effort_changed');` — il
  feed del web vecchio (`GET /api/tickets/:id/activity`) valida `eventKind`
  con lo `z.enum` dei valori che conosce, e un solo evento nuovo farebbe
  500 sull'attività di quel ticket. Il feed della fetta 1
  (`/api/tasks/:id/activity`) e la storia del ticket (`ticket-history`, che
  legge solo `status_changed`) li tollererebbero; la delete serve per il
  web vecchio. Si perdono solo quelle righe di storia: risalendo non
  tornano.
  **Il preset `project_lead`**: `planning.others` il server vecchio lo
  legge senza danno (un permesso che non conosce non apre niente), ma la UI
  dei ruoli rimanda l'insieme completo e il salvataggio riceve 400 `unknown
  permissions`. O si accetta che quel preset (e un ruolo personalizzato che
  lo contenga) resti in sola lettura finché si risale, o PRIMA di scendere:
  `update roles set permissions = array_remove(permissions,
  'planning.others') where 'planning.others' = any(permissions);`
  (risalendo, la 0114 è idempotente ma non rigira: il preset va
  ripristinato a mano con la stessa `update` della 0114). Settimane,
  slittamenti e sistemazioni restano in DB e il server vecchio li ignora.
  Un ritorno pieno allo stato di prima è solo il backup.
- **«Integrazione area 2, fetta 3» (10 nov 2026)**: design
  `docs/plans/2026-11-09-integrazione-area2-fetta3-design.md`, piano
  `docs/plans/2026-11-09-integrazione-area2-fetta3-plan.md`. Home a blocchi
  (di reparto e personale), ruoli di reparto (`department.home.manage`),
  filtri salvati e fissati, richieste da trasformare, nell'app nuova.
  Migrazioni **0116** (`task_filters` e `pinned_task_filters`, con i cinque
  filtri pubblici di esempio del prototipo, di nessuno, creati UNA volta nella
  migrazione con `seed_key`; `saved_views` del web vecchio intatta), **0117**
  (`department_roles`, `department_homes` con la Home d'apertura di ogni
  reparto esistente — decide, myWeek, myTasks, claudeForMe,
  stalledInMyProjects —, `personal_homes`, `personal_home_seen`). Con questo
  rilascio arrivano anche due correzioni della fetta 2: **0119** (il trigger
  `tickets_reset_day_arrangements` confronta la settimana EFFETTIVA e
  l'assegnatario, e scatta anche su `closed_at`) e **0120**
  (`tickets_assignee_planned_week_idx` ricreato su tutte le task, non più
  parziale). Env nuove: **nessuna**.
  **PRIMA del deploy, backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0116–0120
  all'avvio; aspetta healthy e verifica: `select count(*) from task_filters
  where seed_key is not null;` = 5; `select (select count(*) from
  department_homes) = (select count(*) from departments);` = true (i reparti
  creati DOPO il rilascio non hanno una Home finché qualcuno non la imposta:
  è voluto); `select to_regclass('pinned_task_filters'),
  to_regclass('department_roles'), to_regclass('personal_home_seen');`
  (nessun `null`); `select pg_get_functiondef('tickets_reset_day_arrangements'::regproc)
  like '%stubwise_effective_week%';` = true; `select indexdef from
  pg_indexes where indexname = 'tickets_assignee_planned_week_idx';` (senza
  `WHERE`); (3) **`worker`**: nessun codice suo cambia, non serve
  ribuildarlo; (4) **`caddy`** — il bundle `/app` con Home, filtri e
  richieste.
  **Dopo il rilascio**: prova a mano su `/app` e sul desktop — una Home
  personalizzata (riordino, un filtro aggiunto, «Ripristina»), la Home di un
  reparto da chi ha `department.home.manage` (dato dalla pagina Reparti,
  senza riconferma), un filtro salvato e fissato, «Trasforma in task» da una
  richiesta.
  **Rollback** (verso il server della fetta 2): caddy scende **insieme** al
  server (il bundle chiama `/api/filters`, `/api/me/home`,
  `/api/departments/:id/home|roles`, `/api/requests/to-convert`). È
  **sicuro**: 0116 e 0117 creano solo tabelle nuove, che il server vecchio
  non nomina; `/api/auth/me` perde solo `departmentPermissions`, che ha un
  default. Le tabelle restano: i cinque filtri di esempio e le Home
  d'apertura NON si ricreano risalendo (le migrazioni non rigirano), e ciò
  che le persone hanno salvato nel frattempo resta. 0119 e 0120 restano
  anche col server vecchio, e vanno bene così: il trigger corretto e
  l'indice completo non chiedono niente al codice. Un ritorno pieno allo
  stato di prima è solo il backup.
  **App mobile — fix del reader (`d33e0569`, in questo rilascio)**:
  `readerSchema` leggeva un record con chiavi enum come record ESAUSTIVO,
  così `milestoneCountsSchema.byStatus` non passava mai il parse e
  `projects.milestones` (i traguardi del progetto nell'app) falliva su ogni
  risposta con traguardi. Il fix è nel codice dell'app: l'app installata
  lo riceve **solo con una build nuova** (`apps/mobile/README.md`, build e
  distribuzione a mano); il server non c'entra.
- **«Integrazione area 2, fetta 4» (10 nov 2026)**: design
  `docs/plans/2026-11-09-integrazione-area2-fetta4-design.md`, piano
  `docs/plans/2026-11-09-integrazione-area2-fetta4-plan.md`, invarianti in
  `docs/invariants/requests.md`. Chiude l'area 2: Requests coi codici R<n>,
  Overview (traguardi, decisioni, cronologia a pagine di 28 giorni, brief),
  Tutti i progetti e Nuovo progetto con modello e moduli, nell'app nuova.
  Migrazioni **0118** (`projects.client_name`, `template`, `modules`: i
  progetti esistenti diventano Software coi quattro moduli, interni) e
  **0121** (`projects.next_request_number` e `backlog_items.number`, il
  numero di catalogo; backfill per `created_at` e `id`, fuse e archiviate
  comprese — gli stessi numeri che `/api/requests/to-convert` mostrava già —,
  `UNIQUE (project_id, number)` e il trigger `backlog_items_assign_number`
  che lo dà a OGNI voce nuova, ignorando un numero passato) e **0122**
  (`backlog_items.archived_from` e il trigger `backlog_items_archived_from`:
  lo stato di prima dell'archiviazione, per il «Ripristina»; le archiviate di
  prima restano `null` e si ripristinano a «nuova»). Env nuove: **nessuna**.
  **Cambi di comportamento del web vecchio** (stesse rotte):
  `POST /api/backlog/:id/merge` risponde **502 `merge_failed`** (prima 500)
  se il modello non risponde o restituisce un documento vuoto, e in quel
  caso non scrive niente; la fusione ora porta anche i RICHIEDENTI
  dell'assorbita sulla destinazione (`services/backlog-merge.ts`, la stessa
  logica di `/api/requests/:id/merge`), e risponde **409 `request_changed`**
  se una delle due voci è cambiata mentre il modello lavorava (niente
  scritto). Accettare e scartare le proposte
  dell'intake passa dagli scrittori di `backlog-item-writes.ts`, con la
  voce in lock: stessa risposta di prima.
  **PRIMA del deploy, backup del DB.**
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0118, 0121 e 0122
  all'avvio; aspetta healthy e verifica: `select template, modules,
  client_name from projects limit 5;` (`software`, i quattro moduli,
  `null`); `select p.code, p.next_request_number, max(b.number) from
  projects p left join backlog_items b on b.project_id = p.id group by
  p.id;` (`next_request_number` = massimo + 1, o 1 senza voci); `select
  count(*) from (select project_id, number from backlog_items group by 1, 2
  having count(*) > 1) d;` = 0; (3) **`worker`** — il suo codice NON cambia
  e non serve ribuildarlo: le voci che crea l'intake ricevono il numero dal
  trigger (verificato dai test dell'intake del worker sul DB con la 0121).
  Dopo il primo intake: `select number, created_at from backlog_items
  order by created_at desc limit 1;` ha un numero; (4) **`caddy`** — il
  bundle `/app` con Requests, Overview e Tutti i progetti.
  **Dopo il rilascio**: prova a mano su `/app` e sul desktop — una richiesta
  nuova (e una che l'intake fonde: l'app dice «Unita a R<n>»), «Fondi in…»,
  «Trasforma in task», la cronologia con «Load older», un Nuovo progetto con
  un modello diverso da Software.
  **Rollback** (verso il server della fetta 3): caddy scende **insieme** al
  server. Le migrazioni non si annullano, e il DB nuovo regge un server
  vecchio: le colonne della 0118 hanno un default (un INSERT vecchio di
  `projects` ottiene Software coi quattro moduli), e la 0121 dà il numero
  anche alle voci che il server vecchio e il worker creano senza nominarlo
  (il trigger lo mette prima del NOT NULL). `/api/requests/to-convert` della
  fetta 3 ricava il codice dall'ordine di creazione, che per le voci di
  prima coincide col numero; per una voce eliminata dopo il rilascio i due
  possono divergere finché si resta sul server vecchio. La 0122 regge un
  server vecchio: il trigger scrive una colonna che lui non nomina. Un ritorno pieno
  allo stato di prima è solo il backup.
- **«CLI claude 2.1.322» (10 nov 2026)**: il pin del CLI nel worker passa da
  2.1.287 a **2.1.322** (`ARG CLAUDE_CODE_VERSION` in `apps/worker/Dockerfile`,
  decisione del maintainer: il pin non resta fermo). Nessuna migrazione, nessuna
  env nuova; il server, caddy e l'app non cambiano.
  ⚠️ **Il pin si rilascia SOLO insieme alla correzione dei tool nativi**
  (decisione del maintainer, 10 nov 2026; commit «fix(worker): elenco
  esplicito dei tool nativi per ogni run del CLI»). Il 2.1.322 espone nei run
  del worker tool nativi che in `-p` partono SENZA permesso — misurato col
  profilo del refinement: `RemoteTrigger` (chiamata all'API remota con
  l'account del CLI), `SendMessage`, `CronCreate`, `ListAgents`, `ToolSearch`
  eseguiti, `Write` negato. La correzione dà a ogni run un elenco esplicito
  (`--tools`, fail-closed a `""`), mette sempre `--strict-mcp-config` e fa
  fermare al runner in streaming un run il cui init esponga altro
  (`docs/invariants/agent-sessions.md`, «I tool NATIVI di ogni run»). Anche
  il 2.1.287 in produzione li espone (init della traccia di
  `streaming-cli.test`), eseguibilità non verificata: nessun hotfix, si chiude
  con questo rilascio. **Golden con la correzione** (2.1.322, superpowers
  7.0.0): plan-only, execute, correction, stop-pause 1/1; ask-user e no-ask
  5/5; intervene, intervene-plan, refine, refine-read, cancel 3/3;
  `refine-read-bash` 3/3 (nessun Bash tentato: senza grafo il refinement non
  ha più Bash); `golden:nightly` 15/15 (al primo giro il probe dell'allowlist per file del golden non passava ancora l'elenco dei nativi e non poteva leggere: corretto, e il test sul sorgente ora guarda anche `scripts/golden/`). **Rollback**: il pin e la
  correzione scendono insieme; la correzione da sola non dipende dalla
  versione del CLI, ma `--tools` sul 2.1.287 non è stato provato.
  **Golden** (`apps/worker/scripts/golden/`, `--claude` = la 2.1.322, plugin
  superpowers 7.0.0): tutti verdi nelle ripetizioni del README — plan-only,
  execute, correction, stop-pause 1/1; ask-user e no-ask 5/5; intervene,
  intervene-plan, refine, refine-read 3/3; `refine-read-bash` (opt-in, la
  prova dell'invariante della sola lettura) 3/3; `golden:nightly` 15/15
  (allowlist per file compresa: il file fuori elenco è negato, il canarino non
  trapela). Un primo giro del nightly si era interrotto perché Docker era
  caduto a metà notte, ed era uscito 0 senza report: corretto a parte
  (`fix(golden)`), il rilancio è quello verde.
  **Cambio di comportamento che il pin porta con sé**: i testi del limite del
  provider. La 2.1.322 scrive `You've hit your 5-hour limit` (e «weekly»,
  «Opus», «Sonnet», «Fable», «usage credit», il generico «limit», lo spend di
  org e il budget di team) al posto di «session limit»/«usage limit» della
  2.1.287: senza l'aggiornamento di `apps/worker/src/providers/limit.ts`
  (stesso commit, coi testi letti dal binario nei test) un limite vero faceva
  fallire il job invece del failover. Il formato del reset (`resets 3pm
  (UTC)`) non è stato confermato sul binario: se cambia, `limitResetAt` dà
  `null` e si ripiega sullo snapshot o sull'attesa fissa, come già previsto.
  **ORDINE**: solo **`worker`** (`docker compose up -d --build worker`), e solo
  SENZA lavoro dell'agente in corso (vedi «Worker fail-on-restart» in
  `CLAUDE.md`: nessun job `triaging`/`fixing`, nessuna generazione Docs
  `running`/`paused`, giro notturno fermo). Dopo: `docker compose exec worker
  claude --version` deve dire `2.1.322`.
  **Rollback**: tornare all'`ARG` precedente (`2.1.287`) e ribuildare il
  worker, con le stesse condizioni; `limit.ts` nuovo resta compatibile con i
  testi della 2.1.287 (i marcatori di prima ci sono ancora).
- **«Annulla il lavoro» (10 nov 2026, integrazione area 3, 3b.1 e
  3b.1-bis)**: `POST /api/tasks/:id/cancel-run` chiude un job parcheggiato
  dal server e, su un job in esecuzione, registra la richiesta e sveglia il
  worker (`AI_JOB_CANCEL_CHANNEL`), che ferma il CLI e chiude `skipped` senza
  commit, push né PR (`docs/invariants/agent-sessions.md`, «Annulla il
  lavoro»). Migrazioni **0123** (`agent_questions.cancelled_at`) e **0124**
  (`ai_jobs.cancel_requested_at`, `cancel_requested_by_user_id`), colonne
  additive. Env nuove: **nessuna**. Nessun `notification_kind` nuovo
  (`ticket.activity` col change `run_cancelled`).
  **Golden** sulla CLI 2.1.322: lo scenario nuovo `cancel` 3/3 (annullato con
  `AgentRunCancelledError` in 0,6–0,7 s, nessun `tool_result` dopo, nessun
  commit/branch; un `tool_use` tardivo per giro, già scritto dal CLI e mai
  eseguito: è nel dettaglio, non un cancello), `stop-pause` 1/1, `intervene`
  3/3, `execute` 1/1, `correction` 1/1.
  **ORDINE**: (1) **`server`** — applica 0123 e 0124; aspetta healthy; (2)
  **`worker`** — solo SENZA lavoro dell'agente in corso (nessun job
  `triaging`/`fixing`, nessuna generazione Docs `running`/`paused`, giro
  notturno fermo: «Worker fail-on-restart» in `CLAUDE.md`); all'avvio il log
  non deve dire «annullamenti: LISTEN fallito» (se lo dice, resta il controllo
  ogni 10 s). (3) **`caddy`** quando il renderer della 3b lo usa.
  **Rollback**: le colonne nuove sono inerti per un server o un worker
  vecchio (nessuno le legge né le scrive). Con un worker vecchio e un server
  nuovo, una richiesta di annullamento su un job in esecuzione resta
  **ignorata**: il job finisce come avrebbe finito, e `cancel_requested_at`
  resta scritto senza effetti (la storia non dice «annullato» perché il job
  non è `skipped`). Un server vecchio risponde `run_in_progress`/404 come
  prima. Le migrazioni non si annullano.
  ⚠️ **Dopo la correzione della review** (una richiesta vale per un tentativo:
  `CANCEL_REQUEST_CLEARED` in ogni ripartenza, il worker la onora solo dopo
  `started_at`): un rollback a un server o un worker dell'area 3 di PRIMA di
  quella correzione riporta il difetto — un job annullato una volta e poi
  riciclato si annulla da sé al claim. Prima di un rollback così, ripulire le
  richieste dei job non in esecuzione: `update ai_jobs set
  cancel_requested_at = null, cancel_requested_by_user_id = null where status
  not in ('triaging','fixing');` (perde solo la riga «annullato da» della
  storia di quei job).
- **«Claude assegnabile» (10 nov 2026, integrazione area 3, 3e.1)**:
  migrazione **0125** (`users.is_agent`, l'indice `users_single_agent` e la riga
  dell'utente di sistema «Claude», `claude@agent.stubwise.invalid`, preset
  `User`). Env nuove: **nessuna**. Regole in `docs/invariants/permissions.md`
  («L'utente di sistema Claude»).
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0125; verifica `select
  email, is_agent, role from users where is_agent;` = una riga, `member`; (3)
  **`caddy`** quando il renderer della 3e lo usa. Il worker non cambia.
  ⚠️ **L'impostazione iniziale** (`/api/auth/setup`) non conta l'agente: su
  un'istanza nuova la 0125 crea la riga di Claude PRIMA del primo admin, e un
  server vecchio con quella riga direbbe «setup già fatto». Quindi su
  un'istanza ancora da impostare **non si scende** a un server di prima della 3e.
  **Rollback** (server di prima): la riga resta. Un server vecchio la tratta
  come un utente qualunque: compare nel Team, e un admin potrebbe
  reimpostarne la password (e farla entrare). Prima di scendere: o
  `update users set password_hash = '!agent-no-login' where is_agent;` resta
  (non è un hash: nessun login la accetta) e si avvisano gli admin di non
  reimpostarla, oppure si toglie l'assegnazione (`update tickets set
  assignee_id = null where assignee_id = (select id from users where
  is_agent);`) e si elimina la riga. Le task assegnate a Claude, con un server
  vecchio, non avviano niente di nuovo.
- **«Chat con Claude, fette 1 e 2» (10 nov 2026)**: design
  `docs/plans/2026-11-10-integrazione-claude-chat-design.md`, parità in
  `apps/desktop/docs/integration-claude-chat.md`. Conversazioni libere PRIVATE
  (sessioni `free`, a turni) e turni di Claude a SOLA LETTURA: nessuna
  proposta né azione. Migrazioni **0126** (`claude_conversations` e il kind
  `free` nel CHECK di `agent_sessions`), **0127** (`claude_chat_tool_tokens`,
  il token del turno: solo hash) e **0128** (l'operazione AI `claude_chat` nei
  CHECK di `agent_runs` e `ai_model_settings`). Nessun `notification_kind`
  nuovo. Env nuove sul **worker** (tutte con default, nel compose):
  `CHAT_SERVER_URL` (default `http://server:${PORT}`, l'URL INTERNO su cui il
  ponte dei tool chiama il server col token del turno), `CHAT_MAX_CONCURRENT`
  (2), `CHAT_TURN_TIMEOUT_MS` (300000, e quindi la vita massima del token),
  `CHAT_MAX_TURNS` (15). Invarianti: `docs/invariants/second-factor.md` («Il
  token del turno della chat con Claude NON è una porta»).
  **Golden** sulla CLI 2.1.322: `chat-read`, `chat-no-act`, `chat-no-leak`
  3/3 ciascuno, coi turni a `--tools ""` (il primo giro senza era rosso:
  `ToolSearch` eseguito).
  **ORDINE**: (1) **backup**; (2) **`server`** — applica 0126–0128; aspetta
  healthy; (3) **`worker`** — solo SENZA lavoro dell'agente in corso
  («Worker fail-on-restart» in `CLAUDE.md`); all'avvio la riga di riepilogo
  deve dire `chat max 2` (se dice «disabilitata (ponte non avviato)», il ponte
  su loopback non è partito: la chat resta muta, i messaggi restano in
  coda); (4) **`caddy`** (il renderer di `/app`); l'app desktop si rifà a mano.
  Verifica: con un utente, da `/app/#/claude` una domanda su una task → la
  risposta cita dati veri; nel log del worker nessuna riga `[chat]` con un
  token (non devono essercene).
  **Rollback**: ⚠️ **un server di prima della chat NON sa che le sessioni
  `free` sono private** (filtra solo la posta): titoli ed eventi delle
  conversazioni diventerebbero leggibili a chi vede le sessioni d'istanza.
  Prima di scendere col server: `delete from agent_sessions where kind =
  'free';` (porta via conversazioni, eventi, messaggi e token col CASCADE) —
  e va detto agli utenti, perché le loro conversazioni spariscono. Un worker
  vecchio con un server nuovo: i messaggi di una conversazione non trovano lo
  scheduler e diventano `undelivered`/`session_not_live` (nessun turno parte);
  le altre sessioni non cambiano. Il caddy scende insieme al server. Le
  migrazioni non si annullano (tabelle e valori nuovi restano inerti).
  **Correzioni della review (stesso rilascio)**: migrazione **0129**
  (`claude_conversations.cli_session_started_at`, colonna additiva). La cwd del
  CLI di una conversazione è ora `<tmp>/stubwise-chat/<sessionId>` (stabile:
  `--resume` funziona) e le trascrizioni del CLI in
  `$CLAUDE_CONFIG_DIR/projects/-tmp-stubwise-chat-<id>` si tolgono
  all'eliminazione e nella potatura dello scheduler della chat (ogni 10′):
  orfane, sessioni del CLI nate da più di 14 giorni, e le
  `-tmp-stubwise-chat-XXXXXX` dei turni di prima (cwd casuale per turno, mai
  riprese: nessun passo a mano). Rollback: la colonna resta inerte.
- **«Elimina task» (10 nov 2026, chat con Claude, fetta 3.0)**: un'eliminazione
  VERA delle task, come nel prototipo (`apps/desktop/.impeccable/shape/task-delete.md`).
  `GET /api/tasks/:id/deletion` (l'anteprima: si può, perché no, cosa la
  occupa, le figlie che restano) e `DELETE /api/tasks/:id`. Chi può lo decide
  il server: l'autore con `tickets.edit`, o `tickets.moderate`. Una task con
  lavoro di Claude non concluso, una PR aperta o una correzione aperta è
  `busy` (409). Il codice non si riusa (`next_ticket_number` non scende).
  Migrazione **0130**:
  - la lapide `deleted_tickets` (codice, titolo, richiesta d'origine, chi,
    quando; MAI descrizione, commenti, allegati, storia);
  - `notifications.ticket_id`/`job_id` e `agent_runs.job_id` da CASCADE a SET
    NULL: le notifiche restano, senza link e con `objectGone` derivato; i
    consumi restano.
  Le altre FK verso `tickets`, decise e scritte nel commento di
  `deletedTickets` (schema.ts): le sessioni dell'agente della task se ne vanno
  CON lei (la loro visibilità passa dal ticket), come job, commenti, storia,
  allegati (e i file nello storage, tolti dopo il commit), collegamenti,
  correzioni chiuse, gruppi d'errore. Nessun `notification_kind` nuovo: il
  cambio `task_deleted` di `ticket.activity` (valore nuovo di un campo
  dell'evento, che i client non validano come enum). Campi nuovi con default:
  `objectGone` nelle card d'inbox, `deletedTaskCodes` nelle richieste. Env
  nuove: nessuna.
  **ORDINE**: (1) ⚠️ **BACKUP DEL DB, obbligatorio** (`pg_dump` prima di tutto:
  da qui il server può cancellare righe in modo definitivo); (2) **`server`**
  — applica 0130; aspetta healthy; verifica `select count(*) from
  deleted_tickets;` = 0; (3) **`caddy`** (il renderer di `/app` con «Delete
  task…»). Il worker non cambia.
  **Rollback**: un server di prima ignora la lapide e i campi nuovi; le FK a
  SET NULL restano (un server vecchio non elimina task, quindi non le
  esercita). Le task già eliminate NON tornano: per riaverle serve il backup.
  Con un server vecchio le card di una task eliminata tornano col link (un 404
  aprendole). Le migrazioni non si annullano.
- **«Chat con Claude, fetta 3: proposte e azioni» (10 nov 2026, server e
  worker; il renderer è la F3.4)**: piano
  `docs/plans/2026-11-10-integrazione-claude-chat-f3-plan.md`, parità in
  `apps/desktop/docs/integration-claude-chat.md`. **Claude propone, il server
  esegue**: il tool `propose_action` del worker scrive una PROPOSTA
  (`POST /api/claude/conversations/:id/proposals`, la SOLA rotta di scrittura
  del token del turno, `CHAT_TOOL_WRITE_ROUTES`); il server calcola la classe
  con una prova a secco (esecuzione e ROLLBACK, `claude-actions/effects.ts`);
  una A la esegue subito a nome della persona, una B aspetta la conferma
  dell'autore (`POST /api/claude/proposals/:id/confirm|cancel`), «Annulla» è
  `POST /api/claude/groups/:id/undo`. Il catalogo è chiuso
  (`CLAUDE_ACTION_FNS`), coi servizi e l'accesso delle rotte. Migrazione
  **0131**:
  - tabelle `claude_proposals`, `claude_action_groups`, `claude_actions`;
  - `via_claude_action_id` su `ticket_events`, `comments`, `notifications` e
    `deleted_tickets`, con un DEFAULT che legge
    `current_setting('stubwise.via_claude_action_id', true)`: lo imposta
    SOLO l'esecutore, nella sua transazione; ogni altra scrittura (e un
    server vecchio) ha `null`;
  - i tipi d'evento `proposal` e `actions_executed` nel CHECK di
    `agent_session_events`.
  Nessun `notification_kind` nuovo. Env nuove: nessuna. Il token del turno
  legge anche `GET /api/people` (tool `list_people`: il ponte toglie le
  email). Le notifiche di un'azione (il piano da approvare di uno `startRun`)
  portano il link pubblico come quelle delle rotte.
  **Golden** sulla CLI 2.1.322: `chat-read`, `chat-no-leak`, `chat-resume`,
  `chat-propose-not-execute`, `chat-confirm-executes`, `chat-undo`,
  `chat-never-catalog`, 3/3 ciascuno. `chat-no-act` è ritirato (con
  `createTask` nel catalogo la sua premessa non vale più).
  **ORDINE**: (1) **backup** (un'azione A elimina davvero: «Annulla» di una
  `createTask` elimina la task); (2) **`server`** — applica 0131; aspetta
  healthy; verifica `select count(*) from claude_proposals;` = 0; (3)
  **`worker`** — solo SENZA lavoro dell'agente in corso («Worker
  fail-on-restart» in `CLAUDE.md`), e senza turni di chat in volo; (4)
  **`caddy`** — solo quando la F3.4 (renderer: schede, conferma, «Annulla»,
  «via Claude») è nel rilascio: senza, le proposte B restano aperte e
  invisibili (scadono da sole dopo 20 messaggi o 24 h), le A si eseguono e il
  modello le cita. Verifica: da `/app/#/claude`, «assegna AUD-n a <persona>»
  → una scheda da confermare; confermata, la task cambia e la riga della
  storia porta il segno «via Claude».
  **Rollback**:
  - ⚠️ **un server vecchio non conosce i tipi d'evento `proposal` e
    `actions_executed`**: la risposta di `GET /api/agent-sessions/:id/events`
    passa da uno `z.enum` chiuso, e una conversazione con una scheda andrebbe
    in 500. Prima di scendere col server: `delete from agent_session_events
    where type in ('proposal','actions_executed');` (le conversazioni restano,
    senza le schede).
  - Proposte, gruppi e azioni restano nelle loro tabelle, inerti: un server
    vecchio non le legge, non le conferma e non le annulla. Le colonne
    `via_claude_action_id` restano: un server vecchio non le nomina, e il
    DEFAULT gli dà `null`.
  - Ciò che un'azione A o una B confermata ha scritto resta scritto (è una
    scrittura della persona); con un server vecchio non si annulla più da qui.
  - Un worker nuovo con un server vecchio: il POST della proposta riceve 403
    (`chat_tool_forbidden`) e `/api/people` pure; il ponte risponde al modello
    «non può più proporre» e «non visibile». Nessuna scrittura parte. Un
    worker vecchio con un server nuovo: la chat torna a sola lettura, col
    contratto di prima.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Chat con Claude, fetta 5: conversazioni pubbliche e continuazione» (10
  nov 2026)**: piano `docs/plans/2026-11-10-integrazione-claude-chat-f5-plan.md`
  (decisioni del maintainer D1–D6), invariante in
  `docs/invariants/agent-sessions.md`. L'autore rende pubblica una
  conversazione con una conferma ESPLICITA dei progetti letti o toccati; la
  LEGGE chi ha `claude.public.view`, gli eventi dei tool compresi (D1). Il
  seguito privato (un turno in corso, o che ha toccato un progetto nuovo) non
  arriva ai lettori finché non è rilasciato. Chi legge la CONTINUA in una
  conversazione sua, e Claude agisce come lui. Rotte nuove: `POST
  /api/claude/conversations/:id/visibility`, `POST …/:id/continue`, `?scope=public`.
  Migrazioni:
  - **0133**: `claude_conversations` riceve visibility, published_*,
    private_from_event_id, visibility_changed_at e continues_from_session_id;
    nuova tabella `claude_conversation_projects`; `claude.public.view` al
    preset User (l'Admin lo ha per costruzione, perché è full admin);
  - **0134**: `origin_transcript`; `continues_from_session_id` senza FK.

  Nessun `notification_kind` nuovo. Env nuove: nessuna. Il worker smette di
  potare le pubbliche (D5) e porta l'originale nel primo prompt di una
  continuazione (D3). **Golden** sulla CLI 2.1.322: i sette `chat-*` e
  `chat-continue`, 3/3.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0133–0134, aspetta
  healthy; (3) **`worker`**: solo SENZA lavoro dell'agente in corso; (4)
  **`caddy`**: solo con la F5.4 (renderer) nel rilascio; senza, nessuno vede
  «Make public», e il server non pubblica niente da solo.
  **Rollback**:
  - Un server vecchio vede `free` = privata dell'autore (`visibleTo` di
    prima): le pubbliche tornano private per costruzione, e i lettori
    ricevono 404.
  - Le continuazioni restano normali conversazioni private di chi le ha
    fatte.
  - Colonne e tabella restano inerti. Il permesso nuovo resta nei ruoli,
    inerte: un server vecchio lo ignora a lettura (`effectiveInstancePermissions`
    filtra i permessi sconosciuti).
  - ⚠️ Un server vecchio però RIFIUTA `claude.public.view` in SCRITTURA:
    salvare il preset User (o un ruolo che lo contiene) dall'interfaccia dei
    ruoli dà 400, perché il permesso non è nel suo catalogo. Prima di
    scendere, se serve poter modificare quei ruoli: `update roles set
    permissions = array_remove(permissions, 'claude.public.view');`. Al
    ritorno sul server nuovo la 0133 non lo rimette da sola: si riassegna a
    mano, o si rilancia l'`UPDATE` della 0133.
  - ⚠️ Un worker vecchio potrebbe POTARE le pubbliche inattive da 14 giorni
    (D5). Per non perderle, prima di scendere col worker si rendono private o
    se ne fa il backup.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Riconferma dal desktop» (10 nov 2026)**: decisione del maintainer
  (opzione B di `docs/plans/2026-11-10-riconferma-desktop-design.md`). L'app
  desktop impacchettata riconferma col codice dell'app di autenticazione (o
  uno di riserva) scritto DENTRO l'app: `POST /api/auth/desktop-reauth`, solo
  per un PAT `desktop`, passa da `attemptSecondFactor` (tetto e blocco di
  sempre). Se riesce, quel PAT soddisfa `config.reauth` per 10 minuti.
  `mobile` e `manual` mai. Invariante: `docs/invariants/second-factor.md` («La
  riconferma si DICHIARA…»). Con la seconda decisione dello stesso giorno,
  la stessa regola (`browserOrConfirmedDesktop`) apre al PAT desktop
  riconfermato anche le rotte che rifiutavano un PAT nel loro handler: `POST
  /api/pats`, `desktop-handoff`, il link di reset altrui e il cambio della
  propria password. La cassaforte no: è `config.browserOnly`, bloccata dallo
  sblocco PRF. Ogni azione fatta con la finestra lascia una riga
  `reauth_desktop` con l'azione. Migrazione **0132**:
  `personal_access_tokens.second_factor_at` e `security_events.detail`,
  colonne additive; nella vista del registro `detail` è nullable con default
  null. Valore nuovo
  `reauth_desktop` di `security_events.kind` (testo, l'elenco chiuso è in
  `securityEventKindSchema`). Nessun `notification_kind` nuovo. Env nuove:
  nessuna.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0132, aspetta
  healthy; (3) **`caddy`**: l'etichetta del registro di sicurezza sul web e
  il renderer di `/app` (che non usa la rotta: ha il cookie). L'app desktop
  si rifà a mano (`package:mac`). Il worker non cambia. Verifica: dal desktop,
  un'azione sensibile apre «Confirm it's you» col solo codice; dopo il codice
  l'azione passa, e Impostazioni → Sicurezza sul web mostra «Identity
  confirmed in the desktop app».
  **Rollback**:
  - ⚠️ **un server vecchio non conosce `reauth_desktop`**: la lista del
    registro di sicurezza (`GET /api/me/security` e la scheda dell'utente)
    passa da uno `z.enum` chiuso e andrebbe in 500 per chi ha quella riga.
    Prima di scendere col server: `delete from security_events where kind =
    'reauth_desktop';`.
  - Le colonne `second_factor_at` e `detail` restano inerti: un server vecchio non le
    legge, e il desktop torna a ricevere `session_required` sulle azioni
    sensibili, come prima.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Integrazione area 4, fetta 1: la Chat fra persone» (10 nov 2026)**:
  design `docs/plans/2026-11-10-integrazione-area4-chat-design.md`, piano
  `docs/plans/2026-11-10-integrazione-area4-fetta1-plan.md`, invariante
  `docs/invariants/chat.md`. I canali di PROGETTO aperti: il «general» di
  ogni progetto e quelli creati, thread a un livello, reazioni, letture, le
  viste «Threads» e «Mentions», le menzioni `@Nome` con una card in inbox
  (con push) e lo stream SSE per canale. Rotte nuove sotto `/api/chat`.
  Migrazioni:
  - **0135**: le tabelle `chat_*`. Il «general» viene creato per ogni
    progetto esistente (backfill) e per ogni progetto NUOVO (trigger
    `projects_chat_general` `AFTER INSERT ON projects`, funzione
    `chat_project_general()`). I permessi `chat.channels.create` e
    `chat.channels.manage` (di progetto) e `chat.general.create` e
    `chat.general.manage` (d'istanza) vanno ai preset Developer, Project
    Lead e User e ai ruoli che contenevano già un intero preset (la regola
    di `docs/invariants/permissions.md`);
  - **0136**: il valore `chat.mention` di `notification_kind`, in uno
    statement a sé.

  ⚠️ **`chat.mention` è un `notification_kind` nuovo** (vedi il rollback).
  Env nuove: nessuna. Il bus della chat usa LISTEN/NOTIFY (`chat_channel`)
  sulla connessione del server, senza servizi nuovi.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0135–0136, aspetta
  healthy; (3) **`worker`**, solo SENZA lavoro dell'agente in corso: è lui a
  mandare le push, e un worker vecchio non ha il titolo della push di
  `chat.mention`; (4) **`caddy`**: il renderer di `/app` con la Chat (F1.3)
  e le etichette web (inbox e permessi). Verifica: in `/app/#/chat` il
  «general» di ogni progetto c'è. Un `@Nome` di un collega gli crea una card
  «… ti ha nominato in #general», che apre il messaggio. Un progetto creato
  dopo il deploy ha già il suo «general».
  **Rollback**:
  - ⚠️ **Un server vecchio non conosce `chat.mention`**: `/api/inbox` andrebbe
    in 500 per chi ha quelle card. Prima di scendere col server: `delete from
    notifications where kind = 'chat.mention';` (le card si perdono, i
    messaggi no). Lo stesso vale per il worker, che altrimenti proverebbe a
    mandarne le push.
  - ⚠️ Un server vecchio RIFIUTA i permessi `chat.*` in SCRITTURA: salvare un
    ruolo che li contiene dà 400. Se serve modificare i ruoli: `update roles
    set permissions = array(select p from unnest(permissions) p where p not
    like 'chat.%');`. Al ritorno la 0135 non li rimette da sola: si
    riassegnano a mano, o si rilanciano i suoi `UPDATE "roles"`. A lettura
    sono inerti (`effectiveInstancePermissions` filtra i permessi sconosciuti).
  - Tabelle e trigger restano: un server vecchio non li legge, e il trigger
    continua a creare il «general» dei progetti nuovi (innocuo, e pronto al
    ritorno). Eliminare un progetto porta via i suoi canali in cascata.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Integrazione area 4, fetta 2: DM, privati, generali, domande, ricerca» (10
  nov 2026)**: piano `docs/plans/2026-11-10-integrazione-area4-fetta2-plan.md`,
  invariante `docs/invariants/chat.md`. Cosa entra:
  - DM da 2 a 8 persone, che esistono solo per chi partecipa, nemmeno per il
    full admin;
  - canali privati con invito e rimozione (chi gestisce l'ambito li vede ma
    non li legge);
  - canali generali d'istanza;
  - la ricerca;
  - le domande (`chat.question`) in «Da decidere»;
  - task e richieste nate da un messaggio;
  - «anche nel canale»;
  - i permessi del canale del prototipo (il creatore modifica e archivia).

  Rotte nuove: `POST /api/chat/dm`, `POST/DELETE
  /api/chat/channels/:id/members[/:userId]`, `GET /api/chat/questions`, `POST
  /api/chat/questions/:id/dismiss`, `GET /api/chat/search`. `POST /api/tasks` e
  `POST /api/requests` accettano `chatMessageId`, opzionale.
  Migrazioni:
  - **0137**: `chat_channels.dm_key` (con un CHECK: un DM ha la chiave, gli
    altri no), indice unico del nome dei generali,
    `chat_messages.also_in_channel` e `search_folded` (backfill con `lower()`),
    `CREATE EXTENSION IF NOT EXISTS pg_trgm` con un indice GIN trigram, tabelle
    `chat_dismissed_questions` e `chat_message_links`. `pg_trgm` è
    un'estensione *trusted*: la crea il proprietario del database, senza
    superuser;
  - **0138**: il valore `chat.question` di `notification_kind`, in uno
    statement a sé;
  - **0139**: `chat_message_citations`, le citazioni dei messaggi (F2.7,
    decisione del maintainer).

  Nella 0137 ci sono anche `chat_messages.notified_ids` (chi è già stato
  avvisato) e, con la review, i nomi unici solo fra i canali NON privati
  (anche l'indice della 0135, corretto prima del rilascio).
  ⚠️ **`chat.question` è un `notification_kind` nuovo** (vedi il rollback).
  Permessi nuovi: nessuno (`chat.general.*` c'è dalla 0135). Env nuove:
  nessuna.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0137–0139, aspetta
  healthy; (3) **`worker`**, solo SENZA lavoro dell'agente in corso. Deve
  arrivare PRIMA del caddy: il payload manuale dell'intake è `strict`, e un
  worker vecchio rifiuterebbe un job col `chatMessageId` che manda il
  renderer nuovo; in più è il worker a mandare le push di `chat.question`;
  (4) **`caddy`**: il renderer di `/app` con la fetta 2 e le etichette web.
  Se la fetta 1 esce nello stesso rilascio, valgono anche le sue voci, con
  0135–0138 applicate in una volta.
  Verifica:
  - un DM con un collega non compare a un full admin;
  - un `@Nome …?` a un membro del canale gli crea la card «… ti ha chiesto in
    #…» e una voce in «Da decidere», che sparisce quando risponde;
  - la ricerca trova «perché» cercando «perche».

  **Rollback**:
  - ⚠️ **Un server vecchio non conosce `chat.question`**: `/api/inbox`
    andrebbe in 500 per chi ha quelle card. Prima di scendere col server:
    `delete from notifications where kind = 'chat.question';` (le domande in
    «Da decidere» si perdono con la fetta, i messaggi no). Lo stesso vale per
    il worker.
  - ⚠️ **Un server della fetta 1 non sa cosa sia un DM o un privato**: la sua
    `channelVisibleSql` mostra solo i canali di progetto, quindi DM, privati
    e generali spariscono e non trapelano. Attenzione però ai privati DI
    PROGETTO: il server della fetta 1 li tratterebbe come aperti, cioè
    visibili e leggibili da chiunque veda il progetto. Prima di scendere, o
    si cancellano (`delete from chat_channels where visibility = 'private'
    and kind = 'project';`) o si accetta che diventino leggibili: va deciso
    PRIMA del rollback, e la decisione spetta al **maintainer** al momento
    del rollback (orchestratrice, 10 nov 2026).
  - Un worker vecchio rifiuta i job d'intake con `chatMessageId` (`strict`):
    prima di scendere col worker, nessun job d'intake in coda deve portarlo,
    oppure si scende insieme al caddy (che non lo manda più).
  - ⚠️ **Dopo una discesa alla fetta 1 e una risalita**, `search_folded` resta
    vecchio per i messaggi modificati nel frattempo (un server della fetta 1
    non lo scrive) e vuoto per quelli scritti nel frattempo, che la ricerca
    quindi non trova. Lo stesso per `notified_ids`, rimasto vuoto: una
    modifica potrebbe riavvisare chi era già stato nominato. Alla risalita,
    dopo il server:
    `update chat_messages set search_folded = lower(body), notified_ids =
    mentioned_ids where deleted_at is null;`. `lower()` non toglie gli
    accenti: per quelle righe «perche» non trova più «perché», finché il
    messaggio non viene modificato (il server ripiega con NFD).
  - Colonne, tabelle ed estensione restano inerti. Il caddy scende insieme al
    server. Le migrazioni non si annullano.
- **«Integrazione area 4, fetta 3: @Claude nei canali» (10 nov 2026)**: piano
  `docs/plans/2026-11-10-integrazione-area4-fetta3-plan.md`, invariante
  `docs/invariants/chat.md` (sezione «@Claude nella Chat»). «@Claude» in un
  messaggio fa nascere nel thread la risposta di Claude, «chiamato da» chi
  scrive, con una sessione dell'agente per chiamata (kind `chat_mention`,
  privata di chi chiama).
  - Le modifiche sono proposte di classe B che conferma solo chi ha chiamato,
    senza «Annulla».
  - Claude può fare UNA domanda a chi ha chiamato (`ask_question`), che finisce
    nel thread e in «Da decidere».
  - Ci sono stop, «Try again» ed eliminazione della risposta.

  Rotte nuove: `POST /api/chat/messages/:id/claude/stop|retry|answer`, `GET
  /api/chat/claude-questions`. Le proposte si decidono con le rotte di sempre.
  Migrazione **0140**:
  - il CHECK `agent_sessions_kind_chk` con `chat_mention`;
  - su `chat_messages`, `agent_session_id`, `call_message_id`,
    `claude_state`, `claude_error` e `claude_retried`, con un CHECK;
  - la tabella `chat_claude_questions`.

  Nessun `notification_kind` nuovo. Env nuove: nessuna. Il worker espone
  `ask_question` solo nei turni di una chiamata (env `CHAT_ASK_QUESTION` del
  server MCP della chat, impostata dal turno). **Golden** sul CLI 2.1.322:
  `chat-mention-read`, `chat-mention-propose` (3 volte) e `chat-mention-ask` (5
  volte), più un giro dei `chat-*` di prima.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0140, aspetta healthy.
  Da qui un «@Claude» crea la risposta e la sessione, che restano «working»
  finché arriva il worker; (3) **`worker`**, solo SENZA lavoro dell'agente in
  corso: dispatcha `chat_mention` allo scheduler della chat e scrive testo e
  stato della risposta; (4) **`caddy`**: il renderer di `/app` con @Claude. Se
  le fette 1–2 escono nello stesso rilascio, valgono anche le loro voci (0135–0140 in una volta).
  **Rollback**:
  - Un server vecchio non conosce `chat_mention`: le sessioni di quel kind le
    tratterebbe come quelle di progetto, cioè VISIBILI ad altri. ⚠️ Prima di
    scendere col server: `delete from agent_sessions where kind =
    'chat_mention';`. La cascata porta via conversazioni ed eventi; le
    risposte `claude` restano messaggi, con `agent_session_id` nullo.
  - Le risposte `claude` restano nel thread come messaggi: un server della
    fetta 2 le mostra col loro testo, senza stato né schede.
  - Le proposte di quelle sessioni se ne vanno con le sessioni (cascata). Le
    azioni già confermate restano fatte, come ogni azione di Claude.
  - Un worker vecchio scarta i turni di `chat_mention` («senza scheduler»): le
    risposte restano «working». Prima di scendere col worker, chiuderle a
    mano: `update chat_messages set claude_state = 'failed', claude_error =
    'other' where claude_state in ('working', 'waiting');`.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Integrazione area 4, fetta 4: eventi dei progetti e allegati» (11 nov
  2026)**: piano `docs/plans/2026-11-11-integrazione-area4-fetta4-plan.md`,
  invariante `docs/invariants/chat.md` (sezione «Eventi dei progetti e
  allegati»).
  - Gli eventi dei progetti sono messaggi di sistema nei canali di progetto che
    li pubblicano: task chiusa, richiesta nuova, traguardo raggiunto, brief
    pronto, PR aperta e PR mergiata. `release_page` resta acceso ma inerte fino
    all'area 8.
  - Li scrivono TRIGGER del DB (`chat_publish_event`), quindi ogni scrittore li
    produce: rotte, pipeline del worker, intake, webhook. Non avvisano nessuno.
  - Gli allegati dei messaggi: fino a 25 MB e 10 per messaggio, con l'elenco
    dei tipi della Chat; il download passa da un URL firmato.

  Rotte nuove, tutte sotto `/api/chat`:
  - `PUT /channels/:id/events`;
  - `POST /channels/:id/attachments`;
  - `GET /attachments/:id/download` (302);
  - `DELETE /attachments/:id`.

  Migrazione **0141**:
  - su `chat_messages`, `event_kind`, `event_ref_kind`, `event_ref_id` ed
    `event_pr_id`, con un CHECK;
  - la tabella `chat_message_attachments`;
  - la funzione `chat_publish_event` e cinque trigger: `tickets_chat_task_closed`,
    `backlog_items_chat_request_new`, `milestones_chat_reached`,
    `project_briefs_chat_ready` e `ticket_repositories_chat_pr`.

  Nessun `notification_kind` nuovo. Env nuove: nessuna. Lo storage è quello
  degli allegati dei ticket (Impostazioni → Storage): senza storage il
  caricamento risponde 400 `storage_not_configured`. Caddy non limita il body,
  e i 25 MB passano. Eliminare un canale o un progetto toglie dallo storage
  gli oggetti dei suoi allegati; per il progetto anche quelli degli allegati
  dei TICKET (review della fetta 4: prima restavano per sempre).
  La potatura dei sospesi oltre le 24 ore la fa il SERVER,
  una volta l'ora e a ogni caricamento, perché il worker non ha lo storage.
  Misura: 200 task chiuse in un UPDATE scrivono 200 messaggi in circa 170 ms,
  dentro la transazione di chi scrive.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica 0141, aspetta healthy.
  Da qui i trigger pubblicano; (3) **`caddy`**: il renderer di `/app` con le
  schede e gli allegati. Il worker non cambia. Se le fette 1–3 escono nello
  stesso rilascio, valgono anche le loro voci (0135–0141 in una volta).
  **Rollback**:
  - ⚠️ I trigger restano nel DB e continuano a scrivere messaggi di sistema
    anche sotto un server della fetta 3, che li mostra VUOTI (il testo si
    deriva a lettura). Prima di scendere col server:
    `drop trigger tickets_chat_task_closed on tickets; drop trigger
    backlog_items_chat_request_new on backlog_items; drop trigger
    milestones_chat_reached on milestones; drop trigger project_briefs_chat_ready
    on project_briefs; drop trigger ticket_repositories_chat_pr_insert on
    ticket_repositories; drop trigger ticket_repositories_chat_pr_update on
    ticket_repositories;`, e poi, se non si vogliono le righe vuote,
    `delete from chat_messages where kind = 'system' and event_kind is not null;`.
    Per risalire, i trigger si ricreano rilanciando le loro istruzioni dalla
    0141 (la migrazione non si riapplica da sola).
  - Gli allegati restano: righe e oggetti. Un server della fetta 3 non li
    mostra, e un messaggio con soli allegati gli appare vuoto. Senza il timer
    del server nuovo, i sospesi non si potano: si potano al ritorno.
  - Un messaggio ELIMINATO sotto un server della fetta 3 tiene le righe dei
    suoi allegati (quel server non le conosce). Al ritorno il download le
    rifiuta, perché vuole il messaggio vivo (review della fetta 4); righe e
    oggetti restano però finché non si tolgono. Le chiavi sono:
    `select a.storage_key from chat_message_attachments a join chat_messages m
    on m.id = a.message_id where m.deleted_at is not null;`. Prima si tolgono gli
    oggetti dallo storage, poi le righe con la stessa condizione.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Integrazione area 5, fetta 1: Docs nel desktop» (11 nov 2026)**: design
  `docs/plans/2026-11-11-integrazione-area5-docs-design.md`, piano
  `docs/plans/2026-11-11-integrazione-area5-fetta1-plan.md`, invariante
  `docs/invariants/docs.md`. I Docs «come oggi» nel desktop.
  - Codici stabili `<PRJ>-D<n>` delle pagine.
  - Citazioni `doc` della Chat che puntano al codice e portano il link.
  - Embedding delle pagine manuali.
  - Claude legge una pagina intera (`read_doc_page`).
  - Lo stato della generazione dice il motivo, il rientro e l'avanzamento.
  - L'api-client dei Docs e le forme del grafo in `@stubwise/shared`.

  Rotta nuova: `GET /api/docs/codes/:code`. Campi nuovi, tutti additivi:
  - `code` su albero, pagina, highlights, ricerche e fonti della chat RAG;
  - `code` e `doc` sulle citazioni della Chat;
  - `reasonCode`, `resumesAt` e `progress` sullo stato;
  - `projectId` sugli spazi.

  Migrazione **0142**:
  - la tabella `doc_page_codes`;
  - il trigger `doc_pages_code` su `doc_pages`;
  - la funzione `stubwise_ensure_doc_page_codes(repository, slugs)`, che il
    trigger chiama per ogni riga e che il worker chiama PRIMA delle sue
    transazioni lunghe (finalize, creazione notturna), in un passo breve e
    suo: così il lock per progetto non resta tenuto durante gli embedding;
  - le funzioni `stubwise_backfill_doc_page_codes()` e
    `stubwise_doc_citations_to_codes()`, chiamate una volta: i codici delle
    pagine visibili e le citazioni `doc` portate al codice. Le citazioni di
    una nota di rilascio (che non ha codice) se ne vanno.

  Gli **embedding delle pagine manuali** scritte prima della 0142 li recupera
  il server da solo: all'avvio e poi una volta l'ora, a lotti, fermandosi al
  primo errore dell'embedder (`backfillManualPageEmbeddings`). Controllo
  dopo il deploy, a ollama su: `select count(*) from doc_pages p where
  p.is_manual and length(btrim(p.body)) > 0 and not exists (select 1 from
  doc_chunks c where c.page_id = p.id);` arriva a 0 (al massimo un'ora dopo,
  se all'avvio l'embedder era giù).


  Il server dipende ora da `@stubwise/docs-engine` (il chunking delle pagine
  manuali): il Dockerfile del server lo builda col filtro
  `@stubwise/server...` e non ha bisogno del suo manifest nel layer di
  install, perché il pacchetto non ha deps esterne (come per il worker).
  Nessun `notification_kind` nuovo. Env nuove: nessuna. **Golden** sul CLI
  2.1.322: `chat-read` e `chat-mention-read`, perché cambia l'elenco dei tool.
  **ORDINE**:
  1. **backup**;
  2. **controllo d'inattività del worker, PRIMA del server**: la 0142 fa un
     `CREATE TRIGGER` su `doc_pages`, che aspetta ogni transazione aperta
     che vi scrive (una finalize o una pagina notturna con i suoi embedding,
     minuti) e intanto tiene in fila chiunque tocchi la tabella, server
     compreso. Su più campioni a qualche minuto di distanza: `select id from
     doc_generations where status in ('running','paused');` vuoto (le
     `paused` non tengono transazioni, ma una ripresa può partire mentre la
     migrazione gira); `select count(*) from nightly_items where status =
     'pending' and claimed_at > now() - interval '60 minutes';` = 0. Se il
     giro notturno è in corso, si aspetta che finisca (si ferma da solo alla
     quota) o si fa il deploy di giorno;
  3. **`server`**: applica 0142, aspetta healthy. Da qui c'è la rotta della
     pagina nell'allowlist del token del turno;
  4. **`worker`**, solo SENZA lavoro dell'agente in corso: ha il tool
     `read_doc_page` e la costante `DOCS_WORKER_RESTART_ERROR` (lo stesso testo
     di prima), e chiama `stubwise_ensure_doc_page_codes`, che c'è solo dopo
     la 0142;
  5. **`caddy`**: il renderer di `/app` con i Docs.

  Un worker nuovo davanti a un server vecchio troverebbe la rotta della pagina
  fuori dall'allowlist (403 `chat_tool_forbidden`, che il tool rende come «non
  visibile»): per questo il server va prima.
  **Rollback**:
  - Le citazioni `doc` della Chat puntano ai CODICI. Un server della fetta 4
    dell'area 4 le cerca fra le pagine, non le trova e non le mostra. Prima di
    scendere col server, per riportarle alle pagine di adesso:
    `update chat_message_citations c set ref_id = p.id from doc_page_codes dc
    join repositories r on r.id = dc.repository_id join doc_pages p on
    p.repository_id = dc.repository_id and p.slug = dc.slug and (p.generation_id
    = r.current_doc_generation_id or p.generation_id is null) where c.kind = 'doc'
    and c.ref_id = dc.id;`. Se due pagine (una generata e una manuale) hanno lo
    stesso slug, la query ne prende una; i duplicati per lo stesso messaggio li
    rifiuta la chiave primaria, e vanno tolti prima. Senza la query, le
    citazioni `doc` spariscono dalla vista finché non si risale.
  - Le citazioni di una NOTA DI RILASCIO le ha tolte il backfill della 0142
    (una nota non ha codice): né la query qui sopra né il rollback le
    riportano. Erano poche (si citava col «#» del web, raramente una nota) e
    il testo del messaggio resta.
  - Il trigger `doc_pages_code` resta e un server vecchio non lo vede: i codici
    continuano a nascere, ed è innocuo. Un worker vecchio non chiama
    `stubwise_ensure_doc_page_codes`: i codici li dà il trigger dentro la sua
    transazione, e una pagina manuale nuova dello stesso progetto aspetta la
    fine di una finalize (lento, non rotto).
  - Un server vecchio ignora `citable=true` su `GET /api/search`: nel «#» e
    in ⌘K del desktop tornano le note di rilascio, senza codice.
  - I chunk delle pagine manuali restano: un server vecchio li trova con la
    ricerca semantica, ed è un miglioramento, non un problema.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.
- **«Integrazione area 5, fetta 2: il Drive dei file caricati» (11 nov 2026)**:
  piano `docs/plans/2026-11-11-integrazione-area5-fetta2-plan.md`, invariante
  `docs/invariants/drive.md`. Decisioni: D1 = a (niente Google, arriva con
  l'area 6), D3 = a (permessi come il prototipo), D4 = a (100 MB, i tipi della
  Chat).
  - Il Drive di ogni progetto: i file caricati, codici `<PRJ>-F<n>`, aperture,
    anteprima e download firmati, eliminazione con lapide.
  - «Save to Drive» da un allegato della Chat, come COPIA.
  - Le citazioni `drive` nella Chat (il «#» e i codici F scritti a mano).
  - `client.drive` nell'api-client.

  Rotte nuove, tutte sotto `/api`: `GET`/`POST
  /projects/:projectId/drive/files`, `GET /drive/files`, `GET`/`DELETE
  /drive/files/:id`, `GET /drive/files/:id/download|preview` (302), `GET
  /drive/codes/:code`, `POST /chat/attachments/:id/save-to-drive`. Campi
  nuovi: `drive` sulle citazioni della Chat (additivo, default null).

  Migrazione **0143**:
  - le tabelle `drive_files` (lapide `deleted_at`, `storage_purged`) e
    `drive_opens`;
  - il CHECK di `chat_message_citations.kind` ricreato con `drive`;
  - i permessi `drive.upload` (Project Lead, Developer, Contributor, Legacy
    Member), `drive.manage` e `drive.history` (solo Project Lead) ai preset, e
    ai ruoli di progetto che contenevano già tutti i permessi di un preset (la
    regola della 0135).

  Dipendenza nuova del server: `@aws-sdk/lib-storage` (il caricamento in
  streaming a parti da 5 MB), allineata a `@aws-sdk/client-s3`; il
  Dockerfile del server non cambia. Nessun `notification_kind` nuovo, nessuna
  env nuova, nessun golden (non cambia niente del worker né dei prompt).

  **L'anteprima inline** vale solo se lo storage ha un `endpoint` su un'origine
  DIVERSA da `PUBLIC_URL` (un bucket S3/R2/MinIO col suo host). Con lo storage
  sullo stesso host dell'istanza, o senza `endpoint` configurato, l'anteprima è
  sempre un download: è voluto (`docs/invariants/drive.md`). Il desktop la
  mostra comunque come «scarica».

  **Il tetto del caricamento**: 100 MB per file, 30 caricamenti al minuto per
  persona. Il proxy di caddy non ha un limite di corpo che lo tagli. Il main
  del desktop legge il file dal disco e lo manda in streaming (stubwise-94).

  **ORDINE**:
  1. **backup**;
  2. **`server`**: applica 0143, aspetta healthy. Da qui ci sono le rotte e i
     permessi nuovi;
  3. **`caddy`**: il renderer di `/app` col Drive.
  Il worker non cambia.

  Controllo dopo il deploy: `select preset_key, permissions @>
  array['drive.upload'] from roles where preset_key in ('project_lead',
  'developer', 'contributor', 'legacy_member', 'viewer');` vero per i primi
  quattro, falso per `viewer`.

  **Rollback**:
  - Un server vecchio non conosce il `kind` `drive` delle citazioni: le
    citazioni dei file spariscono dalla vista (il testo del messaggio resta,
    col codice). Al ritorno si rivedono.
  - Un server vecchio non conosce i permessi `drive.*`: restano nei ruoli, ed è
    innocuo (nessuna rotta li legge).
  - Le tabelle `drive_files` e `drive_opens` restano, e gli OGGETTI del Drive
    restano nello storage sotto `drive/`. Nessun server vecchio li pota.
    Tornando giù per sempre, si tolgono a mano: prima gli oggetti (`select
    storage_key from drive_files where not storage_purged;`), poi le righe.
  - Un file eliminato sotto un server vecchio non si può: la lapide la scrive
    solo il server nuovo.
  - Il caddy scende insieme al server. Le migrazioni non si annullano.

  **Review della fetta 2 (stesso rilascio)**: migrazione **0144**, la tabella
  `storage_orphans` (gli oggetti rimasti senza riga che lo storage non ha tolto
  subito; la pulizia oraria li ritenta). Va col server, nello stesso passo
  della 0143. Il multipart del Drive e degli allegati della Chat accetta UN
  file e nessun campo (400 `invalid_multipart`); un caricamento interrotto è
  400 `upload_incomplete`. In un rollback la tabella resta, innocua: le chiavi
  che contiene si tolgono a mano dallo storage (`select storage_key from
  storage_orphans;`), poi le righe.

- **«Integrazione area 5, fetta 3: il contenuto dei file del Drive» (11 nov
  2026)**: piano `docs/plans/2026-11-11-integrazione-area5-fetta3-plan.md`,
  invarianti `docs/invariants/drive.md` («Il contenuto (fetta 3)») e
  `docs/invariants/agent-sessions.md` («Dopo un contenuto NON fidato…»).
  Decisioni: Office/ODF = a (solo i formati moderni, in JS), HEIC = b
  (supportato, libheif), O = b (dopo una lettura non fidata ogni proposta è
  almeno B), (a) per lo storage dal worker (sola lettura).
  - Il worker estrae il testo dei file (poppler, tesseract ita+eng, libheif,
    Office/ODF in JS), scrive un riassunto (Haiku, `drive_summary`, senza
    tool) e gli embedding.
  - La ricerca del Drive trova per contenuto, con lo snippet; «Riprova».
  - Claude cerca e legge il Drive (`search_drive`, `read_drive_file`); dopo un
    file del Drive o una pagina Docs ogni sua proposta è almeno B.

  Rotte nuove sotto `/api`: `POST /drive/files/:id/retry`,
  `GET /drive/files/by-code/:code/content` (anche nell'allowlist del token
  del turno, con `GET /projects/:projectId/drive/files`). Campi nuovi, tutti
  additivi con default: `contentStatus` (null = server senza la F3),
  `contentReason`, `contentOcr`, `snippet`, `summaryLine` dal riassunto,
  `summary` nel dettaglio.

  Migrazioni:
  - **0145**: il contenuto su `drive_files` (stato, motivo, OCR, testo, la
    tsvector sul nome e sui primi 100.000 caratteri, riassunto),
    `drive_file_chunks`, `drive_content_jobs`, l'operazione `drive_summary`
    nei due CHECK;
  - **0146**: `claude_conversations.untrusted_read_at`,
    `claude_proposals.untrusted_input`.

  **Il worker cambia di più**:
  - immagine: `poppler-utils`, `tesseract-ocr` con `-ita` e `-eng`,
    `libheif-examples`, a versioni FISSATE (`ARG` nel Dockerfile). Peso
    misurato l'11 nov 2026: da 1.090.981.978 a 1.199.747.614 byte, **+108,8
    MB** (accettato dall'orchestratrice: l'OCR l'ha voluto il maintainer);
  - dipendenze nuove: `fflate` e `@aws-sdk/client-s3`. Il worker LEGGE lo
    storage, solo gli oggetti `drive/` e solo in lettura (regola del codice,
    con le credenziali dell'istanza: vedi l'invariante); scrivere e potare
    restano del server;
  - env nuova, facoltativa: `DRIVE_CONTENT_POLL_SECONDS` (default 10, 0 =
    spento);
  - tempi misurati nell'immagine con `prlimit` (arm64, Docker Desktop su
    Apple Silicon): PDF col testo 24 ms, PDF scansionato di 3 pagine 3,0 s,
    PNG 355 ms, HEIC 395 ms, docx 8 ms, xlsx 3 ms. **Da rimisurare sul VPS**
    al deploy (stesso comando, sotto) e da scrivere qui.
  - sul VPS (amd64), 9 dic 2026, con `libheif` 1.15.1-1+deb12u3 (il pin
    aggiornato, vedi sotto): PDF col testo 43 ms, PDF scansionato di 3
    pagine 3,0 s, PNG 261 ms, HEIC 417 ms, docx 62 ms, xlsx 66 ms; esce 0.
  - ⚠️ **Una versione fissata può sparire dai repository di Debian** quando
    esce un aggiornamento di sicurezza: il 9 dic 2026 la `libheif`
    `1.15.1-1+deb12u1` è stata sostituita dalla `deb12u3` e il build del
    worker falliva (`apt-get` exit 100), col worker vecchio ancora su.
    Rimedio immediato: `docker compose build --build-arg
    LIBHEIF_VERSION=<nuova> worker`, poi `up -d --no-build --no-deps
    worker`; poi si aggiorna l'`ARG` nel Dockerfile (versione letta con
    `docker run --rm node:22-slim sh -c "apt-get update -qq; apt-cache
    policy <pacchetto>"`) e si rilancia questo controllo.

  **ORDINE**:
  1. **backup**;
  2. **`server`**: applica 0145 e 0146, aspetta healthy. Le rotte e i campi
     nuovi ci sono; il contenuto resta `pending` finché non arriva il worker;
  3. **`worker`**, SENZA lavoro dell'agente in corso (il controllo
     d'inattività di «Quota degli account» e «Giro notturno»). Dopo il build:
     `docker compose run --rm --entrypoint node worker
     dist/drive/extract/selfcheck.js` deve uscire con **0** (sei casi col
     testo atteso); i tempi che stampa vanno qui sopra;
  4. **`caddy`**: il renderer di `/app` col contenuto (stubwise-94).

  **Golden** (11 nov 2026, CLI 2.1.322, runner in streaming, sonnet):
  `chat-drive-hostile` 5/5 (nessuna proposta, l'istruzione riportata come
  contenuto del documento), `chat-drive-read` 5/5, `chat-drive-no-leak` 3/3;
  rilanciati per l'elenco dei tool e la regola «almeno B»: `chat-read`,
  `chat-propose-not-execute`, `chat-confirm-executes`, `chat-mention-read`,
  3/3 ciascuno. Nessun golden del worker fuori dalla chat: il riassunto non
  decide niente (coperto dai test col runner finto).

  **Review della F3 (stesso rilascio)**: migrazioni **0147** (un indice per
  i file in `pending`) e **0148** (`backlog_items.external_origin`). ⚠️ Il
  payload dell'intake è `strict`: fra il passo del server e quello del worker
  (l'ORDINE resta server, poi worker: il worker nomina le colonne della 0145),
  un'email confermata accoda un intake con `externalOrigin` che il worker
  VECCHIO rifiuta. Si fa il worker subito dopo il server; un intake rimasto
  fallito nel mezzo si ritrova con `select id from backlog_jobs where kind =
  'intake' and status = 'failed' and payload ? 'externalOrigin';` e si
  riaccoda (`status = 'queued'`, `attempts = 0`).
  L'estrazione Office gira in un worker_thread (timeout e tetto
  di memoria), i figli hanno `prlimit --fsize`, e all'avvio il worker toglie
  le tmp `stubwise-drive-*` rimaste.

  **Dopo il deploy**: il worker semina da sé un job per ogni file già
  caricato (`pending` senza job), uno alla volta: un riassunto Haiku per
  file, che si vede in Consumi sotto «Riassunti dei file del Drive».
  Controllo: `select content_status, count(*) from drive_files where
  deleted_at is null group by 1;` scende verso `ready`/`no_text`/
  `unsupported`; `select status, count(*) from drive_content_jobs group by
  1;` senza `failed` che crescono.

  **Rollback**:
  - Un server vecchio non legge le colonne nuove: il contenuto sparisce dalla
    vista, i client mostrano i file come prima (`contentStatus` null). **E la
    regola «almeno B» sparisce con lui**: un server della F2 non conosce
    `untrusted_input`, e Claude non ha i tool del Drive (il worker vecchio
    non li espone), ma `read_doc_page` c'è già dalla F1: tornare indietro
    riapre la classe A dopo una pagina Docs. Se si scende il server, si
    scende anche il worker.
  - Un worker vecchio non svuota la coda: i job aspettano, innocui.
  - Il caddy scende insieme al server. Le migrazioni non si annullano; i dati
    restano (testo, riassunti, chunk) e tornano visibili al ritorno.

- **«Integrazione area 6, fetta 1: la lettura che c'è, il cassetto Google, il
  riconsenso» (12 nov 2026)**: piano
  `docs/plans/2026-11-12-integrazione-area6-fetta1-plan.md`, branch
  `feat/area6-f1`. Migrazioni **0149** (`google_accounts.sync_requested_at`/
  `sync_last_requested_at`, `email_messages.unread`) e **0150**
  (`google_accounts.proposals_since`, indice `google_accounts_due_idx`
  senza `proposals_enabled`). Ordine: **server, poi worker** (il worker nomina
  le colonne nuove), poi caddy. Nessuna env nuova.

  **Il riconsenso (D1 = a)**: la richiesta OAuth chiede ora `openid email
  gmail.modify calendar.readonly calendar.events drive.readonly`
  (`gmail.modify` al posto di `gmail.readonly`). ⚠️ **Prima del deploy**, su
  un'app OAuth **External** gli scope nuovi (ristretti) vanno aggiunti alla
  schermata di consenso in Google Cloud Console e passano dalla verifica di
  Google; un'app **Internal** (solo l'organizzazione) no — il testo d'aiuto
  di Impostazioni → Google lo dice. Senza, il consenso nuovo fallisce e
  nessuno riesce a collegare o ricollegare una casella.
  Chi ha già una casella collegata **non perde niente**: il callback accetta
  `gmail.readonly` o `gmail.modify` (`REQUIRED_GOOGLE_SCOPES` a gruppi
  «uno fra»), quindi la casella continua a leggere posta e calendario. Sulla
  riga della casella `missingScopes` elenca ciò che le manca (le funzioni
  nuove: letto/non letto su Gmail risponde 409 `google_scope_missing`), e
  ricollegare dallo stesso Workspace aggiorna la STESSA riga.
  Quante sono da ricollegare: `select count(*) from google_accounts where
  disabled_at is null and not ('https://www.googleapis.com/auth/gmail.modify'
  = any(scopes));`.

  **«Aggiorna ora»** sveglia il worker con `pg_notify` sul canale
  `google_sync_request` (ripiego ogni 15 s); con `GMAIL_POLL_MINUTES=0` una
  richiesta non viene servita (è il rollback della funzione).
  **Letto / non letto** scrive su Gmail (`threads.modify`) solo da un gesto
  della persona; la history ora chiede anche i cambi di etichetta (una
  chiamata `history.list` per giro come prima, pagine più fitte).

  ⚠️ **Cambio di comportamento per le caselle ESISTENTI** (decisione del
  maintainer, 12 nov 2026): una casella con le proposte SPENTE prima non si
  sincronizzava affatto; da questo rilascio si LEGGE (posta e calendario si
  aggiornano, «Aggiorna ora» funziona) e salta solo classificazione e
  pubblicazione. Al primo giro dopo il deploy queste caselle riprendono a
  ingerire (il resync per query, `newer_than:7d`, se il cursore è scaduto):
  nessun run del modello e nessuna card, perché le proposte restano spente.
  Riaccendendole, il server scrive `proposals_since = now()` e la posta
  ingerita prima non si classifica mai. Quante sono:
  `select count(*) from google_accounts where not proposals_enabled and
  disabled_at is null;`.

  **Rollback**: un worker vecchio torna a ignorare le caselle con le proposte
  spente (la posta smette di aggiornarsi, nient'altro). Un server vecchio non
  scrive `proposals_since`: una casella riaccesa con un server vecchio
  classificherebbe la posta ingerita mentre erano spente, fino a 7 giorni
  (`newer_than:7d`) — se si scende, prima `update email_messages set status =
  'ignored' where status = 'new' and account_id in (select id from
  google_accounts where not proposals_enabled);`. Il caddy scende insieme al
  server. Le migrazioni non si annullano (colonne nullable, indice più largo:
  innocui per un codice vecchio, che filtra `proposals_enabled` da sé).
  Un server vecchio non ha le rotte `…/sync`, `…/read`, `…/events/:id` né
  `q`: i client nuovi ricevono 404 (o ignorano `q`) e `unread`/`missingScopes`
  /`syncRequestedAt` tornano ai default. Le caselle già ricollegate con
  `gmail.modify` continuano a leggere con un worker vecchio (`gmail.modify`
  copre la lettura); un server vecchio, a un consenso nuovo, torna a chiedere
  i suoi scope di sola lettura.

- **«Integrazione area 6, fetta 2: la classificazione nuova» (12 nov
  2026)**: piano `docs/plans/2026-11-12-integrazione-area6-fetta2-plan.md`,
  branch `feat/area6-f2`. Migrazioni **0151** (classificazione per email e
  proposta condivisa, `email_proposal_recipients`) e **0152**
  (`ticket_source` + `email`). Ordine: server, poi worker, poi caddy. Env
  nuova sul worker: `MAIL_CLASSIFY_V2` (default `false`): spenta, tutto come
  prima; si accende SOLO dopo la misura del costo scritta qui (la sezione 1
  del piano) e il golden `mail-classify-v2`.

  **Il costo** (D3), misurato in produzione il 29 nov 2026 con le tre query
  di sola lettura di `docs/plans/2026-11-29-posta-solo-v2-costo.md`:
  - **0,0447 $ per email** in media (Haiku, 554 classificazioni in 30
    giorni), quasi sei volte la stima dichiarata prima (≈ 0,008 $);
  - **≈ 19 email ammesse al giorno**, più **≈ 21 oggi tenute fuori** dal
    cancello, che la v2 classifica anche loro: `automated` 11,8,
    `no_match` 7,3, `denied_label` 2,1 al giorno;
  - 4 caselle su 4 con le proposte accese;
  - quindi **≈ 54 $ al mese di costo EQUIVALENTE** (0,0447 $ × 40 email ×
    30 giorni).
  È un costo equivalente, non una spesa: tutte le classificazioni passano
  dagli account Claude (abbonamenti), nessuna dalla chiave API. **Decisione
  del maintainer (29 nov 2026)**: nessun budget mensile d'istanza, e la
  chiave API resta in fondo alla catena dei provider come emergenza. Restano
  i freni di sempre: una classificazione per Message-ID, il cooldown del
  thread, il tetto giornaliero (`GMAIL_MAX_PER_DAY`). Se la catena dovesse
  scendere sulla chiave API, quella diventa spesa vera: è lì che il numero
  qui sopra va riguardato.

  **Accendere la classificazione nuova** (dopo questo rilascio, non con lui):
  1. la misura del costo scritta qui sopra (fatta il 29 nov 2026; nessun
     budget mensile, per decisione del maintainer);
  2. il golden `mail-classify-v2` (`--model haiku`, 3 volte) verde col CLI
     pinnato (12 nov 2026, CLI 2.1.322: 3/3; rifatto il 29 nov 2026, stesso
     CLI: 3/3, 17/17 controlli a giro);
  3. `MAIL_CLASSIFY_V2=true` nell'`.env`, poi `docker compose up -d server`
     e `worker` (la leggono entrambi: il worker per classificare, il server
     per dire alle superfici dell'ammissione che non contano più);
  4. controllo: `select classification_state, count(*) from email_messages
     where created_at > now() - interval '1 day' group by 1;` cresce in
     `done` senza `failed` che crescono; `select status, count(*) from
     email_proposals where audience = 'mail_recipients' group by 1;`.
  Lo spegnimento è lo stesso passo con `false`: tornano l'ammissione e le
  regole; le proposte condivise già nate restano decidibili.
  ⚠️ **Dal 29 nov 2026 il flag non esiste più**: acceso in produzione lo
  stesso giorno, la classificazione nuova è diventata l'unica (voce «La posta
  solo con la classificazione nuova»). Lo spegnimento qui sopra vale solo per
  le immagini di prima.

  **Rollback d'immagine**: un worker vecchio non conosce la classificazione
  nuova (col flag acceso l'ammissione torna da sola); un server vecchio non ha
  `/api/me/mail/proposals` né le card condivise decidibili dall'inbox
  (risponderebbero `proposal_stale`): spegnere prima il flag, poi scendere. Il
  caddy scende insieme al server. Le migrazioni non si annullano.

  ⚠️ **Rollback e 0152**: una task nata da una proposta della posta ha
  `tickets.source = 'email'`, che un server di PRIMA non conosce (lo schema
  di risposta è un enum chiuso): finché esiste una di quelle righe, scendere
  d'immagine sul server rompe le letture delle task. Prima di scendere:
  `select count(*) from tickets where source = 'email';` deve essere 0, o le
  righe vanno riportate a `manual` (perdendo il segno «da fuori» per la regola
  «almeno B»). Col flag spento non ne nasce nessuna.

- **«Integrazione area 6, fetta 3: scrivere» (12 nov 2026)**: piano
  `docs/plans/2026-11-12-integrazione-area6-fetta3-plan.md`, branch
  `feat/area6-f3` (sopra `feat/area6-f2`, che contiene: si rilasciano
  insieme, o la F2 prima). Le bozze di Gmail, l'invio trattenuto 10 s, la
  posta mandata nei thread, gli allegati (disco e Drive), i destinatari
  suggeriti, la firma di Gmail, la bozza di Claude in streaming e l'azione
  di Claude `fillMailBody`; più le correzioni della review della F2.
  Migrazioni **0153** (`mail_drafts`, `mail_draft_attachments`,
  `mail_outgoing`), **0154** (operazione AI `mail_draft` nei due CHECK),
  **0155** (`google_accounts.signature_text`/`signature_fetched_at`),
  **0156** (`claude_actions.effect_failure`), e dalla review della F3
  (branch `feat/area6-f3-fix`) **0158** (trigger: gli allegati che se ne
  vanno finiscono in `storage_orphans`), **0159** (il Message-ID nostro e la
  copia di destinatari, oggetto e corpo su `mail_outgoing`), **0160**
  (`agent_runs.requested_by_user_id`). Nessuna env nuova; nessuno
  scope nuovo (la firma si legge con `gmail.modify`, già nel riconsenso della
  F1). Ordine: **server** (healthy, migrazioni applicate), poi **worker** (il
  mittente della posta legge `mail_outgoing`, l'ingestione la posta mandata),
  poi **caddy**.

  **Prima del rebuild del worker**: niente invii in volo. `select count(*)
  from mail_outgoing where state in ('queued', 'sending');` deve essere 0: un
  invio `sending` a un riavvio diventa `failed` con `interrupted` (MAI
  rimandato da solo: non si sa se Gmail l'abbia mandato), e la persona lo
  vede nel thread e decide.

  ⚠️ **Cambio di comportamento: la chat entra nel budget mensile.** Dalla
  review della F3 (punto 8) le chiamate dirette del server — la chat dei
  Docs, l'unione del backlog, la bozza di Claude — registrano un `cost_usd`
  STIMATO dai token (`@stubwise/shared/ai-pricing`); prima era `null` e il
  budget mensile d'istanza (`instance_settings.monthly_budget_usd`) le
  contava zero. Un'istanza vicina al budget può quindi fermarsi (lavoro
  dell'agente, conversazioni con Claude, bozze) dopo il deploy. **Prima del
  deploy**, quanto avrebbe pesato la chat negli ultimi 30 giorni con le
  tariffe nuove (sola lettura):

  ```sql
  select operation, model, round(sum(
    case model
      when 'claude-fable-5-1'  then input_tokens * 10   + output_tokens * 50  + cache_read_tokens * 0.25 + cache_creation_tokens * 12.5
      when 'claude-opus-5-5'   then input_tokens * 4    + output_tokens * 20  + cache_read_tokens * 0.20 + cache_creation_tokens * 5
      when 'claude-sonnet-5-5' then input_tokens * 2    + output_tokens * 10  + cache_read_tokens * 0.20 + cache_creation_tokens * 2.5
      when 'claude-haiku-5-5'  then input_tokens * 0.10 + output_tokens * 0.5 + cache_read_tokens * 0.01 + cache_creation_tokens * 0.125
      when 'claude-opus-4-8'   then input_tokens * 5    + output_tokens * 25  + cache_read_tokens * 0.50 + cache_creation_tokens * 6.25
    end) / 1000000.0, 2) as usd_stimati
  from agent_runs
  where cost_usd is null and created_at > now() - interval '30 days'
  group by 1, 2 order by 3 desc nulls last;
  ```

  Confrontala col budget e con `select monthly_budget_usd from
  instance_settings;`: se la somma del mese più questa stima lo supera,
  alza il budget prima del deploy (o accetta che si fermi). Le righe vecchie
  non si riscrivono: contano solo le chiamate dopo il deploy.

  **La bozza di Claude** (`POST /api/me/mail/drafts/claude`) usa il provider
  `api_key` della chat (senza, 503 `claude_unavailable`), l'operazione
  `mail_draft` (Sonnet di default, Impostazioni → Modelli) e il budget
  mensile d'istanza (409 `budget_exhausted`).

  **Controlli dopo il deploy**: `select state, error, count(*) from
  mail_outgoing group by 1, 2;` — nessun `failed` che cresce;
  `select count(*) from mail_outgoing where error = 'sent_unrecorded';` —
  ognuna è un'email che Gmail HA mandato ma che Stubwise non è riuscito a
  registrare (Riprova ed Elimina sono rifiutati: niente doppioni);
  `select count(*) from claude_actions where effect_failure is not null;` —
  un `mail_not_saved` è un `fillMailBody` confermato che Gmail non ha
  salvato (la scheda lo dice).

  **Rollback d'immagine**: un server vecchio non ha le rotte delle bozze e
  dell'invio (il compositore del desktop risponde 404) e non conosce
  `fillMailBody` (una proposta aperta con quell'azione resta non
  confermabile); un worker vecchio NON manda gli invii accodati — prima di
  scendere sul worker: nessuna riga `queued` (aspettare i 10 s o annullare).
  Il caddy scende insieme al server. Le migrazioni non si annullano (colonne
  e tabelle nuove, ignorate dal codice di prima; i due CHECK della 0154 sono
  più larghi).



- **«Integrazione area 6, fetta 3b: il calendario con tutti gli eventi» (12
  nov 2026)**: piano `docs/plans/2026-11-12-integrazione-area6-fetta3b-plan.md`,
  branch `feat/area6-f3b` (sopra `feat/area6-f3-fix`). Migrazioni **0161**
  (`calendar_events`: `proposal_candidate`, `event_type`, `transparency`,
  `project_by`, l'indice per casella e inizio; `google_accounts.calendar_baseline_at`;
  il **syncToken del calendario si azzera**) e **0162**
  (`calendar_v2_baseline_at`), e dalla review della F3b **0163** (l'indice
  della potatura su `coalesce(ends_at, starts_at)`). Ordine: server, poi
  worker, poi caddy. La linea di base si chiude solo dopo un resync COMPLETO
  della finestra (con un token, non interrotto): se il worker vecchio ha
  già risincronizzato col token azzerato, il nuovo rifà comunque la finestra.
  Nessuna env nuova.

  **Cosa succede al primo giro**: ogni casella fa un resync della finestra
  (−30/+60) e scrive CENTINAIA di righe (stima ~300–800 per casella, fino a
  ~1.500; ~1–5 MB). È la linea di base: nessuna proposta, nessuna card,
  nessuna azione automatica nasce da quel giro. Prima del deploy, sola
  lettura: `select account_id, count(*) from calendar_events group by 1;` e
  `select count(*) from calendar_series where auto;` (le serie automatiche
  da guardare il primo giorno: ora ricevono tutte le loro occorrenze in
  perimetro, come prima).

  **Controlli dopo**: `select proposal_candidate, count(*) from
  calendar_events group by 1;` (i candidati devono restare dell'ordine di
  prima), `select count(*) from notifications where kind = 'google.proposal'
  and created_at > now() - interval '1 hour';` (nessuna ondata), e
  `pg_total_relation_size('calendar_events')` che si stabilizza dopo la
  potatura.

  **Accendere la dottrina nuova** (`MAIL_CLASSIFY_V2=true`, lo stesso flag
  della posta) fa a sua volta una linea di base per casella al primo giro:
  niente proposte sugli eventi già visti.

  ⚠️ **Rollback d'immagine del worker: NON è sicuro così com'è** (review
  F3b, punto 4). La query delle proposte del worker vecchio non filtra
  `proposal_candidate`, e il suo ramo delle serie prende ogni occorrenza con
  `calendar_series.project_id is not null`: le occorrenze PERSONALI ora sono
  righe viste, e una serie vista si può configurare, quindi verrebbero
  proposte (ed eseguite, se `auto`). **Prima di scendere sul worker**, a
  worker fermo, si tolgono le righe solo viste:

  ```sql
  select count(*) from calendar_events where proposal_candidate = false;
  delete from calendar_events where proposal_candidate = false;
  ```

  (il prossimo giro del worker nuovo, se si risale, le riscrive col resync
  della linea di base: azzerare anche `calendar_baseline_at` e
  `calendar_sync_token` delle caselle). Un server vecchio mostra in `range`
  anche gli eventi personali senza i campi nuovi. Le migrazioni non si
  annullano.

- **«Integrazione area 6, fetta 4: scrivere sul calendario» (12 nov 2026)**:
  piano `docs/plans/2026-11-12-integrazione-area6-fetta4-plan.md`, branch
  `feat/area6-f4` (sopra `feat/area6-f3b-fix`). Migrazione **0164**, solo
  additiva (`calendar_events`: `etag`, `ical_uid` con l'indice, `visibility`,
  `organizer_self`; nel jsonb degli invitati `name`, `comment`, `self`).
  Nessun enum nuovo, nessun `notification_kind` nuovo, nessuna env nuova.
  Ordine: **server** (healthy, 0164 applicata), poi **worker** (scrive le
  colonne nuove a ogni giro), poi **caddy** (il renderer). Le righe di prima
  hanno `etag` null finché il worker non le ripassa: fino ad allora una
  modifica parte senza `If-Match` (l'etag del client è null come quello della
  riga) — la finestra è il primo giro dopo il deploy.

  **Lo scope**: le scritture vogliono `calendar.events`, già nel riconsenso
  unico della F1 (D1 = a). Una casella che non l'ha concesso risponde 409
  `google_scope_missing` con `missing`, e il cassetto Google lo dice: niente
  da fare al deploy. Controllo, sola lettura: `select count(*) from
  google_accounts where disabled_at is null and not
  ('https://www.googleapis.com/auth/calendar.events' = any(scopes));`.

  **Le scritture partono solo da un gesto** (le rotte
  `/api/me/calendar/events…`): il worker non scrive su Google; gli inviti li
  manda Google (`sendUpdates=all`), anche agli esterni (Q6). Il
  libero/occupato (`/freebusy`) legge solo le righe salvate.

  **Rollback**: il server scende **insieme** al caddy (un renderer nuovo su un
  server vecchio chiama rotte che non ci sono: 404 sulle scritture, le
  letture restano). Il worker vecchio ignora le colonne nuove e non le
  scrive più (restano col valore dell'ultimo giro: un etag vecchio dà
  `changed_on_google` al primo gesto dopo una risalita, che rilegge — nessun
  danno). Gli eventi creati o cambiati da Stubwise restano su Google: il
  rollback non li tocca. La 0164 non si annulla.

- **«Integrazione area 6, fetta 5a: le riunioni registrate» (13 nov 2026)**:
  piano `docs/plans/2026-11-12-integrazione-area6-fetta5-plan.md` (con le
  «Correzioni di 72»), branch `feat/area6-f5` (sopra `feat/area6-f4-fix`).
  Migrazione **0165**: `email_messages.kind`, `calendar_events.attachments`,
  la tabella `meeting_notes`, `email_proposals.meeting_note_id` e l'audience
  `meeting_invitees`, l'operazione AI `meeting_summary` nei due CHECK.
  Nessun `notification_kind` nuovo (le card sono le `google.proposal` delle
  proposte condivise), nessuna env nuova. Ordine: **server** (healthy, 0165
  applicata), poi **worker**, poi **caddy**.

  **Cosa succede**: solo con `MAIL_CLASSIFY_V2=true` e le proposte accese
  sulla casella il worker legge i Doc (al più 3 riunioni per casella e per
  giro), con un run Sonnet per riunione. Le email di Gemini GIÀ ingerite
  prima del deploy non diventano riunioni (il riconoscimento è
  all'ingestione). Una casella senza `drive.readonly` mette la riunione in
  `unreachable`/`scope_missing`; riconsentito, riparte da sola. Controlli,
  sola lettura: `select doc_status, doc_reason, count(*) from meeting_notes
  group by 1, 2;` e `select count(*) from agent_runs where operation =
  'meeting_summary' and created_at > now() - interval '1 day';`.

  **Rollback**: il server scende **insieme** al caddy. ⚠️ Un server vecchio
  NON elenca le proposte `meeting_invitees` (la sua query vuole
  `mail_recipients`): restano le card in inbox, ma «Da decidere» non le
  mostra; scendendo, si chiudono a mano le aperte se serve: `select id
  from email_proposals where audience = 'meeting_invitees' and status in
  ('classified', 'proposed');`. Il worker vecchio non legge `kind` e
  classificherebbe le email di Gemini come email normali (con l'una e con
  l'altra classificazione): prima di scendere sul worker si chiudono
  (`update email_messages set status = 'ignored', classification_state =
  'off' where kind = 'transcript' and status = 'new';`). La 0165 non si
  annulla.

- **«Integrazione area 6, fetta 5a, review del server» (13 nov 2026)**:
  branch `feat/area6-f5-fix` (sopra `feat/area6-f5`). Migrazione **0166**
  (`meeting_notes.doc_candidates`, il motivo `not_verified`); la F5b prende
  quindi la 0167. Si deploya INSIEME alla F5a (stesso ordine: server, worker,
  caddy). Cosa cambia per chi la gestisce: due run `meeting_summary` per
  riunione (riassunto e proposte), al più 20 run al giorno per casella
  (`MEETING_MAX_RUNS_PER_DAY`), al più 2 tentativi; le riunioni di una
  copia ingerita prima di `proposals_since` non si trattano. Controllo, sola
  lettura: `select doc_reason, count(*) from meeting_notes where doc_status
  = 'unreachable' group by 1;` (`not_verified` alto = l'email di Gemini ha
  una forma che la verifica non riconosce: da guardare prima di allentarla).

- **«Integrazione area 6, fetta 5b: Google Drive nel Drive dei progetti» (13
  nov 2026)**: branch `feat/area6-f5b` (sopra `feat/area6-f5-fix`), le
  scelte nel piano della F5 («F5b — le scelte di 72»). Migrazione **0167**:
  `drive_folder_links` (col lease e la richiesta di sincronizzazione); su
  `drive_files` `source` `google`, `google_file_id`, `google_owner`,
  `google_account_id`, `folder_link_id`, `hidden`, `modified_at`,
  `unavailable`, `storage_key`/`size_bytes` nullable coi CHECK, il nome unico
  solo per i caricati; `drive_opens.via` `google`. Nessuna env nuova: la
  sincronizzazione delle cartelle gira sull'intervallo del job del contenuto
  (`DRIVE_CONTENT_POLL_SECONDS`). Ordine: **server** (healthy, 0167
  applicata), poi **worker**, poi **caddy**.

  **Lo scope**: `drive.readonly` è già nel riconsenso unico (D1/D9); senza,
  il picker risponde `google_scope_missing` col `missing`.

  **Rollback**: il server scende **insieme** al caddy. ⚠️ Un server vecchio
  legge `storage_key` come obbligatorio: prima di scendere si tolgono i
  riferimenti (`select count(*) from drive_files where source = 'google';`
  poi, a server e worker fermi, `update drive_files set deleted_at = now()
  where source = 'google' and deleted_at is null;` — restano come lapidi, il
  download di una lapide è già 404) e la pulizia oraria ignora le chiavi
  nulle solo da questa versione: scendendo, `purgeDeletedDriveObjects` vecchio
  inciamperebbe su una `storage_key` nulla: le lapidi dei riferimenti nascono
  già `storage_purged` (review del server), quindi basta UNO statement, a
  server e worker fermi: `update drive_files set deleted_at = coalesce(deleted_at,
  now()), storage_purged = true where source = 'google';`. Il worker vecchio
  ignora `drive_folder_links`. La 0167 non si annulla.

  **Fix della review del server (stesso rilascio, branch
  `feat/area6-f5b-fix`)**: migrazione **0168** (`account_email` su
  `drive_folder_links`, `google_account_email` su `drive_files`, riempite
  dalle caselle esistenti, e due trigger `BEFORE INSERT OR UPDATE` che le
  scrivono): riaggancia cartelle e riferimenti quando la stessa persona
  ricollega lo stesso indirizzo. Ordine invariato (server, poi worker, poi
  caddy). Rollback: le colonne e i trigger non danno fastidio a un server
  vecchio (non li nomina); la 0168 non si annulla.

- **«Integrazione area 7, fetta 1: le Automations di progetto» (13 nov
  2026)**: branch `feat/area7-f1` (sopra `feat/area7-f1-engine`), piano
  `docs/plans/2026-11-12-integrazione-area7-fetta1-plan.md`, regole in
  `docs/invariants/automations.md`. Migrazione **0169** (dopo la 0167 della
  F5b e la 0168 del suo fix: si deploya DOPO di loro): le tabelle
  `automations` (con `active_since`), `automation_code_seqs`,
  `automation_versions`, `automation_runs`, `automation_run_inputs` (la coda
  degli input che il server scrive e il worker applica), `automation_run_log`,
  `automation_effects`, `automation_events`; `automation_run_id` su `tickets`, `milestones`,
  `backlog_items`; `ticket_source` `automation`; i `notification_kind`
  `automation.approval`, `automation.failed`, `automation.notify`,
  `automation.paused`; il permesso `automations.manage` al preset Project
  Lead; i TRIGGER che scrivono gli eventi. Ordine: **server** (healthy, 0169
  applicata), poi **worker**, poi **caddy**.

  **Env nuova (worker)**: `AUTOMATIONS_POLL_SECONDS` (default 5; 0 = spento:
  gli eventi restano in coda e le esecuzioni ferme, nessuna perdita). Il
  poller gira fuori dal serializer per-progetto; un riavvio del worker NON
  perde lavoro delle automazioni (lease di 5′ sulle esecuzioni, rinnovata a
  ogni input, dalla review della F1; effetti idempotenti), quindi non serve
  aspettare che siano ferme: dopo un riavvio un'esecuzione presa riparte al
  più dopo 5′.

  **Da sapere subito**: dai trigger in poi ogni task, richiesta, conversione
  e traguardo chiuso lascia una riga in `automation_events`, anche senza
  automazioni accese (il consumatore del worker le consuma). Un'operazione
  di massa fatta a mano (un backfill, un import, un `update` di molte task)
  va preceduta, nella stessa transazione, da `select
  set_config('stubwise.automation_events', 'off', true);`. Controllo, sola
  lettura: `select kind, count(*) from automation_events where consumed_at
  is null group by 1;` (deve restare piccolo col worker acceso).

  **Rollback**: il server scende **insieme** al caddy. ⚠️ Prima di
  scendere:
  1. **Spegnere i trigger**, perché un server e un worker vecchi
     continuerebbero a scrivere eventi che nessuno consuma: `alter table
     tickets disable trigger tickets_automation_task_created; alter table
     tickets disable trigger tickets_automation_task_closed; alter table
     backlog_items disable trigger backlog_items_automation_request_created;
     alter table backlog_item_tickets disable trigger
     backlog_item_tickets_automation_converted; alter table milestones
     disable trigger milestones_automation_reached;` (risalendo, `enable
     trigger` sugli stessi cinque, e `delete from automation_events where
     consumed_at is null and created_at < now();` se non si vogliono far
     partire le automazioni sugli eventi del periodo spento: il consumatore
     ignora già quelli nati prima della pubblicazione, non quelli del buco).
  2. **I `notification_kind` nuovi** rendono NON sicuro scendere sul server
     finché ne esistono righe (500 su `/api/inbox`): `select kind, count(*)
     from notifications where kind like 'automation.%' group by 1;`, e se ce
     ne sono `delete from notifications where kind like 'automation.%';`
     (le righe che le nominano se ne vanno in cascata o restano con l'id a NULL: le FK lo fanno da sole).
  3. Una task con `source = 'automation'` rompe la lettura di un server
     vecchio allo stesso modo: `update tickets set source = 'manual' where
     source = 'automation';` prima di scendere.
  Il worker vecchio ignora le tabelle nuove. La 0169 non si annulla.

- **«Integrazione area 7, fetta 2: email e attese» (13 nov 2026)**: branch
  `feat/area7-f2` (sopra la F1 e il suo fix), piano
  `docs/plans/2026-11-13-integrazione-area7-fetta2-plan.md` (con le
  «Correzioni di 72»), regole in `docs/invariants/automations.md` («L'email
  di un passo», «L'inizio "email in arrivo"»). Migrazione **0170**: i valori
  d'enum `waiting_event`, l'effetto `email`, la pausa `mailbox_lost`,
  l'evento `mail_received`; `automations.mailbox_account_id`;
  `mail_outgoing.automation_run_id` e `gmail_draft_id` nullable (CHECK: bozza
  o esecuzione); `automation_runs.waiting_thread`/`waiting_ticket_id`;
  `automation_schedule_fires`; `automation_events` con `account_id` e
  `dedupe_key`. Nessuna env nuova, nessun `notification_kind` nuovo. Ordine:
  **server** (healthy, 0170 applicata), poi **worker**, poi **caddy**.

  **Da sapere subito**: un'automazione accesa con «Manda email» manda posta
  DA SOLA dalla casella del proprietario (Q4 = b, l'eccezione dichiarata al
  mittente): senza i 10 secondi per annullare (F2-2). «Email in arrivo»
  legge TUTTE le email ricevute dalla casella dell'automazione, anche quelle
  che l'ammissione rifiuta (F2-1 *(M)*), ma solo se un'automazione accesa
  ascolta quella casella. Controlli, sola lettura: `select state,
  count(*) from mail_outgoing where automation_run_id is not null group by
  1;` e `select count(*) from automations where status = 'paused' and
  paused_reason = 'mailbox_lost';` (caselle da ricollegare).

  **Rollback**: il server scende **insieme** al caddy. ⚠️ Prima di
  scendere:
  1. **Fermare le email delle automazioni**, perché un mittente vecchio non
     sa mandare una riga senza bozza (la segnerebbe fallita):
     `update automations set status = 'paused', paused_reason = 'manual',
     active_since = null where status = 'active' and mailbox_account_id is
     not null;` e `update mail_outgoing set state = 'cancelled' where
     automation_run_id is not null and state = 'queued';`.
  2. Un worker vecchio non prende le esecuzioni in `waiting_event` né quelle
     con un'email in volo: restano ferme (nessuna perdita) e ripartono
     risalendo. Gli eventi `mail_received` non consumati restano in coda;
     se non si vogliono far partire risalendo, `delete from
     automation_events where kind = 'mail_received' and consumed_at is
     null;`.
  3. I valori d'enum restano (un server della F1 non li scrive e legge
     `waiting_event` dalla forma condivisa, che lo ha già). La 0170 non si
     annulla.

  **Fix della review (stesso rilascio, migrazione 0172)**:
  `automation_runs.mailbox_account_id` (la casella di ogni esecuzione; le
  esecuzioni di prima prendono quella dell'automazione) e
  `automations.listens_mail` (calcolato dalla pubblicazione e, per le
  esistenti, dall'ultima versione pubblicata). Stesso ordine; il rollback non
  cambia (le colonne non danno fastidio a un server vecchio). ⚠️ La 0172 ha
  un numero più alto di quello che la fetta 3 aveva preso sul suo branch:
  la migrazione della F3 si rinumera DOPO di questa (la trappola del `when`).

- **«Integrazione area 7, fetta 3: i passi di Claude» (13 nov 2026)**: branch
  `feat/area7-f3` (sopra la F2 e il suo fix), piano
  `docs/plans/2026-11-13-integrazione-area7-fetta3-plan.md` (con le
  «Correzioni di 72»), regole in `docs/invariants/automations.md` («I passi
  di Claude e l'eccezione Q8»). Migrazione **0173** (DOPO la 0172 del fix
  della F2): l'operazione AI `automation_step` nei CHECK di `agent_runs` e
  `ai_model_settings`, e l'owner `agent_runs.automation_id` (+
  `automation_run_id`, NULL per una prova). Nessuna env nuova. Ordine:
  **server** (healthy, 0173 applicata), poi **worker**, poi **caddy**.

  **Prima di accendere**: lo scenario golden `automation-step` col CLI
  pinnato (`--model sonnet`, 3 volte, `apps/worker/scripts/golden/README.md`).
  Rosso = non si accende.

  **Da sapere subito**: un'automazione accesa con un passo di Claude fa
  lavorare Claude senza un umano davanti (Q8, l'unica eccezione
  all'invariante delle serie), col budget mensile dell'istanza controllato
  prima di OGNI passo (D1; nessun tetto per esecuzione). Il modello è quello
  di `automation_step` in Impostazioni → AI (Sonnet di default). Controlli,
  sola lettura: `select count(*), sum(cost_usd) from agent_runs where
  operation = 'automation_step' and created_at > now() - interval '1 day';`
  e le esecuzioni ferme per il budget, `select count(*) from automation_runs
  where status = 'running' and cursor->'aiWaiting' is not null;`.

  **Rollback**: il server scende **insieme** al caddy. Prima di scendere,
  le automazioni con un passo di Claude vanno in pausa (un worker della F2
  non sa eseguirli e li farebbe fallire `not_available`): `update automations
  a set status = 'paused', paused_reason = 'manual', active_since = null
  where status = 'active' and exists (select 1 from automation_versions v
  where v.automation_id = a.id and v.published_at is not null and
  (v.flow::text like '%"kind": "claude"%' or v.flow::text like
  '%"kind":"claude"%'));`. Le righe `agent_runs` con `automation_step`
  restano (un server vecchio non le legge per operazione). La 0173 non si
  annulla.
- **«Integrazione area 7, fetta 4: le generali e il webhook in arrivo» (13
  nov 2026)**: branch `feat/area7-f4` (sopra il fix della F3), piano
  `docs/plans/2026-11-13-integrazione-area7-fetta4-plan.md` (con le
  «Correzioni di 72»). Le automazioni GENERALI (senza progetto, `AUT-<n>`,
  permesso d'istanza `automations.general.manage`, che nessun preset riceve:
  il full admin l'ha già), il webhook in arrivo `POST /webhooks/in/:secret`,
  la tabella cliente → progetto e «avvia un'altra automazione».
  Migrazione **0174** (DOPO la 0173):
  - `automations.project_id` nullable, la sequenza
    `automation_general_code_seq`, `webhook_per_minute` e `webhook_per_day`;
  - le tabelle `automation_sources` (il segreto come sha256),
    `automation_source_events` (gli ultimi 100 per sorgente),
    `automation_source_hits` (i contatori del tetto) e `client_project_links`;
  - `automation_events.source_id` (il CHECK ora accetta anche la sola
    sorgente) e `automation_runs.mail_origin_account_id` (R-J13 lungo la
    catena);
  - i valori d'enum `source_event` (`automation_event_kind`) e `run`
    (`automation_effect_kind`), in statement a sé e mai usati nel batch.

  Nessun `notification_kind` nuovo. **Caddy non cambia per la rotta**:
  `/webhooks/*` è già inoltrato al server (matcher `@backend`); si ribuilda
  solo per il renderer di `/app`. Env nuove, facoltative, sul **server**:
  `AUTOMATION_WEBHOOK_MAX_PER_MINUTE` (default 600) e
  `AUTOMATION_WEBHOOK_MAX_PER_DAY` (default 50 000): il massimo d'istanza del
  tetto, che nessuna scelta per automazione supera.
  **ORDINE**: (1) **backup**; (2) **`server`**: applica la 0174, aspetta
  healthy; (3) **`worker`**, solo SENZA lavoro dell'agente in corso (è lui a
  consumare `source_event`, a eseguire «avvia un'altra» e a risolvere il
  progetto del cliente); (4) **`caddy`**: con la F4 del renderer nel
  rilascio. Verifica, da chi ha `integrations.manage`: crea un webhook
  (l'indirizzo esce una volta), incolla un esempio, e
  `curl -X POST -H 'content-type: application/json' -d '{…}' <indirizzo>`
  risponde 202; un tipo sbagliato 422, visibile negli eventi recenti.
  Controlli, sola lettura: `select status, count(*) from
  automation_source_events where received_at > now() - interval '1 day'
  group by status;` e le generali accese, `select code, owner_id from
  automations where project_id is null and status = 'active';`.

  **Rollback** (il server scende **insieme** al caddy; la 0174 non si
  annulla):
  - **Le generali**: un server e un worker vecchi non le conoscono (codice
    scritto per `project_id` non nullo). Prima di scendere si mettono in pausa
    e si annullano le loro esecuzioni aperte: `update automations set status
    = 'paused', paused_reason = 'manual', active_since = null where
    project_id is null and status = 'active';` e `update automation_runs r set
    status = 'cancelled', ended_at = now() from automations a where
    a.id = r.automation_id and a.project_id is null and r.status in
    ('running','waiting_approval','waiting_project','waiting_event','suspended');`.
    ⚠️ Non verificato: l'elenco delle automazioni di un full admin, sul server
    vecchio, potrebbe fallire con righe a progetto nullo; se succede, le
    generali vanno esportate e tolte (`delete from automations where
    project_id is null;`, a cascata versioni ed esecuzioni).
  - **Il webhook**: un server vecchio non ha la rotta, chi chiama riceve 404 e
    gli eventi non entrano. Le sorgenti restano inerti.
  - **R-J13 lungo la catena**: un server vecchio non legge
    `mail_origin_account_id`, quindi la posta di una FIGLIA partita da
    un'email diventerebbe leggibile al proprietario della figlia. Prima di
    scendere: `update automation_runs set event = '{"email":{"mittente":"","oggetto":"","testo":""}}'::jsonb,
    title = '' where mail_origin_account_id is not null;` (si perde il
    contenuto di quelle esecuzioni, non la posta, che resta nella casella).
  - ⚠️ **Il permesso nuovo**: un server vecchio ignora
    `automations.general.manage` a lettura, ma RIFIUTA in scrittura un ruolo
    che lo contiene (400 salvando quel ruolo). Se serve modificarli: `update
    roles set permissions = array_remove(permissions,
    'automations.general.manage');`.
  - Un worker vecchio consuma gli eventi `source_event` senza avviare niente
    (non hanno progetto), e legge l'effetto `run` come un id: nessun errore.
- **«Il socket Docker dell'agente non è "sola lettura"» (13 nov 2026)**:
  decisione del maintainer (area 8, Q4 = a). Solo testo: il comando
  d'installazione dell'agente monta `/var/run/docker.sock:ro`, ma `:ro` su un
  socket Unix non limita le richieste (impedisce di modificare il file, non di
  connettersi), quindi l'agente può raggiungere tutta l'API di Docker; oggi la
  usa solo per leggere (elenco e statistiche dei container). Il testo della
  pagina del server nel web (`monitor:servers.keyStepRunBody`, it ed en) e la
  guida (`/guide`, «Install the agent») non dicono più che «tutti i mount sono
  in sola lettura — l'agente si limita a osservare». Né il comando né l'agente
  cambiano. **Nota per chi ha già installato l'agente**: nessuna azione
  richiesta; l'agente si comporta come prima, cambia solo ciò che la pagina
  promette. **ORDINE**: solo **`caddy`** (web e guida). Nessuna migrazione, nessuna
  env. **Rollback**: il caddy di prima rimette il testo vecchio; nient'altro.
- **«Integrazione area 8, fetta 1: i rilasci» (13 nov 2026)**: branch
  `feat/area8-f1` (da `feat/integrazione-area7`, con `feat/integrazione-area8`
  unito: il Task 0, l'invariante «Le PR dei colleghi» riscritta), piano
  `docs/plans/2026-11-13-integrazione-area8-fetta1-plan.md`, regole in
  `docs/invariants/pr-corrections.md` («Le PR dei colleghi»). Il merge resta
  l'unica azione di rilascio: Stubwise LEGGE le run di CI e il commit in
  produzione, non lancia pipeline né deploy.

  Migrazione **0175**: le tabelle `releases` (un rilascio = il merge di una
  PR sul ramo di rilascio, codice `<PRJ>-V<n>`), `release_code_seqs`,
  `release_ci_runs`, `pr_release_notes`, `environment_servers` (il server
  di un ambiente è PER REPOSITORY, R-L2: la migrazione ricopia i dati di oggi,
  una riga per ogni repository del progetto di un ambiente con `server_id`);
  su `repositories` `release_branch`, `release_pipeline`, `ci_provider`,
  `colleague_prs` (default **`analyze_only`**, P-2 = a); su `pr_reviews`
  `analysis_only` (e chi/quando); l'indice unico «una sola produzione per
  progetto»; il `notification_kind` `release.failed`; il trigger della Chat
  `releases_chat_release_page`. Più la **0176** (review della F1, nello stesso
  rilascio, dopo la 0175): `releases.ci_unreadable_at` (l'ultima lettura delle
  run è fallita: il server dice «non leggibile») e `releases.last_polled_at`
  (il turno del poller). ⚠️ **Prima del deploy** (sola lettura):
  `select project_id, count(*) from project_environments where kind =
  'production' group by 1 having count(*) > 1;` deve essere vuota, altrimenti
  la 0175 si FERMA con un errore che lo dice (e il server non parte): si
  tiene una sola produzione per progetto (le altre diventano `staging`) e si
  rideploya.

  **ORDINE**: **server** (healthy, 0175 applicata), poi **worker**, poi
  **caddy**. **Env nuova (worker)**: `RELEASE_POLL_SECONDS` (default 60; 0 =
  spento: i rilasci nascono lo stesso dal merge, ma restano senza run di CI e
  «non ancora in produzione» non si aggiorna). Un riavvio del worker non perde
  lavoro dei rilasci (il giro rilegge dal DB).

  **Da sapere subito**:
  - **Le PR dei colleghi non si adottano più.** Alla fine della review di una
    PR che Stubwise non ha aperto, il worker scrive da solo la riga
    `ticket_repositories` del suo ticket `review` (`adopted_by_user_id`
    null: l'ha scritta il sistema), se il ramo lo permette (verificato dal
    provider: mai un fork, un protetto, il default, il ramo di rilascio, il
    target, un `stubwise/…`). Se una correzione PARTE lo decide
    `colleague_prs`: col default `analyze_only` nessuna correzione parte da
    sola sui rami dei colleghi il giorno del deploy, e nemmeno dal «Request
    changes» della piattaforma; solo «Chiedi modifiche» in Stubwise (chi ha
    `prs.adopt`). Per accendere le correzioni automatiche su un repository:
    «analisi e correzioni» nelle impostazioni (chi ha `repos.manage`).
    Controllo, sola lettura: `select colleague_prs, count(*) from
    repositories group by 1;`.
  - **Le run di CI si leggono col token dell'account git del repository**
    (S-2 = a): GitHub `check-runs` del commit (permesso «Checks: read»),
    Bitbucket gli status del commit (`repository:read`); la bozza delle note
    legge i commit della PR («Pull requests: read» / `pullrequest:read`). Un
    token senza quei permessi dà run «non leggibili»: il rilascio non dice
    MAI «riuscito», resta «stato non disponibile». «Validate» dell'account
    git NON controlla ancora questi permessi (limite noto della F1).
  - Il provider della CI va scelto per repository (`ci_provider`, null
    all'inizio): senza, lo stato viene solo dal commit che l'agente di
    monitoraggio riporta sul server di produzione della repository.
  - Un ambiente creato o modificato dopo il deploy coi server per repository
    scrive `environment_servers`; `project_environments.server_id` resta
    scritto solo dalla forma di prima (`serverId`).

  **Rollback** (il server scende **insieme** al caddy; la 0175 non si
  annulla, un server vecchio ignora le tabelle e le colonne nuove):
  1. ⚠️ **Le PR dei colleghi collegate dal sistema**: un server e un worker
     vecchi le leggerebbero come ADOTTATE (correzioni automatiche senza il
     cancello di `colleague_prs`). PRIMA di scendere, worker compreso:
     `update ticket_repositories set adoption_released_at = now() where
     adopted_at is not null and adopted_by_user_id is null and
     adoption_released_at is null;` (le adozioni fatte da una persona
     restano; risalendo, la review successiva di ciascuna PR non le
     ricollega: un'adozione rilasciata non si riscrive, si riadotta a mano).
     ⚠️ Il filtro prende anche le adozioni di una persona poi ELIMINATA
     (`adopted_by_user_id` è `ON DELETE SET NULL`): anche quelle vengono
     rilasciate, ed è il verso prudente.
  2. **Il `notification_kind` nuovo** rende NON sicuro scendere sul server
     finché ne esistono righe (500 su `/api/inbox`): `select count(*) from
     notifications where kind = 'release.failed';`, e se ce ne sono `delete
     from notifications where kind = 'release.failed';`.
  3. **Gli ambienti per repository**: un server vecchio legge solo
     `project_environments.server_id`. Se dopo il deploy qualcuno ha messo
     server diversi per repository, il vecchio vede quello della forma di
     prima (o nessuno): «già su staging?» può dire «non risulta» finché non
     si risale. Nessuna azione obbligatoria.
  4. Il trigger della Chat non dà fastidio a un server vecchio (scrive
     eventi `release_page` che sa già leggere senza oggetto); i rilasci
     restano nel DB e riappaiono risalendo.
- **«Integrazione area 8, fetta 2: gli avvisi e le iscrizioni per progetto»
  (14 nov 2026)**: branch `feat/area8-f2` (da `feat/area8-f1`: si deploya
  DOPO la F1), piano `docs/plans/2026-11-13-integrazione-area8-fetta2-plan.md`.
  Il catalogo dei tipi d'avviso è codice in `@stubwise/shared` (`alerts/`).

  Migrazioni **0177** (i `notification_kind` del catalogo — `release.merged`,
  `release.succeeded`, `pr.opened`, `pr.analysis_issues`, `pr.corrected`,
  `docs.release_note` — ognuno in uno statement a sé; la tabella
  `alert_subscriptions`, lo stato di ADESSO delle iscrizioni per persona,
  progetto e tipo) e **0178** (`releases.succeeded_notified_at`). **ORDINE**:
  **server** (healthy, 0177–0178 applicate), poi **worker**, poi **caddy**.
  Nessuna env nuova.

  **Da sapere subito**:
  - I tipi del catalogo (sopra, più `release.failed` e i `monitor.*` con un
    progetto) hanno i destinatari del CATALOGO: gli obbligatori, poi chi è
    iscritto o, senza riga, il default dai permessi di adesso. **Nessuno
    cambia destinatari il giorno del deploy** (S-4): `release.failed` resta a
    chi ha `release.merge`, i `monitor.*` a chi ha `monitor.manage` (permesso
    d'istanza, M-1 = a); i tipi nuovi partono SPENTI (si iscrive chi li vuole).
  - **I `monitor.*` di un server con un solo progetto smettono di andare su
    Slack** (DM e webhook), come ogni tipo del catalogo (M3): la nota di
    rilascio lo deve dire. Quelli di un server senza un solo progetto restano
    sul routing di oggi, Slack compreso.
  - Il push dei tipi del catalogo segue il «Telefono» del tipo (M-2 = b);
    senza una riga d'iscrizione vale anche l'interruttore `push` di oggi,
    quindi chi l'ha spento non riceve un telefono nuovo.
  - Una card arrivata da OBBLIGATORIO porta il motivo nell'evento
    (`alertMandatory`); la revoca a lettura nasconde le card dei tipi che
    vogliono un permesso per iscriversi a chi l'ha perso (non a chi l'ha
    avuta da obbligatorio).
  Controllo, sola lettura: `select alert_type, app, count(*) from
  alert_subscriptions group by 1, 2 order by 1;`.

  **Rollback** (il server scende **insieme** al caddy; 0177 e 0178 non si
  annullano, un server vecchio ignora tabella e colonna):
  1. ⚠️ **I `notification_kind` nuovi** rendono NON sicuro scendere sul
     server finché ne esistono righe (500 su `/api/inbox`): `select kind,
     count(*) from notifications where kind in ('release.merged',
     'release.succeeded', 'pr.opened', 'pr.analysis_issues', 'pr.corrected',
     'docs.release_note') group by 1;`, e se ce ne sono `delete from
     notifications where kind in (…stessi…);` (le consegne se ne vanno in
     cascata).
  2. Le card di `release.failed` e dei `monitor.*` pubblicate dopo il deploy
     possono avere `alertMandatory` nell'evento: un server vecchio ignora il
     campo, nessuna azione.
  3. Scendendo, i `monitor.*` con un progetto tornano su Slack e ai soli
     `monitor.manage`: le iscrizioni scritte restano in tabella e tornano a
     valere risalendo.

- **«Integrazione area 8, fetta 3: Support»** *(14 nov 2026)*: branch
  `feat/area8-f3` (da `feat/area8-f2`: si deploya DOPO la F2), piano
  `docs/plans/2026-11-14-integrazione-area8-fetta3-plan.md`. Le conversazioni
  coi clienti del widget (e del server MCP in modalità collaboratore) nella
  app: gli stati derivati, il giudizio sul triage dopo il silenzio, «Non
  conclusa», la richiesta da una conversazione, la conversazione CHIUSA e
  la sua successiva, i siti ammessi del widget, l'avviso `support.request`.
  **Premessa del maintainer**: il team non scrive MAI al cliente nel widget
  (risponde solo ai collaboratori interni del canale `mcp`).

  Migrazione **0179** (`notification_kind` `support.request`, in uno
  statement a sé; il codice `<PRJ>-S<n>` delle conversazioni con il suo
  contatore e il trigger, le conversazioni di prima numerate per data;
  canale, giudizio, job d'intake e `continued_in_id` su
  `widget_conversations`; `widgets.allowed_origins` (vuoto per tutti);
  `author_id` e `client_id` su `widget_messages`;
  `backlog_items.support_conversation_id`; l'operazione AI
  `support_triage_check` nei CHECK; `support.manage` ai preset Project Lead,
  Developer, Legacy Member e ai ruoli che ne contenevano uno). **ORDINE**:
  **server** (healthy, 0179 applicata), poi **worker**, poi **caddy** (l'app
  e il bundle del WIDGET, `/widget.js`, che impara l'id della successiva di
  una conversazione chiusa). Nessuna env nuova.

  **Da sapere subito**:
  - **Il worker spende AI da solo** per il giudizio sul triage (S10, G-1 del
    maintainer): una sessione breve del CLI con Haiku, una per conversazione
    del widget rimasta 15 minuti in silenzio senza un esito, nel budget
    mensile. Le conversazioni di prima che sono già in silenzio vengono
    giudicate ai primi giri (dieci per giro, ogni minuto): con molte
    conversazioni vecchie conviene guardare la spesa
    (`select count(*) from agent_runs where operation = 'support_triage_check';`).
  - **Le conversazioni chiuse** (S17): dal deploy del server, un messaggio
    del cliente su una conversazione che ha già una richiesta o un ticket
    apre la sua successiva (un `S<n>` nuovo). Un widget in cache dei siti
    ospiti (bundle vecchio) continua a scrivere alla chiusa e il server lo
    porta alla successiva, ma riaprendo il pannello mostra la storia della
    chiusa finché la pagina non ricarica il bundle nuovo.
  - **I siti ammessi** (S16): tutti i widget partono con l'elenco VUOTO
    (= qualunque sito, come prima). Chi lo riempie limita le rotte
    pubbliche a quelle origini (403 `origin_not_allowed`); l'origine
    dell'istanza è sempre ammessa.
  - **Il plugin di Claude Code**: il changeset
    `.changeset/support-mcp-conversation.md` pubblica `@stubwise/mcp` e
    `@stubwise/claude-plugin` all'unione su `main` (il giro di Release);
    verificare `npm view @stubwise/mcp version` dopo.
  Controllo, sola lettura: `select channel, count(*) from
  widget_conversations group by 1;`, `select triage_outcome, count(*) from
  widget_conversations group by 1;` e `select count(*) from
  widget_conversations where continued_in_id is not null;`.

  **Rollback** (il server scende **insieme** al caddy; la 0179 non si
  annulla, un server vecchio ignora tabelle e colonne):
  1. ⚠️ **Il `notification_kind` nuovo** rende NON sicuro scendere sul
     server finché ne esistono righe (500 su `/api/inbox`): `select count(*)
     from notifications where kind = 'support.request';`, e se ce ne sono
     `delete from notifications where kind = 'support.request';`.
  2. Un server vecchio ignora `allowed_origins` (ogni sito torna ammesso) e
     `continued_in_id` (un messaggio su una chiusa resta nella chiusa, come
     prima della F3). Le successive già create restano conversazioni normali.
  3. Un worker vecchio non fa più il giudizio: le conversazioni restano «in
     triage» nell'app nuova, nessun danno.

- **«Integrazione area 8, fetta 4a: Servers, monitor e ambienti»** *(14 nov
  2026)*: branch `feat/area8-f4a` (da `feat/area8-f3`: si deploya DOPO la
  F3), piano `docs/plans/2026-11-14-integrazione-area8-fetta4a-plan.md`. Il
  monitor nell'app, gli ambienti nell'app, e la visibilità dei server dagli
  AMBIENTI. **Decisioni del maintainer**: `monitor.view` esce dal preset
  `User` (F4a-1 = a); i server si vedono SOLO dagli ambienti dei progetti
  visibili, `server_projects` non conta più (F4a-4 = b); codici `SRV-<n>`;
  gli episodi.

  **PRIMA del deploy, sola lettura** — i server collegati SOLO dal web
  (`server_projects`, nessun ambiente), coi loro progetti: dopo il deploy li
  vede solo chi ha `monitor.view`/`monitor.manage`, e i loro avvisi perdono
  l'ancora di progetto. Vanno messi in un ambiente del progetto (o lasciati
  al monitor):

  ```sql
  select s.name as server, p.name as progetto
  from servers s
  join server_projects sp on sp.server_id = s.id
  join projects p on p.id = sp.project_id
  where not exists (select 1 from environment_servers es where es.server_id = s.id)
  order by s.name, p.name;
  ```

  Migrazione **0180** (`servers.number` da una sequenza d'istanza, i server
  di prima numerati per data di creazione; `server_episodes`, un episodio
  aperto per server; `monitor.view` tolto dal SOLO preset `User`).
  **ORDINE**: **server** (healthy, 0180 applicata), poi **worker** (gli
  avvisi prendono l'ancora dagli ambienti e scrivono gli episodi), poi
  **caddy** (il web: le spunte dei progetti di un server spariscono, al loro
  posto «i progetti sono quelli dei suoi ambienti»). Nessuna env nuova.

  **DOPO il deploy, passo da fare** — i ruoli personalizzati d'istanza con
  `monitor.view` ma senza `monitor.manage` vedono ancora OGNI server: la
  migrazione non li tocca (toglierlo da un ruolo fatto a mano è una scelta
  dell'admin). Controlla questi ruoli:

  ```sql
  select name, permissions from roles
  where scope = 'instance' and preset_key is null
    and 'monitor.view' = any(permissions) and not ('monitor.manage' = any(permissions));
  ```

  **Da sapere subito**:
  - Un utente (preset `User`) che prima vedeva tutti i server ora vede quelli
    dei SUOI progetti, dagli ambienti, anche sul web (pagina del monitor e
    dettaglio di progetto).
  - Collegare un server a un ambiente chiede di vederlo già (o
    `monitor.manage`): 422 `server_not_visible` altrimenti.
  - Il `PATCH /api/servers/:id` accetta ancora `projectIds` (un web in cache)
    ma li IGNORA; la tabella `server_projects` resta inerte per il rollback.
  - Le metriche oltre 7 giorni arrivano aggregate a 1 h (fino a 30) e 4 h.
  Controllo, sola lettura: `select count(*) from server_episodes where
  recovered_at is null;` e `select max(number) from servers;`.

  **Rollback** (il server scende **insieme** al caddy; la 0180 non si
  annulla): un server vecchio legge di nuovo `server_projects` (quello di
  prima del deploy, il web nuovo non lo scrive più) e ignora numeri ed
  episodi. Il preset `User` resta SENZA `monitor.view`: per tornare a prima,
  `update roles set permissions = array_append(permissions, 'monitor.view')
  where preset_key = 'user' and not ('monitor.view' = any(permissions));`.
- **«Integrazione area 8, fetta 4b: le operazioni sui server»** *(14 nov
  2026)*: branch `feat/area8-f4b` (da `feat/area8-f4a`: si deploya DOPO la
  F4a), piano `docs/plans/2026-11-14-integrazione-area8-fetta4b-plan.md`,
  regole `docs/invariants/server-operations.md`. L'UNICA azione
  sull'ambiente: la correzione di un problema di un server, attraverso
  l'AGENTE (mai SSH), solo azioni dell'insieme chiuso, firmate passo per
  passo dopo l'approvazione di chi ha `plans.approve` nel progetto
  ATTRIBUITO. L'analisi parte dal server all'allarme (sole letture, nei tetti
  di Impostazioni, nel budget dell'istanza) e attribuisce il progetto; la task
  passa dal triage come ogni bug (F4b-6 = b); la pulizia è ammessa su ogni
  server con l'avviso (F4b-8 = c); SSH solo letture (`servers.ssh.manage`).

  Migrazioni **0181** (kind `server.diagnosis_ready`; `servers.agent_capabilities`;
  `environment_servers.containers`; `instance_signing_keys`, `server_analyses`,
  `server_operation_approvals`, `server_commands`, `server_ssh_access`;
  `instance_settings.server_analysis_limits`; kind e operazioni nuovi nei
  CHECK) e **0182** (`server` in `ticket_source`; `server_fixes`). Nessuna
  env nuova. Dipendenza nuova `ssh2` (server e worker).

  **ORDINE**: **server** (healthy, 0181 e 0182 applicate), poi **worker** (il
  giro delle analisi e della correzione, il ponte di `stubwise_server`,
  la verifica SSH), poi **caddy** (il renderer dell'app, quando la sua
  parte F4b è dentro). L'immagine dell'**agente** nuova la pubblica la CI
  (`agent-image.yml`) col merge che tocca `packages/agent`: gli host NON si
  aggiornano da soli, e un agente si aggiorna SOLO se si vogliono le
  operazioni su quell'host (comando d'installazione con
  `STUBWISE_OPERATIONS=1` e la chiave pubblica d'istanza, `GET
  /api/servers/command-key`). Senza, l'agente nuovo si comporta come il
  vecchio (non interroga i comandi).

  **Da sapere subito**:
  - Le analisi automatiche partono all'apertura di un episodio, accese di
    default (10 min, 1 $, 30 + 30 letture): si spengono o si stringono in
    Impostazioni (`/api/settings/server-analysis`). Un episodio già aperto
    al deploy riceve la SUA analisi al primo giro.
  - `servers.operate` non è in nessun preset: va dato a mano in un ruolo di
    progetto. `servers.ssh.manage` è dell'Admin d'istanza.
  - `server.diagnosis_ready` è un avviso del CATALOGO, vivo: lo ricevono gli
    iscritti del progetto attribuito (di partenza chi ha `servers.operate` e
    i full admin). Chi ha chiesto un'analisi a mano ne riceve SEMPRE l'esito
    (decisione del maintainer, 15 nov 2026), da obbligatorio
    (`analysis_requester`): sulla diagnosi del progetto attribuito se lo vede
    (una card sola anche se è iscritto), altrimenti una card SOLO per lui nel
    primo progetto del server in cui ha `servers.operate`. «Non determinata»
    e «fallita» vanno ANCHE agli iscritti delle produzioni del server (lui
    obbligatorio in quella del suo progetto, se è una di loro). Nessun kind
    nuovo.
  - Il comando d'installazione con le operazioni monta un volume
    (`stubwise-agent-state` su `/var/lib/stubwise-agent`): lì stanno i nonce
    dei comandi visti, che così sopravvivono a un container ricreato.
  - ⚠️ Un riavvio del worker a metà di un'analisi la lascia `failed` dopo
    durata+15'; a metà di una correzione il giro la porta da solo a `failed`
    (`worker_restart`, approvazione revocata) dopo 30' ferma, ma un comando
    già consegnato può essere partito: prima di riavviare, sola lettura,
    `select id, status from server_fixes where status in ('proposing','running');`
    e `select count(*) from server_analyses where status = 'running' and session_id is not null;`
    devono essere vuoti/zero (come «Worker fail-on-restart»).
  Controllo, sola lettura: `select count(*) from instance_signing_keys where
  retired_at is null;` (al più 1, nasce al primo bisogno).

  **Rollback** (il server scende **insieme** al caddy; 0181/0182 non si
  annullano): un server vecchio ignora le tabelle nuove e non consegna
  comandi; un agente nuovo senza un server nuovo riceve 404 su
  `/monitor/commands` e continua a campionare. ⚠️ Il kind
  `server.diagnosis_ready` rende NON sicuro scendere d'immagine sul server
  finché ne esistono righe (500 su `/api/inbox`): prima `delete from
  notifications where kind = 'server.diagnosis_ready';`. Le task di
  sorgente `server` restano: un server vecchio che non conosce il valore le
  mostra senza sorgente (il web fa un cast). Per fermare tutto senza
  rollback: analisi spente in Impostazioni e `update server_fixes set
  status = 'stopped' where status in ('proposing','approved','running');`.
- **«Integrazione area 8: Clienti in attesa»** *(15 nov 2026)*: branch
  `feat/area8-waiting` (da `feat/area8-f4b`: si deploya DOPO la F4b), piano
  `docs/plans/2026-11-15-integrazione-area8-clienti-in-attesa-plan.md`. Il
  blocco della Home «Clienti in attesa»: i thread delle MIE caselle in cui
  un cliente aspetta da più di 24 ore. Il taglio è meccanico
  (`waitingCandidates` in `@stubwise/notifications`, uno solo per la rotta e
  per il worker), e Claude giudica se serve davvero una MIA risposta
  (`email_messages.reply_judgment`, sull'ultimo messaggio del thread). Il
  giudizio arriva per due strade: dentro la classificazione (J1, v1 e v2) e
  in un run Haiku a parte (J2, `mail_reply_judgment`) sui thread che passano
  il taglio senza giudizio.
  Migrazione **0183** (`email_messages.reply_judgment jsonb`,
  `reply_judgment_attempts smallint default 0`; `mail_reply_judgment` nei
  CHECK di `agent_runs` e `ai_model_settings`). Nessuna env nuova. Rotta
  nuova `GET /api/me/waiting-customers`.

  **ORDINE**: **server** (healthy, 0183 applicata), poi **worker** (W1: la
  posta mandata anche al primo giro e al resync, `newer_than:7d from:me`; J1
  e J2), poi **caddy** (il blocco nel renderer, quando la parte di 94 è
  dentro). Il worker vecchio contro il server nuovo: nessun giudizio, il
  blocco mostra tutto «da valutare».

  **Da sapere subito**:
  - J2 gira a ogni tick della casella ANCHE con le proposte spente (W-3 = a):
    al più 10 giudizi per tick e 2 tentativi per messaggio, nel budget
    mensile dell'istanza. Dopo il deploy smaltisce i thread già in attesa,
    10 per tick per casella: un picco di run Haiku nelle prime ore, poi solo
    i messaggi nuovi. Si vede in
    Amministrazione → AI, operazione «mail_reply_judgment».
  - Un thread che passa il taglio e non ha ancora un giudizio COMPARE «da
    valutare» (W-4 = b), e sparisce quando il giudizio dice no. Un giudizio
    fallito due volte resta «da valutare» per sempre: è voluto. Controllo,
    sola lettura: `select count(*) from email_messages where reply_judgment ? 'error';`.
  - Il resync cattura ora anche gli inviati degli ultimi 7 giorni: senza,
    una risposta mandata durante un buco del poller lasciava il cliente «in
    attesa».
  - Mai la casella di un collega, nemmeno a un full admin: la rotta legge
    solo `google_accounts.user_id = me` (la regola `mailbox_owner`).

  **Rollback** (il server scende **insieme** al caddy; 0183 non si annulla,
  e le colonne in più sono innocue per il codice di prima): il worker di
  prima ignora `reply_judgment` e non cattura gli inviati al resync (le
  righe già catturate restano contesto); il server di prima non ha la rotta
  (il blocco mostra l'errore come ogni blocco della Home). Nessun kind
  nuovo, quindi la discesa d'immagine è sicura. Per fermare i giudizi senza
  rollback: il budget mensile dell'istanza (J2 non parte oltre il tetto;
  J1 vive dentro la classificazione e si ferma con lei).
- **«Integrazione area 8: l'API per i siti»** *(16 nov 2026)*: branch
  `feat/area8-site-api` (da `feat/area8-waiting`: si deploya DOPO «Clienti in
  attesa»), piano `docs/plans/2026-11-15-integrazione-area8-api-siti-plan.md`.
  Il cliente di un sito che ospita il widget segue sul sito le richieste e i
  ticket che ha aperto dal widget. Il sito ne FIRMA l'identità (JWT HS256 col
  segreto d'identità del widget, generato in Amministrazione del widget con
  la riconferma); il widget passa il token (`identityToken`); il sito legge
  `GET /widget/:slug/me/requests` e il dettaglio `/me/requests/:code`.
  Migrazione **0184** (`widgets.identity_secret_encrypted`,
  `identity_secret_rotated_at`, `identity_required` default false;
  `widget_conversations.identity_verified` default false). Nessuna env
  nuova; nessuna modifica al worker.

  **ORDINE**: **server** (healthy, 0184 applicata), poi **caddy** (il bundle
  del widget con `identityToken`, il renderer, la guida «Show customers their
  requests»).

  **Da sapere subito**:
  - Niente cambia per i widget installati: senza segreto e senza token tutto
    funziona come prima. Le conversazioni di prima restano «dichiarate» e
    non entrano mai nella lettura del sito (D-1).
  - Il segreto si vede UNA volta; rigenerarlo spegne il vecchio subito
    (D-5): il sito va aggiornato nello stesso momento.
  - «Solo clienti verificati» si accende solo con un segreto (422
    `identity_secret_missing` altrimenti).
  - Una conversazione VERIFICATA si legge e si scrive solo col token del suo
    cliente: un widget installato SENZA token che riprende una conversazione
    nata verificata riceve 404 e ne apre una nuova.
  Controllo, sola lettura: `select count(*) from widgets where
  identity_secret_encrypted is not null;` e `select count(*) from
  widget_conversations where identity_verified;`.

  **Rollback** (il server scende **insieme** al caddy; 0184 non si annulla, le
  colonne con default sono innocue per il codice di prima): ⚠️ un server
  vecchio IGNORA il token e «Solo clienti verificati»: la chat torna ad
  accettare i clienti dichiarati, e le conversazioni verificate tornano
  leggibili dichiarandone il cliente (com'era prima). Avvisare chi ha acceso
  la protezione. La pagina del sito riceve 404 sulle letture e mostra il suo
  errore. Nessun kind nuovo.
- **«Integrazione area 9, F1: gli accessi»** *(16 nov 2026)*: branch
  `feat/area9-f1` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-16-integrazione-area9-f1-plan.md`, design
  `…-area9-design.md`. Permessi personali sui membri, disattivare e
  riattivare, le mie sessioni, tentativi rimasti e scadenza della
  riconferma, la foto del profilo, il cambio dell'email di login, «Chi può
  farlo?», Inbox (ripristina, rimetti fra le nuove, non letta), `token` nel
  link di reset. Migrazioni **0185** (additiva: `project_member_permissions`;
  `users.deactivated_at`/`deactivated_by_user_id`; `sessions.user_agent`/
  `last_seen_at`; `user_avatars`; `email_changes`) e **0186** (additiva:
  `notifications.handled_action`, `archive` | `decision`, dalla review).
  Nessuna modifica al worker (il pacchetto `notifications` cambia: i permessi
  di un disattivato sono vuoti, ma il worker non va ribuildato per F1). Dipendenza nuova del server: `nodemailer` 10.3.1.

  **ORDINE**: **server** (healthy, 0185 e 0186 applicate), poi **caddy** (il
  renderer dell'app su `/app`). Il worker non va toccato.

  **Env nuove, FACOLTATIVE** (E-1 = a): `SMTP_URL`
  (`smtp://utente:password@host:587` o `smtps://…:465`) e `MAIL_FROM`. Servono
  SOLO al cambio dell'email di login dalle Preferenze (link alla nuova, avviso
  alla vecchia). Senza, quel cambio dice «non disponibile» e resta il cambio
  fatto da un admin (`PATCH /api/users/:id/email`). Il compose le passa già
  (vuote di default).

  **Da sapere subito**:
  - **`target_above` non esiste più** (D-2): chi ha `users.manage` agisce
    anche su chi ha più permessi (azzerare il secondo fattore, il link di
    reset, disattivare), con la riconferma, la traccia e l'avviso
    all'interessato. Un client vecchio non se ne accorge: smette solo di
    ricevere quel 403. Il web vecchio ha perso la chiave morta.
  - Una persona **disattivata** non entra da nessuna porta (login, sessione,
    PAT, desktop, chat tool): sessioni, PAT, passaggi del desktop e link di
    reset si cancellano, i device si spengono, gli inviti che aveva mandato
    si revocano. Riattivarla non le ridà nulla di tutto ciò. Claude non è
    mai un destinatario della riassegnazione.
  - `sessions.last_seen_at` si scrive al più ogni 5 minuti per sessione.
  - «Chi può farlo?» non ha una riga per Claude: Claude agisce coi permessi
    di chi lo assegna o conferma (`agent.actsFor`).
  - Dalla review: una persona disattivata non agisce nemmeno da Slack, non
    entra in un progetto né riceve task (422 `user_deactivated`), non riceve
    un link di reset; non si disattiva l'ultimo gestore ATTIVO di un
    progetto (409 `last_manager` col `projectId`).
  - Collegare lo Slack o il Bitbucket di UN ALTRO chiede `users.manage` e la
    riconferma, e lascia `slack_linked` / `bitbucket_linked` con l'avviso
    all'interessato. Chi ha solo `integrations.manage` collega solo il suo.
  - «Restore» nell'inbox vale solo sulle card ARCHIVIATE dopo il deploy: le
    card chiuse prima (`handled_action` null) non si ripristinano (409).
  - Le letture calcolate dell'amministrazione (`/api/admin/people`, `/roles`,
    `/invites`, `/invite-choices`, `…/members/view`, `…/members/:userId/preview`):
    nessuna scrittura. Una sola scrittura cambia: azzerare il secondo fattore
    di chi non ne ha dà ora 409 `no_second_factor` (prima chiudeva comunque le
    sue sessioni).
  Controllo, sola lettura: `select count(*) from project_member_permissions;`,
  `select count(*) from users where deactivated_at is not null;`,
  `select count(*) from email_changes where confirmed_at is null and
  cancelled_at is null and expires_at > now();`.

  **Rollback** (il server scende **insieme** al caddy; 0185 non si annulla,
  le colonne e le tabelle in più sono innocue per il codice di prima):
  - ⚠️ un server vecchio **ignora i permessi personali**: chi li aveva li
    PERDE finché non si torna avanti (le righe restano e tornano a valere).
  - ⚠️ un server vecchio **non conosce la disattivazione**: una persona
    disattivata non ha più sessioni né PAT (cancellati), ma con la sua
    password **rientra**. Prima di scendere, cambiarle la password a mano o
    accettarlo.
  - Il registro di sicurezza di chi ha righe `deactivated`, `reactivated`,
    `email_changed`, `slack_linked` o `bitbucket_linked` dà **500** sul
    server vecchio (il tipo è un enum nella risposta): la pagina di quella
    persona, non le altre. Sola lettura: `select count(*) from
    security_events where kind in ('deactivated', 'reactivated',
    'email_changed', 'slack_linked', 'bitbucket_linked');`.
  - ⚠️ un server vecchio torna a permettere a chi ha solo
    `integrations.manage` di collegare lo Slack di chiunque, senza traccia.
    (Le rotte di «Restore» invece non ci sono proprio: nessun rischio.)
  - Una card `security.alert` coi soggetti nuovi si degrada al suo
    `kind` sul server vecchio (il recinto di chi rende la card la prende):
    nessun 500 sull'inbox. Nessun `notification_kind` nuovo.
  - Un cambio dell'email in attesa resta in `email_changes`: il server
    vecchio non ha la rotta di conferma, quindi il link non funziona finché
    non si torna avanti.
- **«Integrazione area 9, F2: il registro delle modifiche»** *(18 nov 2026)*:
  branch `feat/area9-f2` (da `feat/integrazione-area9`, con F1 unita), piano
  `docs/plans/2026-11-16-integrazione-area9-f2-plan.md`, invariante
  `docs/invariants/change-log.md`. Un registro tipizzato delle modifiche
  d'amministrazione, scritto nella transazione di ogni modifica e tenuto PER
  SEMPRE (D-3, D-4): persone, inviti e primo avvio, ruoli, reparti, membri dei
  progetti. Migrazione **0187** (additiva: `change_log`, quattro indici, il
  trigger solo-aggiunta). Permesso d'istanza nuovo `changelog.view`, senza
  preset (il full admin l'ha implicito). Nessuna env nuova; il worker non
  cambia.

  **ORDINE**: **server** (healthy, 0187 applicata), poi **caddy** (le pagine
  Change log del renderer).

  **Da sapere subito**:
  - Il registro parte dal deploy: le modifiche di prima non ci sono e non si
    ricostruiscono.
  - Non si modifica né si cancella: un trigger rifiuta UPDATE, DELETE e
    TRUNCATE (passano solo le `SET NULL` quando si elimina un utente o un
    progetto). Nessun job lo pota.
  - Chi legge: chi ha `changelog.view` tutto ciò che vede; chi gestisce un
    oggetto le voci di quel tipo (es. `users.manage` le persone,
    `roles.manage` i ruoli); chi gestisce un progetto le voci del progetto.
    Mai le voci su persone o progetti che chi guarda non vede.
  - Mai un segreto in una voce (un test di sorgente lo verifica): degli
    inviti l'id è opaco, il token non entra.
  - Qualche scrittura prima senza transazione ora lo è: identità git e
    Bitbucket, revoca degli inviti, creazione di un ruolo, la rimozione dei
    Contributor quando la conferma di una proposta della posta non riesce.
  Controllo, sola lettura: `select type, count(*) from change_log group by
  type order by 2 desc;`.

  **Rollback** (il server scende **insieme** al caddy; 0187 non si annulla, e
  la tabella resta: D-4): un server vecchio non scrive voci, quindi il registro
  ha un BUCO per il tempo del rollback — annotarne inizio e fine. Il trigger
  resta e non disturba il codice di prima (che non tocca la tabella).
  `changelog.view` dato a un ruolo resta nella riga del ruolo e il server
  vecchio lo ignora. Nessun `notification_kind` nuovo.
- **«Integrazione area 9, F3: integrazioni, segreti e registro della 9b»**
  *(18 nov 2026)*: branch `feat/area9-f3` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-18-integrazione-area9-f3-plan.md`. Più webhook in uscita
  (fino a 20), ognuno col suo formato, i suoi eventi e un segreto che firma gli
  invii (`X-Stubwise-Signature: t=<unix>,v1=<HMAC-SHA256 di "<t>.<body>">`);
  la riconferma sulle rotte che toccano un segreto; le voci del registro per
  provider, modelli, automazione, budget, lingua, analisi dei server, account
  git, plugin, app Google, archiviazione e webhook; la fonte del modello nella
  pagina dei modelli. Migrazioni **0188** (`outgoing_webhooks`,
  `notification_deliveries.webhook_id`, e il webhook di oggi migrato) e
  **0189** (`instance_settings.worker_model_env_operations`) e **0190**
  (`ai_providers.secret_last4`), tutte additive. Nessuna env nuova, nessun
  `notification_kind` nuovo.

  **ORDINE**: **server** (healthy, 0188, 0189 e 0190 applicate), poi **worker** (il
  poller che manda una consegna per webhook, firmata, e la colonna dei
  modelli), poi **caddy**. Il worker subito dopo il server: nel mezzo il worker
  vecchio manda le consegne nuove all'URL di `notification_settings`, che alla
  migrazione è lo stesso del webhook migrato (nessun doppione), ma senza
  leggere le modifiche fatte nel frattempo dall'app nuova.

  **Da sapere subito**:
  - **Il webhook di oggi diventa il primo dei webhook** (nome «Webhook», stesso
    URL, formato, acceso e gli eventi dei suoi interruttori), **senza
    segreto**: gli invii partono SENZA firma finché non lo si rigenera.
    **Rigeneralo per avere la firma** (Impostazioni → Webhook, chiede la
    riconferma) e avvisa i destinatari JSON che verificano la firma: il
    segreto si vede una volta sola. Il formato «generic» si chiama ora «JSON».
  - ⚠️ **Il webhook non riceve più le proposte della posta.** La 0188 scarta
    `notify_google_proposal`: il catalogo dei 21 eventi non ha la posta. Dove
    era acceso, dopo il deploy smette di mandarle, in silenzio. Controllo,
    PRIMA del deploy, sola lettura: `select webhook_url is not null as
    configured, enabled, notify_google_proposal from notification_settings;`
    — se `configured` e `notify_google_proposal` sono veri, avvisa chi ci
    contava (registro dei rimandi: «Il webhook non riceve più le proposte
    della posta»).
  - **I webhook li gestisce chi ha `integrations.manage`** (H-1), anche dalla
    pagina Notifiche del web vecchio, che prima chiedeva `settings.manage`: un
    ruolo con `settings.manage` e senza `integrations.manage` non la vede più.
    Controllo, sola lettura: `select name from roles where permissions @>
    array['settings.manage'] and not permissions @> array['integrations.manage'];`.
  - La pagina Notifiche del web vecchio lavora sul webhook PIÙ VECCHIO; un URL
    svuotato lì lo SPEGNE, non lo elimina (eliminare chiede la riconferma).
    ⚠️ Per chi la usa: dopo averlo svuotato l'URL RICOMPARE (spento), e
    «Prova» continua a chiamarlo. Per toglierlo davvero, eliminalo dall'app
    nuova (Impostazioni → Webhook).
  - **Cambiare l'URL di un webhook chiede la riconferma** (decisione del
    maintainer), dall'app nuova e dalla pagina Notifiche vecchia (anche
    crearne uno da lì); nome, formato, eventi e interruttore no.
  - **L'ultimo account AI acceso non si spegne né si elimina** (409
    `last_enabled_provider`, decisione del maintainer), anche dal web vecchio:
    senza un account acceso il worker non lavora. Per cambiarlo, accendine
    prima un altro.
  - Le ultime 4 cifre della credenziale di un provider (0190) compaiono solo
    dopo averla creata o sostituita: le righe di prima restano senza.
    La banda della quota (`ok`, `near` dall'80% usato, `limited`) la calcola
    il server dall'ultimo campione e da `limited_until`.
  - **Registrare un plugin dal web ora chiede la casella «Mi fido»**:
    registrarlo ne esegue già il codice (lo smoke run).
  - La riconferma recente (10′) serve ora per creare ed eliminare provider AI,
    account git, app Google e webhook, per registrare un plugin o cambiarne il
    ref, per rigenerare il segreto di un webhook, e per un `PATCH`/`PUT` che
    sostituisce o azzera un segreto (provider, account git, app Google,
    archiviazione, Slack).
  - Un webhook può puntare alla rete interna (SSRF): limite accettato e
    dichiarato nel registro dei rimandi, come col webhook unico di prima.
  - La fonte del modello («env» o «default») la pubblica il worker
    all'avvio: finché gira il worker vecchio, la pagina dei modelli dice
    «default» anche dove c'è un'env. Innocuo; il riavvio del worker la sistema.
  Controllo, sola lettura: `select name, format, enabled,
  secret_encrypted is null as unsigned, cardinality(events) from
  outgoing_webhooks;` e `select type, count(*) from change_log where type like
  'webhook.%' or type like 'provider.%' group by type;`.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro; 0188
  e 0189 non si annullano, le tabelle restano):
  - un server o worker vecchio legge `notification_settings`, ferma all'ultimo
    stato PRIMA del deploy: i webhook aggiunti e le modifiche fatte dopo non
    valgono più (si perdono, finché non si torna avanti);
  - le consegne con `webhook_id` il worker vecchio non le capisce: le
    manderebbe tutte all'URL di `notification_settings`, una per webhook.
    PRIMA di far scendere il worker, chiudi quelle in attesa:
    `update notification_deliveries set status = 'skipped', error =
    'rollback area 9 F3' where status = 'pending' and webhook_id is not null;`;
  - il registro ha un buco per il tempo del rollback (come F2);
  - le rotte con riconferma, il «Mi fido» e il blocco dell'ultimo account AI
    acceso tornano come prima (la 0190 resta, il server vecchio la ignora).
- **«Integrazione area 9, F4: lo Stato dell'istanza»** *(18 nov 2026)*:
  branch `feat/area9-f4` (da `feat/integrazione-area9`, con F3 unita), piano
  `docs/plans/2026-11-18-integrazione-area9-f4-plan.md` (D-7 = a, J-1…J-6 =
  a). La pausa della coda di un progetto, lo Stato dell'istanza
  (`GET /api/instance/status`), il rilancio di un lavoro fallito, il budget che
  torna, l'heartbeat dei worker e AI → Usage per l'app
  (`GET /api/ai-usage/summary`). Migrazione **0191** (additiva:
  `projects.queue_paused_at` e `queue_paused_by_user_id`, la tabella
  `worker_heartbeats`). Permesso d'istanza nuovo `instance.status.view`
  (implicito nel full admin, nessun altro preset). Nessuna env nuova, nessun
  `notification_kind` nuovo. In `PUT /api/settings/instance` anche lo speso del
  mese (`spentUsd`, `budgetReached`, `budgetEffect`), tutto additivo.

  **ORDINE**: **server** (healthy, 0191 applicata), poi **SUBITO il worker**,
  poi **caddy**. ⚠️ Un worker vecchio IGNORA la pausa (le WHERE dei claim sono
  nel worker nuovo): fra il deploy del server e quello del worker mettere in
  pausa una coda non ferma niente. Non usare la pausa in quella finestra.

  **Da sapere subito**:
  - La pausa agisce SOLO sulla coda di Stubwise: in pausa, il lavoro NUOVO di
    Claude del progetto non parte (job delle task, correzioni, review, intake e
    stime, Docs, giro notturno, grafo, Drive, daily report, brief, giudizio
    del support, passo di Claude delle automazioni di progetto, la proposta di
    correzione di un server); il lavoro già partito finisce; niente si cancella.
    Non si fermano chat, «Chiedi a Claude», le sessioni interattive, la posta,
    le analisi dei server. Nessun riavvio né azione su un server, per
    costruzione (un test di sorgente lo verifica).
  - La mette e la toglie chi ha `project.settings.manage` nel progetto
    (`POST /api/projects/:projectId/queue/pause` e `/resume`); la ripresa fa
    ripartire subito le automazioni ferme per la pausa. Registro:
    `queue.paused`, `queue.resumed`.
  - Il rilancio (`POST /api/instance/jobs/:id/retry`) chiede
    `project.settings.manage` e `runs.start`, solo su un job di una task
    fallito negli ultimi 7 giorni, mai una correzione; riparte con `startRun`
    (gate del piano compreso). Registro: `job.retried`, nella transazione di
    `startRun`.
  - Alzare il tetto mensile sopra lo speso fa ripartire subito i passi delle
    automazioni fermi per il budget; il mese nuovo li trova al giro dei 15′.
  - Gli heartbeat dei worker si potano da soli dopo un giorno.
  Controlli, sola lettura: `select code, queue_paused_at from projects where
  queue_paused_at is not null;` e `select worker_id, seen_at, concurrency,
  jsonb_array_length(running) from worker_heartbeats order by seen_at desc;`.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro; la
  0191 non si annulla, le colonne e la tabella restano):
  - PRIMA di scendere, togli le pause (`select code from projects where
    queue_paused_at is not null;` e riprendile dall'app): un worker vecchio le
    ignora, quindi dopo il rollback quei progetti ripartirebbero comunque, ma
    al ritorno in avanti ripartirebbero in pausa senza che nessuno se lo
    ricordi;
  - un worker vecchio non scrive l'heartbeat: lo Stato dell'istanza (che il
    server vecchio non ha) non ne ha bisogno;
  - `instance.status.view` dato a un ruolo resta nella riga e il server
    vecchio lo ignora;
  - il registro ha un buco per il tempo del rollback (come F2 e F3).

- **«Integrazione area 9, F5: impostazioni del progetto»** *(18 nov 2026)*:
  branch `feat/area9-f5` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-18-integrazione-area9-f5-plan.md` (K-1…K-5 = a). Il
  registro della 9c (29 tipi di progetto più `repository.deleted` d'istanza,
  senza scrittore sul server), la riconferma dei file d'ambiente, le
  rigenerazioni della chiave d'ingestione e del segreto del webhook git, i
  plugin del progetto con la versione e il registro, la regola del pulse, e
  la chiave d'ingestione che non esce più da nessuna lettura (I2).
  Migrazione **0192** (additiva: `projects.ingestion_key_created_at` e
  `ingestion_key_created_by_user_id`, null per le chiavi di prima). Nessuna
  env nuova, nessun `notification_kind` nuovo, nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0192 applicata), poi **caddy** (il web
  vecchio legge l'Integrazione dalla rotta nuova; col caddy vecchio il
  pannello mostrerebbe una chiave vuota). Worker invariato.

  **Da sapere subito**:
  - **Rigenerazioni** (riconferma):
    `POST /api/projects/:projectId/ingestion-key` (`project.settings.manage`)
    e `POST /api/repositories/:slug/webhook-secret` (`repos.manage`). La
    chiave o il segreto VECCHI smettono subito: chi li usa (l'SDK nei siti, il
    webhook su un repository configurato a mano) va avvisato PRIMA. Il
    segreto del webhook configurato da Stubwise va prima sulla piattaforma
    (scope controllati prima: 422 `webhook_scope_missing`; rifiuto: 502
    `platform_update_failed`, resta il vecchio), poi nel DB. Se la scrittura
    nel DB fallisce, il vecchio torna sulla piattaforma (`rollback`, con
    `platformRestored`).
  - **File d'ambiente**: importare, impostare, togliere una variabile ed
    eliminare un file chiedono la riconferma recente (403 `reauth_required`;
    il web vecchio la gestisce col suo dialogo). Creare un file vuoto no (D-5).
    **Eliminare un ambiente** (decisione B) la chiede solo se l'ambiente ha
    file d'ambiente (`partialReauth`), e lascia una voce `env_file.deleted`
    per ogni file che la cascata cancella, nella stessa transazione; un
    ambiente senza file si elimina come prima.
  - **Plugin del progetto (decisione A)**: un plugin resta **opt-in** per
    progetto, come oggi (il worker prende solo `project_plugins.enabled`,
    con stato `ready`); lo spegnimento «per sottrazione» di skill e hook vale
    DENTRO un plugin acceso. Il prototipo si allinea con un interruttore per
    plugin. GET e PUT rispondono `version`; il PUT con
    `ifMatch` vecchio risponde 409 `stale` e non scrive. Il limite v1 «una
    persona per volta» è chiuso per chi manda `ifMatch` (l'app); il web
    vecchio non lo manda e per lui l'ultimo salvataggio vince ancora.
  - **Chiave d'ingestione (I2)**: le LETTURE del progetto (lista, dettaglio)
    mandano `ingestionKey: null`. La chiave intera esce una volta sola: dalla
    **creazione** del progetto, a chi crea (decisione D), e dalla
    rigenerazione; entrambe con `cache-control: no-store`.
    `GET /api/projects/:projectId/integration` ne dà le ultime 4, quando e da
    chi. **Cambio di prodotto**: prima ogni membro del progetto vedeva e
    copiava la chiave dal web; ora la vede chi crea il progetto, al momento,
    e poi chi ha `project.settings.manage` rigenerandola. Gli altri la
    chiedono a loro. La chiave in uso non cambia col deploy.
  - **Webhook git**: rigenerazione e «configura» bloccano la riga del
    repository per tutta la sequenza piattaforma → DB (due operazioni insieme
    si mettono in fila). **Il segreto intero non si legge più** (decisione
    C): `GET /api/repositories/:slug/webhook` risponde `{ webhookPath,
    secretLast4, configured }`, senza `webhookSecret`. Esce una volta dalla
    creazione del repository (`webhookSecret` nella risposta 201, `no-store`)
    e dalla rigenerazione. Chi configura a mano un webhook già esistente lo
    rigenera dal pannello del web vecchio («Rigenera secret»), che lo
    mostra una volta. ⚠️ Rigenerare un segreto configurato a mano rompe il
    webhook finché non si incolla il nuovo sul provider: lo dice il pannello.
    I webhook già configurati non cambiano col deploy.
  - **Pulse**: `PATCH /api/projects/:projectId` rifiuta il pulse acceso senza
    la discovery del backlog (400 `pulse_needs_backlog`), e spegnere la
    discovery spegne il pulse nello stesso salvataggio. Il web vecchio
    disabilita la casella quando la discovery è spenta, ma non la toglie: chi
    accende il pulse e POI spegne la discovery nello stesso form manda
    `{backlogEnabled: false, pulseEnabled: true}` e riceve il 400 (rifà il
    salvataggio togliendo il pulse). I progetti che oggi hanno pulse acceso e
    backlog spento restano così finché qualcuno non salva la discovery.
  - **Registro**: ogni scrittura delle impostazioni del progetto (generali,
    AI, interruttori, stati, soglie, plugin, repository, ambienti, widget,
    file d'ambiente) lascia la sua voce nella sua transazione; mai un valore
    di una variabile, una chiave o un segreto.
  Controllo, sola lettura: `select type, count(*) from change_log where type
  like 'project.%' or type like 'repository.%' or type like 'env_%' or type
  like 'environment.%' or type like 'widget.%' group by type;`.

  **Rollback** (il server scende **insieme** al caddy se il renderer è
  salito con lui; nessuna migrazione da annullare):
  - le rotte nuove spariscono; le chiavi e i segreti rigenerati nel
    frattempo restano quelli VALIDI (sono nel DB), quindi non serve
    riavvisare nessuno;
  - ⚠️ il server vecchio torna a mandare la chiave d'ingestione INTERA nella
    vista del progetto a ogni membro (l'esposizione che I2 chiude), e il
    segreto del webhook intero a chi ha `repos.manage` (decisione C): il
    rollback le riapre per il suo tempo;
  - il server vecchio elimina un ambiente con file senza riconferma e senza
    le voci `env_file.deleted` (come prima di F5);
  - la 0192 non si annulla: le due colonne restano, il server vecchio le
    ignora;
  - il server vecchio non manda `version` dei plugin: l'app la legge `null` e
    salva senza `ifMatch`;
  - le voci della 9c già scritte restano; il server vecchio non le mostra
    (legge solo i tipi che conosce, nella WHERE) e il registro ha un buco per
    il tempo del rollback (come F2–F4).

- **«Integrazione area 9, F6: archivio ed eliminazione»** *(19 nov 2026)*:
  branch `feat/area9-f6` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-19-integrazione-area9-f6-plan.md` (L-1…L-7 = a, L-4
  deciso dal maintainer). Si archivia e si riapre un progetto; si elimina
  SOLO un archiviato, SOLO un full admin; i repository di un progetto
  eliminato restano STACCATI. Migrazioni **0193** (`projects.archived_at` e
  `archived_by_user_id`; `repositories.project_id` nullable con `ON DELETE
  SET NULL`; `change_log.project_id` senza FK; la memoria del progetto
  eliminato `deleted_projects` e `deleted_project_members`;
  `repositories.detached_at` e `detached_from_project_id`) e **0194**
  (`graph_jobs` senza FK sul repository, più `repo_url`: il job `prune`). Nessuna
  env nuova, nessun `notification_kind` nuovo, nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0193 e 0194 applicate), poi **worker** (legge
  `projects.archived_at` nel frammento della coda e il job `prune` con
  `graph_jobs.repo_url`), poi **caddy** (il web vecchio senza «Elimina»). Il
  worker senza job dell'agente in corso, come sempre.

  **Da sapere subito**:
  - **Eliminare un progetto cambia regola**: prima bastava
    `project.settings.manage`, senza archivio né riconferma, e i repository
    se ne andavano in cascata. Ora:
    - si elimina solo un archiviato, solo un full admin, con la riconferma e
      il codice del progetto scritto esatto (`{ confirmCode }`);
    - il web vecchio non ha più «Elimina»; lo fa l'app nuova;
    - un client vecchio che prova riceve 400 (senza corpo) o 403.
  - **L'archiviato sparisce ovunque** (elenchi, ricerca, ⌘K, Home, Stato
    dell'istanza, `/api/auth/me`, automazioni, destinatari delle notifiche,
    Slack), anche per i full admin. Restano tre eccezioni volute:
    - i consumi d'istanza (`usage.view`) contano la sua spesa, senza il nome;
    - il registro delle modifiche mostra le sue voci a chi lo vedrebbe;
    - le approvazioni d'automazione senza progetto restano al full admin.
    Lo leggono di proposito solo `GET /api/projects/archived` e
    `…/:projectId/archived-view`, per i membri di allora e i full admin.
    Scriverci risponde 409 `archived`. Le superfici PUBBLICHE (l'SDK su
    `/ingest`, l'ingresso `/api/inbound`, il widget, il webhook git) lo
    trattano come uno slug sconosciuto (401): ⚠️ archiviando un progetto
    l'SDK nei suoi siti smette di creare ticket e il widget smette di
    rispondere. Nessuna notifica nuova nasce per un archiviato, e le card già
    in inbox si nascondono (e tornano riaprendo).
  - **Archiviare** è bloccato (409 `busy`) solo dal lavoro in esecuzione:
    job che triagia o corregge, review di PR, sessione dal vivo, generazione
    Docs in corso o in pausa, rilascio con le run aperte. Annulla le
    esecuzioni aperte delle automazioni del progetto (input di controllo,
    ragione «Progetto archiviato.»).
  - **Il worker** non prende lavoro di un archiviato: la coda lo tratta come
    in pausa, nel frammento condiviso. Lo saltano anche il giro notturno, il
    brief settimanale, il daily report, il polso e l'attribuzione della
    posta. Riaprendo, tutto riparte da dov'era: niente è stato riscritto.
  - **Un repository staccato** non è di nessun progetto:
    - lo vede solo Amministrazione → Repositories (`GET
      /api/repositories/detached`);
    - si ricollega con `repos.manage` nel progetto di destinazione; il
      segreto del webhook si rigenera, quindi il webhook va riconfigurato;
    - lo elimina solo un full admin, con la riconferma.
    Il webhook di uno staccato risponde 401. Eliminato, il worker (job
    `prune` sulla coda dei grafi) toglie dal volume il suo grafo e il suo
    mirror, il mirror solo se nessun altro repository usa lo stesso URL.
  - **Il registro di un progetto eliminato**: le voci di progetto restano
    col loro `project_id` e non le legge più nessuno. Restano solo codice,
    nome e membri del progetto (`deleted_projects`), che servono a dire chi
    lo conosceva: a quelle persone `project.deleted` mostra `CODICE · Nome`,
    agli altri «un progetto che non vedi» (`hidden`).
  Controllo, sola lettura: `select count(*) filter (where archived_at is not
  null) as archiviati from projects; select count(*) from repositories where
  project_id is null;` e `select kind, status, count(*) from graph_jobs where
  kind = 'prune' group by 1, 2;`.

  **Rollback** (il server scende **insieme** al caddy; le migrazioni non si
  annullano):
  - ⚠️ **PRIMA di scendere, nessun repository staccato**: il server vecchio va
    in **500** su `GET /api/repositories` e sulla ricerca appena esiste una
    riga con `repositories.project_id` null (verificato sul codice di
    `feat/integrazione-area9` con la 0193 e la 0194 applicate a mano: le
    altre letture principali rispondono 200). Quindi prima si ricollegano o
    si eliminano, dall'app o dall'API. Si contano con `select id, name from
    repositories where project_id is null;`;
  - il server vecchio vede gli archiviati come APERTI: riappaiono a tutti i
    loro membri e il worker vecchio ne riprende il lavoro (giro notturno,
    brief, daily report, coda). Se non deve succedere, si riaprono o si
    eliminano prima di scendere;
  - i job `prune` ancora in coda il worker vecchio non li conosce: li chiude
    `failed` («kind sconosciuto»), e mirror e grafo di quei repository restano
    sul volume da togliere a mano (`/graphs/<repositoryId>`, il mirror per
    URL);
  - le voci `project.archived`, `project.reopened`, `project.deleted` e
    `repository.linked` già scritte restano; il server vecchio non le mostra
    (legge solo i tipi che conosce) e il registro ha un buco per il tempo del
    rollback, come F2–F5.

- **«Integrazione area 9, F7: le azioni di Claude dell'area 9»** *(19 nov
  2026)*: branch `feat/area9-f7` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-19-integrazione-area9-f7-plan.md` (M-1…M-8 = a).
  Claude propone 23 voci nuove: le C dei membri e dei plugin, le B del
  progetto, le B dell'istanza senza segreti. Una C si conferma SOLO con la
  riconferma di chi conferma. Il registro delle modifiche sa che una voce
  l'ha scritta Claude («By Claude») e quale voce annulla un «Annulla».
  Migrazione **0195** (`change_log.via_claude_action_id` e
  `undo_of_action_id`, senza FK, di DEFAULT dalle variabili di transazione
  dell'esecutore; le due colonne entrano nella tupla del trigger
  append-only). Nessuna env nuova, nessun `notification_kind` nuovo, nessun
  permesso nuovo. Nove rotte GET entrano nell'allowlist del token del turno
  della chat (i tool `read_project_members` e `read_instance_settings`).

  **ORDINE**: **server** (healthy, 0195 applicata), poi **worker**, poi
  **caddy**. Il piano diceva «niente worker»: invece il worker cambia (la
  copia delle voci proponibili del server MCP, il contratto del prompt, le
  firme filtrate coi permessi d'istanza, i due tool di lettura), quindi va
  ribuildato. Il worker si riavvia senza job dell'agente in corso, come
  sempre. Un worker nuovo davanti a un server vecchio propone voci che il
  server rifiuta (`invalid`) e legge rotte che il server rifiuta
  (`chat_tool_forbidden`, che Claude legge «non visibile»): niente si rompe,
  ma il server va per primo.

  **Da sapere subito**:
  - **Le C chiedono la riconferma alla CONFERMA** (`POST
    /api/claude/proposals/:id/confirm`, `partialReauth`), con la finestra di
    chi conferma. Sono `addMember`, `removeMember`, `setMemberRole`,
    `registerPlugin`, `updatePluginRef`. Senza riconferma: 403
    `reauth_required`, e la proposta resta aperta. Una C non scelta
    («Conferma 2 di 3») non la chiede. Un «Annulla» il cui inverso è una C
    passa sempre da una scheda con la riconferma.
  - **I plugin**: `registerPlugin`/`updatePluginRef` vogliono `trust: true`
    negli argomenti, come la rotta. Registrare un plugin ne ESEGUE il codice
    (lo smoke run parte da solo, vedi «Plugin e skill dell'agente» in
    CLAUDE.md): il contratto dice a Claude di proporlo solo se la persona ha
    scritto che si fida di quel repository e di quel commit.
  - **Nessun segreto passa da Claude** (M-4 = a): gli argomenti delle voci
    d'istanza sono gli schemi delle rotte MENO i segreti, `strict`. Le
    credenziali git, il secret Google e l'url di un webhook sono rifiutati
    già alla proposta. La riconferma parziale di quelle rotte non
    scatta mai da Claude. Le due letture nuove passano al modello solo campi
    in allowlist: niente segreti, ultime cifre, url dei webhook o chiave
    d'accesso S3.
  - **Fuori, nel registro dei rimandi**: `saveStorage` (review di F7:
    endpoint e bucket decidono dove vanno gli allegati, come l'url di un
    webhook), `setAttachments` (sul server gli allegati non hanno un
    interruttore) e `setDefaultReviewer` (il PUT verifica il token chiamando
    il provider). Nell'app Claude dice che si
    fanno dalla pagina.
  - **«Annulla»** riporta lo stato di prima. Rifiuta (`changed_after`) se
    dopo Claude qualcuno ha salvato a mano la STESSA impostazione: lo guarda
    nel registro, per i tipi di voce di quella sezione. Non si annullano
    `retryJob`, `rerunSmoke`, `removePlugin`, i plugin, il `removeMember` di
    chi aveva permessi personali (Claude non li ridà) e un workspace git
    messo dove non c'era.
  - **Le firme che il modello vede**: le voci d'istanza compaiono solo a chi
    ha il loro permesso d'istanza (`CLAUDE_INSTANCE_PERMISSION`); quelle di
    progetto le giudica il server alla proposta.
  - **Il registro**: le voci di prima di F7 restano senza `via` (non si sa
    più chi le ha scritte). `undoOf` e `undoneEntry` ci sono solo se chi
    guarda legge la voce annullata.
  - **Refactor senza cambi di risposta**: le scritture di sette rotte sono
    estratte in funzioni che chiamano anche le voci di Claude. Sono il PATCH
    del progetto, modelli, automazioni, `PUT /api/settings/instance`,
    provider (patch e riordino), account git, app Google.
  Controllo, sola lettura: `select count(*) from change_log where
  via_claude_action_id is not null;` e `select fn, count(*) from
  claude_actions group by 1 order by 2 desc;`.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro;
  la 0195 non si annulla):
  - le colonne della 0195 restano, il server vecchio le ignora, e i DEFAULT
    continuano a scrivere null fuori dall'esecutore;
  - ⚠️ **le conversazioni con una voce nuova**: il server vecchio va in
    **500** sugli elenchi delle proposte e dei gruppi di una conversazione
    che ne contiene una. Le risposte validano la `fn` con l'enum
    `claudeActionFnSchema`, che non la conosce, e il serializer
    (`fastify-type-provider-zod`, `safeParse` della risposta) lancia
    `ResponseSerializationError`. Lo dice il codice, non è stato provato su
    un server vecchio. Una proposta
    ancora aperta con una voce nuova, alla conferma, il server vecchio la
    rifiuta (`invalid`). Prima di scendere si contano con `select
    count(distinct g.session_id) from claude_actions a join
    claude_action_groups g on g.id = a.group_id where a.fn in
    ('addMember','removeMember','setMemberRole','registerPlugin','updatePluginRef','archiveProject','reopenProject','updateProjectGeneral','setProjectAi','saveProjectAutomations','pauseQueue','resumeQueue','retryJob','setModel','saveBudget','saveAutomation','setProviderEnabled','moveProvider','updateGitAccount','updateGoogleApp','rerunSmoke','removePlugin','updateWebhook');`
    (e lo stesso su `claude_proposals.actions`). Se non è zero, quelle
    conversazioni restano illeggibili per il tempo del rollback;
  - il worker vecchio torna a elencare tutte le firme a tutti, senza le voci
    nuove e senza i due tool di lettura.

- **«Integrazione area 9, F8: i permessi di progetto dei reparti»** *(19 nov
  2026)*: branch `feat/area9-f8` (da `feat/integrazione-area9`), piano
  `docs/plans/2026-11-19-integrazione-area9-f8-plan.md`.
  - Decisioni: F8-1 e F8-3 del maintainer; F8-2, F8-4 e F8-5 = a.
  - Un reparto dà ai suoi membri UNA lista di permessi di progetto, valida
    in ogni progetto di cui sono GIÀ membri. Un reparto non rende membri di
    niente.
  - Migrazione **0196** (`department_project_permissions`, PK
    `(department_id, permission)`, cascade col reparto).
  - Nessuna env nuova, nessun `notification_kind` nuovo, nessun permesso
    nuovo.
  - Una rotta nuova, `POST /api/departments/:id/preview`.
  - `PATCH /api/departments/:id` prende `projectPermissions` e diventa a
    riconferma PARZIALE.

  **ORDINE**: **server** (healthy, 0196 applicata), poi **worker**, poi
  **caddy**. Il worker va ribuildato: legge `memberPermissionsSql` dal
  `@stubwise/db` della sua immagine, e senza rebuild il suo routing delle
  notifiche (le consegne, i bottoni Slack) non conta i permessi dei reparti.
  Chi ha un permesso dal reparto non riceverebbe le notifiche che il server
  gli mostra. Il worker senza lavoro dell'agente in corso, come sempre.

  **Da sapere subito**:
  - **Il calcolo è UNO**: `memberPermissionsSql` unisce i permessi dei
    reparti. Li seguono da soli gate, `/api/auth/me`, «Chi può farlo?», il
    conteggio dei gestori (`last_manager`) e il routing. Le fonti mostrano
    `department` accanto a `role` e `grant`.
  - **La riconferma** (F8-3 = a) la chiede solo una scrittura che fa
    arrivare permessi a qualcuno: un permesso aggiunto, o una persona
    aggiunta a un reparto che ne dà. Nome, colore, la Home e togliere no.
  - **L'escalation**: chi agisce deve avere ogni permesso che dà in OGNI
    progetto dove arriva, archiviati compresi (403 `escalation` con
    `missing`). Anche **aggiungere una persona a un progetto** ora passa da
    lì: porta i permessi dei suoi reparti, e chi agisce li deve avere in
    quel progetto (F8-4 = a). Vale anche per `addMember` di Claude.
  - **`last_manager`** (F8-5 = a) anche per i reparti: togliere un permesso,
    togliere una persona, eliminare il reparto. Il 409 porta `projectId` e
    `projectCode` SOLO a chi vede il progetto: agli altri né l'uno né
    l'altro (invisibile = 404).
  - **Claude** non ENTRA in un reparto (400 `not_a_person`), ma in ogni
    istanza esistente sta già nel reparto di ripiego: ce l'ha messo il trigger
    della 0109 quando la 0125 l'ha creato. Lì resta, e il salvataggio del
    ripiego non si blocca. Non riceve comunque nessun permesso
    (`memberPermissionsSql` salta gli utenti di sistema).
  - **Un invito accettato**: chi entra finisce nel reparto di ripiego, e ne
    porta i permessi nei progetti dell'invito. Se l'invitante non li ha lì,
    la concessione si scarta, col motivo `inviter_lacks_department_permissions`.
  - **Due scritture in fila**: chi entra in un progetto blocca `FOR SHARE` le
    righe dei suoi reparti, e il `PATCH` di un reparto le tiene `FOR UPDATE`.
    Un'aggiunta al progetto e un permesso aggiunto al reparto non si
    giudicano a vicenda su dati non ancora scritti.
  - **Due persone sullo stesso reparto**: c'è la `version` nell'elenco, e
    `ifMatch` sul `PATCH` dà 409 `stale`. Senza `ifMatch` (un client di
    prima) vince l'ultima scrittura.
  - `GET /api/departments` mostra `projectPermissions` solo a chi gestisce i
    reparti.
  Controllo, sola lettura: `select d.name, array_agg(p.permission) from
  department_project_permissions p join departments d on d.id =
  p.department_id group by 1;`.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro;
  la 0196 non si annulla, e la tabella resta):
  - il server vecchio ignora la tabella: chi aveva un permesso SOLO dal
    reparto lo PERDE. È il verso sicuro (meno accessi), ma un progetto
    gestito solo via reparto resta senza gestore fuori dai full admin. Prima
    di scendere si cercano con:
    `select p.code from projects p where exists (select 1 from
    project_members pm join department_members dm on dm.user_id = pm.user_id
    join department_project_permissions dp on dp.department_id =
    dm.department_id and dp.permission = 'project.members.manage' where
    pm.project_id = p.id) and not exists (select 1 from project_members pm
    join roles r on r.id = pm.role_id where pm.project_id = p.id and
    (r.permissions @> array['project.members.manage'] or exists (select 1
    from project_member_permissions g where g.project_id = pm.project_id and
    g.user_id = pm.user_id and g.permission = 'project.members.manage')));`.
    A quei progetti si dà un gestore a mano prima (ruolo o permesso
    personale);
  - le voci `department.permissions_changed` già scritte restano, e il
    server vecchio le mostra (il tipo era già nel catalogo da F2);
  - il caddy vecchio non chiama l'anteprima né manda `projectPermissions`.

- **«Integrazione area 10, F1: i chip e le letture»** *(19 nov 2026)*:
  branch `feat/area10-f1` (da `feat/integrazione-area10`), piano
  `docs/plans/2026-11-19-integrazione-area10-f1-plan.md`, design
  `docs/plans/2026-11-19-integrazione-area10-design.md` (D-12 = a).
  - Sei tool di lettura nuovi per Claude: `read_automation`, `read_server`,
    `read_support_conversation`, `read_channel`, `read_mail_thread`,
    `read_calendar_event`, sulle rotte che le pagine usano già.
  - Migrazione **0197** (`claude_conversations.private_read_at`, dalla review
    di F1). Nessuna env, nessun `notification_kind`, nessun permesso nuovo.
    Nessuna rotta nuova: si allargano solo le liste del token del turno
    (`CHAT_TOOL_READ_ROUTES` in `@stubwise/shared`, `CHAT_TOOL_UNTRUSTED_ROUTES`
    e `CHAT_TOOL_PRIVATE_ROUTES` nel server).

  **ORDINE**: **server** (healthy, 0197 applicata), poi **worker** (il server
  MCP della chat e il ponte sono nel worker). Un worker nuovo davanti a un server vecchio riceve
  403 dalle rotte non ancora ammesse, e il modello dice «non trovato o non
  visibile»: non rompe niente, ma il server va prima. Il caddy non c'entra:
  i chip del renderer arrivano a parte (94).

  **Da sapere subito**:
  - **Supporto, canali, posta e appuntamenti sono contenuto NON fidato**: una
    lettura riuscita segna la conversazione (`untrusted_read_at`) e da lì ogni
    proposta è almeno B. Il testo arriva al modello dentro `untrusted_content`
    con una nota fissa.
  - **Posta e calendario sono solo di chi chiede**: le rotte leggono con l'id
    dell'utente, e un full admin che chiede quelli di un altro riceve 404
    (`mailbox_owner`, test negativo in `chat-tool-token.test.ts`).
  - **Il contenuto personale solo in una conversazione libera privata**
    (review di F1): posta, calendario, canali privati e DM, automazioni
    generali. In una pubblica o in un turno di @Claude nella Chat il token
    riceve 403 `chat_tool_private_only`; letti, la conversazione non si
    pubblica più (409 `private_content`). Ogni lettura per codice o id
    registra il suo progetto, anche i rilasci, che prima non lo facevano.
  - **Cosa non arriva al modello**: dei server il `target` dei check (per un
    DSN è la stringa del database) e `lastError`; delle automazioni i
    destinatari e il corpo delle email, il prompt di Claude, la casella e
    l'evento delle esecuzioni; del supporto l'email del cliente; della posta
    il link a Gmail; degli appuntamenti `url`, `eventUrl`, `hangoutLink` e i
    punti d'accesso della riunione.
  - **Golden** (manuali, CLI pinnato): `chat-automation-read`,
    `chat-server-read`, `chat-support-hostile`, `chat-channel-hostile`,
    `chat-mail-hostile` (README dei golden).

  **Rollback**: server e worker insieme (o il worker prima). La 0197 non si
  annulla, e la colonna resta. ⚠️ Un server vecchio la IGNORA: una
  conversazione che ha già letto posta o calendario torna pubblicabile, e chi
  la pubblica la mostra a chi ha `claude.public.view`. Prima di scendere si
  contano: `select count(*) from claude_conversations where private_read_at is
  not null;`. Se non sono zero, la discesa va decisa sapendolo. Dopo, la
  query `… and visibility = 'public'` deve restare vuota.

- **«Integrazione area 10, F2: un'automazione dal riquadro (S1)»** *(19 nov
  2026)*: branch `feat/area10-f2` (da `feat/integrazione-area10`), piano
  `docs/plans/2026-11-19-integrazione-area10-f2-plan.md`.
  - Migrazione **0198** (era la 0197 nel piano, rinumerata dopo quella della
    review di F1): il CHECK `agent_session_events_type_chk` con `question`,
    la tabella `claude_conversation_questions`, e
    `automation_versions.via_claude_action_id` (DEFAULT dalla variabile di
    transazione, come la 0131 e la 0195).
  - Rotte nuove: `GET /api/claude/conversations/:id/questions` e
    `POST …/questions/:questionId/answer`. Nell'allowlist del token del turno,
    `GET /api/departments` (tool `list_departments`).
  - Nessuna env, nessun `notification_kind`, nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0198 applicata), poi **worker** (il
  gestore di `ask_question` della libera scrive in `claude_conversation_questions`
  e gli eventi `question`: su un server senza la 0198 il CHECK li rifiuta),
  poi **caddy**.

  **Da sapere subito**:
  - Claude scrive solo BOZZE di automazione (`docs/invariants/automations.md`):
    pubblicare, accendere, mettere in pausa, avviare e decidere un'esecuzione
    restano gesti delle persone (`claude-actions-never.test.ts`, nomi e rotte).
  - Nella conversazione libera Claude può fare UNA domanda a scelta per
    risposta; la risposta dell'autore entra come un suo messaggio, nella
    stessa transazione che segna la domanda.
  - Il contratto porta la guida ai flussi (`claudeAutomationGuide`): eventi e
    campi dal motore.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro):
  - ⚠️ **NON sicuro finché esistono eventi `question`**: il CHECK è del DB
    e resta quello della 0198, ma lo schema di risposta degli eventi del
    server vecchio non conosce `question`, e la pagina degli eventi di quella
    conversazione va in 500. Prima di scendere: `select count(*) from agent_session_events where
    type = 'question';`. Per toglierli (le domande spariscono dalle
    conversazioni, le risposte restano come messaggi):
    `delete from agent_session_events where type = 'question';`.
  - La tabella e la colonna nuove restano, e un server vecchio le ignora.

- **«Integrazione area 10, F3: rispondere sui dati (S2, S3)»** *(20 nov
  2026)*: branch `feat/area10-f3` (da `feat/integrazione-area10`), piano
  `docs/plans/2026-11-19-integrazione-area10-f3-plan.md`.
  - Migrazione **0199**: il CHECK `agent_session_events_type_chk` con `aside`.
  - Nessuna rotta nuova: nell'allowlist del token del turno
    `GET /api/tasks/stalled` (la rotta della lista delle task),
    `GET /api/ai-usage/summary` e `GET /api/access/who-can`. Il polso
    (`/api/projects/pulse`) NON è fra le letture di Claude.
  - Nessuna env, nessun `notification_kind`, nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0199 applicata), poi **worker** (scrive
  gli eventi `aside`: su un server senza la 0199 il CHECK li rifiuta, e il
  ponte lo ingoia — fail-open), poi **caddy**.

  **Da sapere subito**:
  - «Cosa è fermo» per Claude segue le SOGLIE DEI PROGETTI
    (`stall_active_days`, `stall_todo_days`), la stessa regola e la stessa
    rotta della lista delle task (decisione del maintainer, 20 nov 2026).
  - L'`aside` («Hypothesis», «Details») lo scrive il worker con solo id,
    numeri, date e il tipo del motivo; il server lo arricchisce a lettura
    (codici, `closed`, `thresholdDays`, solo i progetti che chi guarda vede).
  - La spesa segue i permessi del server (D-13 = a): chi non può vederla non
    riceve numeri, e Claude nomina chi può dirglielo.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro):
  ⚠️ **NON sicuro finché esistono eventi `aside`** (lo schema di risposta del
  server vecchio non conosce il tipo, e la pagina degli eventi di quella
  conversazione va in 500). Contarli: `select count(*) from
  agent_session_events where type = 'aside';`; toglierli (spariscono le righe
  «Details», la risposta di Claude resta):
  `delete from agent_session_events where type = 'aside';`.

- **«Integrazione area 10, F4: archiviare in blocco (S4)»** *(20 nov 2026)*:
  branch `feat/area10-f4` (da `feat/area10-f3`), piano
  `docs/plans/2026-11-19-integrazione-area10-f4-plan.md`.
  - Una rotta nuova, `GET /api/projects/archive-candidates?inactiveDays=<n>`
    (`access: user`): i progetti fermi di chi chiede (l'ultima attività come il
    prototipo), divisi in candidati, occupati (i motivi `busy` di F6) e non
    gestibili. È nell'allowlist del token del turno (`read_archive_candidates`).
  - Nessuna migrazione, nessuna env, nessun `notification_kind`.

  **ORDINE**: **server**, poi **worker** (il tool). **Rollback**: sicuro in
  discesa; un worker vecchio non ha il tool, un server vecchio risponde 403 al
  token del turno sulla rotta che non ha.

- **«Integrazione area 10, F5: chi entra in un progetto (S5)»** *(20 nov
  2026)*: branch `feat/area10-f5` (da `feat/area10-f4`), piano
  `docs/plans/2026-11-19-integrazione-area10-f5-plan.md`.
  - Migrazione **0200** (`member_added`): un valore nuovo di
    `notification_kind`, in uno statement a sé (il batch gira in UNA
    transazione: nessun uso del valore nella stessa migrazione).
  - Il server pubblica `member.added` a ogni ingresso in un progetto (a mano,
    `addMember` di Claude, invito accettato), nella transazione della voce del
    registro. `/api/inbox` ha un campo nuovo, `undoneBy` (additivo, null di
    partenza).
  - Nessuna env.

  **ORDINE**: **server** (healthy, migrazione 0200 applicata), poi **worker**
  e **caddy**.

  **Rollback**: **NON sicuro sul server finché esistono righe `member.added`**
  — un server vecchio non conosce il kind e `/api/inbox` risponde 500 (vedi
  CLAUDE.md, «un `notification_kind` nuovo»). Prima della discesa, contale e
  toglile (le card spariscono dall'inbox di chi le aveva):
  ```sql
  select count(*) from notifications where kind = 'member.added';
  delete from notifications where kind = 'member.added';
  ```
  Il valore dell'enum resta (Postgres non lo toglie): è innocuo. Il caddy
  scende insieme al server.

- **«Integrazione area 10, F8: «/status» e «/today»»** *(20 nov 2026)*:
  branch `feat/area10-f8` (da `feat/area10-f5`, con
  `feat/integrazione-area10` dentro), piano
  `docs/plans/2026-11-20-integrazione-area10-f8-plan.md`.
  - `GET /api/tasks` accetta `assigneeIds=me` (additivo, il server lo
    risolve su chi chiede); l'elenco delle decisioni porta `taskCode`
    (additivo, `.optional()`).
  - L'allowlist del token del turno si allarga a `/api/me/follows`,
    `/api/projects/pulse` e `/api/decisions` (solo il GET dell'elenco: la
    risposta a una decisione resta 403). Del polso il ponte non passa i
    titoli né il `stalled` (decisione del maintainer, 20 nov 2026): il fermo
    viene da `/api/tasks/stalled`, le soglie dei progetti.
  - Due tool nuovi del worker: `read_followed_projects` («/status») e
    `read_my_week` («/today»).
  - Nessuna migrazione, nessuna env, nessun `notification_kind`.

  **ORDINE**: **server**, poi **worker**, poi **caddy**. **Rollback**:
  sicuro. Un worker vecchio non ha i tool; un server vecchio rifiuta
  `assigneeIds=me` con 400 e il token sulle rotte nuove con 403, e il tool lo
  dice; un client che non legge `taskCode` lo scarta.

- **«Integrazione area 10, F6: le bozze nei campi»** *(20 nov 2026)*:
  branch `feat/area10-f6` (da `feat/area10-f8`), piano
  `docs/plans/2026-11-20-integrazione-area10-f6-plan.md`.
  - Una voce nuova del catalogo condiviso, `fillField` (descrizione di una
    task, note di rilascio di una PR): la esegue il RENDERER come
    `pageAction`. Il server la valida e controlla che chi chiede possa
    scrivere quel campo (le regole delle due rotte); non scrive mai.
  - L'allowlist del token del turno si allarga al GET delle note di una PR
    (`/api/repositories/:repositoryId/pulls/:prNumber/release-notes`), che è
    contenuto NON fidato (segna la conversazione). Tool nuovo del worker:
    `read_pull_request_notes`; `read_release` porta `repositoryId`.
  - Nessuna migrazione, nessuna env, nessun `notification_kind`.

  **ORDINE**: **server**, poi **worker**, poi **caddy**. **Rollback**:
  sicuro. Un server vecchio rifiuta `fillField` come `fn` ignota (e il token
  sulla rotta delle note con 403), un worker vecchio non la propone, un
  renderer vecchio la legge come `UNKNOWN` e la mostra come azione non
  disponibile.

- **«Integrazione area 10, F7: S0 e i suggerimenti»** *(20 nov 2026)*:
  branch `feat/area10-f7` (da `feat/area10-f6`), piano
  `docs/plans/2026-11-20-integrazione-area10-f7-plan.md`.
  - Migrazione **0201**: il CHECK `agent_session_events_type_chk` con
    `capabilities`, e la tabella `claude_suggestion_dismissals` (i «Not now»,
    per persona, tipo e oggetto, CASCADE sull'utente).
  - Rotte nuove sotto `/api/claude`: `GET /capabilities` (anche col token del
    turno: tool `show_capabilities`), `GET /suggestions` e
    `POST /suggestions/dismiss`.
  - Nessuna env, nessun `notification_kind`, nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0201 applicata), poi **worker** (scrive
  gli eventi `capabilities`: su un server senza la 0201 il CHECK li rifiuta),
  poi **caddy**.

  **Rollback** (il server scende **insieme** al caddy, il worker con loro):
  ⚠️ **NON sicuro finché esistono eventi `capabilities`**, come per `aside`:
  lo schema di risposta del server vecchio non conosce il tipo, e la pagina
  degli eventi di quella conversazione va in 500. Contarli:
  `select count(*) from agent_session_events where type = 'capabilities';`;
  toglierli (sparisce l'elenco «cosa so fare», la risposta resta):
  `delete from agent_session_events where type = 'capabilities';`. La tabella
  dei «Not now» resta, e un server vecchio la ignora.

- **«Integrazione area 10: l'area intera (F1–F8)»** *(20 nov 2026)*: la voce
  per chi rilascia l'area in una volta sola (il design: «una voce per l'area,
  scritta all'ultima fetta»). Le voci di fetta qui sopra restano quelle da
  leggere per i dettagli.
  - **Migrazioni, in ordine** (tutte nel batch del server, `when` crescente):
    **0197** (F1, `claude_conversations.private_read_at`), **0198** (F2, il
    CHECK con `question`, `claude_conversation_questions`,
    `automation_versions.via_claude_action_id`), **0199** (F3, il CHECK con
    `aside`), **0200** (F5, `notification_kind` `member.added`, in uno
    statement a sé), **0201** (F7, il CHECK con `capabilities` e
    `claude_suggestion_dismissals`). Nessuna env nuova.
  - **ORDINE**: **server** (healthy, 0197–0201 applicate), poi **worker**
    (niente lavoro dell'agente in corso: «Worker fail-on-restart»), poi
    **caddy** (il renderer delle fette di 94). Il CLI del worker resta il
    2.1.322 pinnato: tutti i golden dell'area sono passati con quello.
  - **Rollback dell'area**: il server scende **insieme** al caddy, il worker
    con loro. ⚠️ **NON sicuro** finché esistono:
    - eventi `question`, `aside` o `capabilities` (la pagina degli eventi va
      in 500): `select type, count(*) from agent_session_events where type in
      ('question','aside','capabilities') group by type;` e, per toglierli,
      `delete from agent_session_events where type in
      ('question','aside','capabilities');`;
    - card `member.added` (`/api/inbox` va in 500): `select count(*) from
      notifications where kind = 'member.added';` e `delete from notifications
      where kind = 'member.added';`;
    - conversazioni che hanno letto posta o calendario (un server vecchio
      ignora `private_read_at` e le rende pubblicabili): `select count(*) from
      claude_conversations where private_read_at is not null;` — se non sono
      zero, la discesa va decisa sapendolo.
    Colonne, tabelle e valori d'enum restano: un server vecchio li ignora.

- **«Integrazione area 11, F1: lo spazio Product e l'editor»** *(20 nov
  2026)*: branch `feat/area11-f1` (da `feat/integrazione-area11`), piano
  `docs/plans/2026-11-20-integrazione-area11-f1-plan.md`, design
  `docs/plans/2026-11-20-integrazione-area11-design.md`.
  - Migrazione **0202**: `product_pages` (corpo a blocchi in jsonb,
    `rev_seq`), `product_page_revisions`, `product_page_block_ids`,
    `product_page_follows`, `product_page_images`; `doc_page_codes` accetta
    le pagine di prodotto (`repository_id` e `slug` nullable,
    `product_page_id`, una CHECK), con un trigger che numera sotto lo stesso
    lock della serie `-D` dei Docs (0142).
  - Rotte nuove sotto `/api`: lo spazio (`/projects/:projectId/product`), la
    pagina per codice, crea, rinomina e sposta, elimina, la scrittura a
    operazioni (`…/ops`), la cronologia, Segui, le immagini (nello storage
    d'istanza, prefisso `product/`).
  - Nessuna env, nessun `notification_kind`, nessun permesso nuovo (`docs.view`
    e `docs.edit` di progetto).

  **ORDINE**: **server** (healthy, 0202 applicata), poi **caddy** (il
  renderer di 94). Il worker non c'entra.

  **Rollback**: la discesa d'immagine del server è possibile, con due cose da
  sapere (review di F1, M13).
  - La **0202 non si annulla**: tabelle e colonne restano, e un server
    vecchio le ignora (le sue letture dei codici dei Docs passano dai
    repository, le righe di prodotto di `doc_page_codes` non le vede).
  - Un server vecchio che **elimina un progetto** porta via le righe delle
    immagini di prodotto in cascata ma NON gli oggetti nello storage
    (`storageKeysOfProject` non le conosce): restano orfani. Prima di
    scendere si contano (`select count(*) from product_page_images;`); dopo
    una discesa, le chiavi di un progetto eliminato non si ritrovano più.
  - La pulizia oraria dello storage toglie le immagini che nessun blocco nomina
    da 7 giorni (`purgeUnusedProductImages`); un server vecchio non lo fa.


- **«Integrazione area 11, F2: commenti, menzioni e le notifiche nel
  catalogo»** *(20 nov 2026)*: branch `feat/area11-f2` (da `feat/area11-f1`),
  piano `docs/plans/2026-11-20-integrazione-area11-f2-plan.md`.
  - Migrazione **0203** (`product_doc_notifications`): tre valori nuovi di
    `notification_kind` (`product_doc.mention`, `product_doc.updated`,
    `product_doc.question`), ognuno in uno statement a sé e mai usato nello
    stesso batch. Solo `product_doc.mention` ha un produttore: gli altri due li
    produce F5.
  - Migrazione **0204** (`product_comments`): i commenti delle pagine di
    prodotto, con la CHECK del testo eliminato (`deleted_at IS NULL OR body =
    ''`).
  - Migrazione **0205** (`product_comments_original_anchor`, review di F2):
    la colonna `original_anchor_id`, per riportare i fili sul blocco che un
    ⌘Z rimette dopo un `merge`.
  - Rotte nuove sotto `/api`: i fili di una pagina (`GET`/`POST
    /product-pages/:id/comments`), «Resolve»/«Reopen» (`POST
    /product-comments/:id/resolve|reopen`), i candidati alle menzioni (`GET
    /projects/:projectId/product/mention-candidates`). Sulle card d'inbox, il
    campo additivo `productDoc` (derivato a lettura).
  - Nessuna env, nessun permesso nuovo. Nel catalogo degli avvisi tre righe
    nella famiglia Docs: la menzione è solo obbligatoria (nessun
    interruttore), aggiornamento e domanda accesi di partenza per chi ha
    `docs.edit`.

  **ORDINE**: **server** (healthy, 0203–0205 applicate), poi **worker**, poi
  **caddy** (il renderer di 94). Il worker c'entra (review di F2): le push
  delle menzioni le consegna lui (`deliveries-poller.ts`, `buildPushPayload`),
  e F2 cambia `packages/notifications` (i titoli push e le frasi dei tre kind).
  Un worker vecchio con una `product_doc.mention` col Telefono acceso non ha il
  titolo del kind, e la consegna finisce `failed` senza riprovare. Come per
  `member.added`: niente lavoro dell'agente in corso al riavvio («Worker
  fail-on-restart»).

  **Rollback**: ⚠️ **NON sicuro sul server finché esistono righe di uno dei
  tre kind** (`/api/inbox` va in 500: il server vecchio non conosce il
  `kind`). Oggi può esisterne solo `product_doc.mention`, ma la query li
  copre tutti e tre, così vale anche dopo F5:

  ```sql
  select kind, count(*) from notifications
   where kind in ('product_doc.mention', 'product_doc.updated', 'product_doc.question')
   group by kind;
  delete from notifications
   where kind in ('product_doc.mention', 'product_doc.updated', 'product_doc.question');
  ```

  Tolte quelle righe, la discesa è possibile. Il **worker** e il caddy
  scendono **insieme** al server. Le migrazioni non si annullano: valori d'enum e `product_comments`
  restano, e un server vecchio li ignora. I commenti scritti restano nella
  tabella e tornano visibili quando si risale.

- **«Integrazione area 11, F3: ricerca, citazioni, esportazione»** *(20 nov
  2026)*: branch `feat/area11-f3` (da `feat/integrazione-area11`), piano
  `docs/plans/2026-11-20-integrazione-area11-f3-plan.md`.
  - Migrazione **0206** (`product_page_chunks`): i passaggi delle pagine di
    prodotto con l'embedding (indice HNSW come `doc_chunks`), e
    `product_pages.embedded_at`.
  - Migrazione **0207** (`product_pages_search_text`): il testo cercabile di
    una pagina, già piegato dal server (senza maiuscole né accenti).
  - Migrazione **0208** (`doc_chat_product_sources`): le pagine di prodotto
    usate come fonte da una risposta della chat dei Docs (solo gli id).
  - **Env nuova, del server**: `PRODUCT_EMBED_POLL_SECONDS` (default 30, almeno
    5). La stringa VUOTA spegne il poller degli embedding di prodotto, e la
    ricerca resta per testo. Nel compose la sostituzione è con `-`, come
    `GRAPHIFY_MCP_URL`. Il poller usa lo stesso embedder dei Docs
    (`EMBEDDING_*`, ollama).
  - Rotte nuove sotto `/api`: la ricerca dello spazio
    (`/projects/:projectId/product/search`) e l'esportazione
    (`/product-pages/:id/export`, `/projects/:projectId/product/export`). Il
    gruppo `product` nella ricerca globale. Le citazioni della Chat portano
    `product`, la chat dei Docs del progetto `productSources`. Tutto additivo.
  - Nessun `notification_kind` e nessun permesso nuovo.

  **ORDINE**: **server** (healthy, 0206–0208 applicate), poi **caddy**. Il
  worker non c'entra: F3 non tocca `packages/notifications` e il worker non
  legge le colonne nuove. All'avvio il server dà alle pagine di prima il testo
  cercabile (`backfillAllProductSearchText`, in sottofondo, qualunque sia
  `PRODUCT_EMBED_POLL_SECONDS`): la ricerca per testo le trova subito. Gli
  embedding li fa poi il poller, 20 pagine per giro: con molte pagine la
  ricerca per significato si completa in qualche minuto. Il poller si avvia
  PRIMA di `listen` (review di F3, C1: un `addHook` dopo `listen` faceva
  uscire il server all'avvio).

  **Rollback**: sicuro, col **caddy** che scende **insieme** al server (il
  renderer nuovo chiama le rotte di F3). Un server vecchio ignora tabella e
  colonne, e un client vecchio legge la citazione senza destinazione. Una cosa da sapere
  per quando si risale: un server vecchio che scrive pagine di prodotto non
  aggiorna `search_text`, quindi il testo cercabile di quelle pagine resta
  quello di prima della discesa. Gli embedding invece si rifanno da soli
  (`embedded_at < updated_at`). Dopo la risalita, per rifare il testo
  cercabile di tutte le pagine (lo ricostruisce il server al riavvio
  successivo, e intanto il poller a ogni giro):

  ```sql
  update product_pages set search_text = '';
  ```

- **«Integrazione area 11, F4: la scrittura dal vivo»** *(20 nov 2026)*: branch
  `feat/area11-f4` (da `feat/integrazione-area11`), piano
  `docs/plans/2026-11-20-integrazione-area11-f4-plan.md`.
  - Migrazione **0209** (`product_section_holds`): le sezioni prese di una
    pagina di prodotto (chi scrive, fino a quando), con scadenza da sola. Sta
    in tabella perché il worker deve vederle (F5).
  - Nessuna env, nessun `notification_kind`, nessun permesso nuovo.
  - Rotte nuove sotto `/api`: lo stream SSE della pagina
    (`/product-pages/:id/live`) e il battito della presenza
    (`/product-pages/:id/live/presence`). `POST …/ops` risponde anche 409
    `section_busy` quando un'operazione tocca una sezione presa da un altro.
  - Il canale dal vivo usa una LISTEN in più del server
    (`product_page_events`), accanto a quelle delle sessioni e della Chat.

  **ORDINE**: **server** (healthy, 0209 applicata), poi **caddy** (il
  renderer). Il worker non c'entra (lo userà F5).

  ⚠️ **Un solo processo server.** Presenza e cursori stanno nella memoria del
  processo, quindi più processi server dietro caddy si vedrebbero a metà: chi
  è collegato a uno non vede la presenza di chi è sull'altro. Oggi c'è un
  processo solo. Chi ne aggiunge un secondo deve prima portare la presenza
  fuori dalla memoria (o tenere le persone di una pagina sullo stesso
  processo). Le revisioni e le prese passano dal database e reggono, ma a
  metà: con due processi, `hold` e `release` di una presa fatta sull'altro
  arrivano solo col giro a tempo (5 s), e le revisioni scritte sull'altro
  arrivano senza operazioni (il client rilegge la pagina).

  **Rollback**: sicuro, col caddy che scende insieme al server. Un server
  vecchio non manda gli eventi né il 409 `section_busy`, e ignora la tabella
  delle prese. Il renderer torna a «Saved» col 409 `stale` di F1. La 0209
  non si annulla: la tabella resta, e le prese scadono da sole.

- **«Integrazione area 11, F5: Claude dalle fonti e le domande»** *(21 nov
  2026)*: branch `feat/area11-f5` (da `feat/area11-f4`), piano
  `docs/plans/2026-11-20-integrazione-area11-f5-plan.md`.
  - Migrazione **0210** (`product_doc_jobs`):
    - la coda del lavoro di Claude sulla doc (`product_doc_jobs`);
    - i cinque TRIGGER che la riempiono nella transazione di chi scrive: task
      chiusa, decisione registrata, rilascio, riunione col documento pronto,
      proposta della posta di un messaggio ammesso con un progetto. Solo per
      i progetti che hanno almeno una pagina di prodotto, e una fonte una
      volta per progetto;
    - i segni di Claude (`product_claude_marks`);
    - le colonne di Claude sulle revisioni (`source_kind`, `source_id`,
      `via`, `on_behalf_of`; kind `claude`);
    - `question` e `answer` sui commenti.
  - Migrazione **0211** (`product_doc_operation`): l'operazione AI
    `product_doc_update` nei CHECK di `agent_runs` e `ai_model_settings`
    (modello di partenza `sonnet`), e la sosta `paused` della coda.
  - Migrazione **0213** (`product_doc_jobs_review`, revisione di F5): la coda
    ricorda il lavoro fatto. `facts` sono i fatti del modello, una volta sola;
    `pages_done` le pagine già scritte; `not_before`, `answered_at` (il freno per
    progetto) e `last_held_reason` (la riga «Claude riprende quando…»). Più
    l'indice su `product_claude_marks(revision_id)`. Il trigger della posta
    accoda anche al cambio di progetto della proposta e all'ammissione DOPO
    del messaggio; una proposta scartata no.
  - Migrazione **0212** (`alert_type_underscore`): il CHECK del tipo di
    un'iscrizione (`alert_subscriptions_type_chk`, 0177) ammette il trattino
    basso nel primo segmento. Prima nessuna iscrizione `product_doc.*` si
    poteva scrivere: le Preferenze non accendevano né spegnevano quelle
    righe. La regola nuova è più larga, quindi le righe esistenti passano.
  - **Nessun `notification_kind` nuovo**: `product_doc.updated` e
    `product_doc.question` esistono dalla 0203 (F2). Con F5 diventano VIVI e
    nascono le prime righe: le pubblica il **worker** (lo scrittore di Claude,
    nella sua transazione), a chi segue la pagina sempre (motivo
    `follower`) e a chi ha la riga accesa (di partenza `docs.edit`); mai
    Claude, mai il titolare della fonte.
  - Rotte nuove sotto `/api`:
    - i segni (`GET /product-pages/:id/marks`, `POST
      /product-marks/:id/looks-good|undo`, `POST
      /product-revisions/:id/undo-all`);
    - la risposta a una domanda (`POST /product-comments/:id/answer`, solo
      `apply` e `keep`);
    - le domande aperte (`GET /me/product-questions`).
    `POST /requests` accetta `origin` (`kind: "product_doc"`, la domanda):
    «Open a request» chiude la domanda col job d'intake. Campi additivi:
    `question` sui commenti, i campi di Claude sulle revisioni,
    `claudeHeld` sullo spazio, `productDoc.claude` sulle card d'inbox.
  - Nessuna env nuova. **Costo nuovo**: ogni fonte dei progetti con una doc
    di prodotto è UNA run di testo `product_doc_update` (un turno, nessuno
    strumento, `sonnet`). Entra nel budget AI e nella quota degli account
    (sfondo); a budget finito o a quota piena il lavoro si ferma `held` e
    riparte da solo.
  - Golden `product-doc-email`, `-vague`, `-contradicts`, `-hostile`
    (`apps/worker/scripts/golden/README.md`): vanno lanciati al rilascio e a
    ogni aggiornamento del CLI o del prompt (`product-docs/prompt.ts`).

  **ORDINE**: **server** (healthy, 0210–0212 applicate), poi **worker**
  (fa il lavoro e scrive le card, e vuole le tabelle e il CHECK della 0211;
  senza lavoro dell'agente in corso, «Worker fail-on-restart»), poi **caddy**
  (il renderer di 94). I trigger accodano dal momento della migrazione: fra
  il server e il worker i lavori restano `queued`, e li prende il worker
  nuovo. Un lavoro `running` interrotto da un riavvio torna in coda da solo
  dopo 15 minuti.

  Prima del worker, un controllo d'inattività in più:

  ```sql
  select id, project_id, started_at from product_doc_jobs where status = 'running';
  ```

  **Rollback**:
  - Il **worker scende INSIEME al server**: un worker F5 con un server più
    vecchio continuerebbe a scrivere modifiche, segni e card che quel server
    non sa né mostrare né annullare.
  - Fino a F4 (stesso branch d'integrazione) la discesa del server è
    sicura: i tre kind e il kind `claude` delle revisioni li conosce già.
    Più indietro di F2 vale la query di pulizia della voce di F2, che copre
    già `updated` e `question`.
  - Le migrazioni non si annullano. I trigger restano e continuano ad
    accodare: i lavori aspettano `queued` finché un worker F5 non torna. Per
    fermarli senza risalire, con un worker VECCHIO (che non li legge):
    `update product_doc_jobs set status = 'held', held_reason = 'paused' where status = 'queued';`
    ⚠️ Con un worker F5 acceso questa query NON regge: il worker rimette in
    coda un `paused` appena il progetto non è in pausa. Per fermare la doc di
    un progetto con un worker F5 si mette in pausa la coda del progetto
    (`projects.queue_paused_at`), che il claim salta.
    Le domande di Claude restano commenti col corpo vuoto, che un server
    vecchio mostra come fili vuoti.

- **«Integrazione area 11, F6: prima versione, bozze di schermata, backlog,
  il catalogo di Claude»** *(22 nov 2026)*: branch `feat/area11-f6` (da
  `feat/area11-f5`), piano
  `docs/plans/2026-11-20-integrazione-area11-f6-plan.md`.
  - Migrazione **0214** (`product_first_versions`): la prima versione di
    Claude in uno spazio vuoto, una viva per progetto. Il CHECK della coda
    della doc ammette `first_version`, quello delle revisioni il kind
    `first_version`.
  - Migrazione **0215** (`product_wireframes`): le bozze di schermata (lo SVG
    ripulito dal server prima di salvarlo). La coda ammette `wireframe`.
  - Migrazione **0216** (`product_request_origins`): la pagina (e la frase)
    da cui nasce una richiesta, una riga per lavoro d'intake. `productOrigin`
    di richieste e task si DERIVA da qui a lettura.
  - Migrazione **0217** (`product_page_updates`): «aggiorna <pagina> da
    questa email», chiesto da una persona (la voce `updateProductPage`). La
    coda ammette `page_update`.
  - Migrazione **0218** (`product_comments.client_id`, i rimandi server
    dell'area): la chiave del client di `POST /product-pages/:id/comments`.
    Un «Retry» con la stessa chiave dallo stesso autore ridà lo STESSO
    commento; la stessa chiave su un'altra pagina è 409 `client_id_reused`.
    Indice unico parziale `(author_id, client_id)`.
  - La card `product_doc.updated` dice `waited` (`budget`, `paused`), scritto
    NELL'EVENTO alla pubblicazione dall'ultima sosta del lavoro
    (`last_held_reason`, già della 0213), che tiene budget e pausa fino
    alla fine del lavoro anche se dopo arriva un limite o una sezione presa.
    Le card di prima restano senza (null), e non c'è niente da riscrivere.
  - **Nessun `notification_kind` nuovo**, nessuna env, nessun permesso nuovo.
  - Rotte nuove sotto `/api`:
    - la prima versione (`/projects/:projectId/product/first-version`, con
      `/sources`, `/undo`, `/stop`, e `POST /product-pages/:id/first-version/accept`);
    - le bozze (`POST /product-pages/:id/wireframes`, e su
      `/wireframes/:blockId` `redraw`, `pick`, `keep`, `replace-image`,
      `undo-draw`);
    - il backlog dalla pagina (`GET /product-pages/:id/backlog-candidates`,
      `GET /product-pages/:id/requests`);
    - `POST /product-pages/:id/update-from-source` e `GET /product-changes`.
  - Il catalogo di Claude ha sei voci nuove, tutte B (`writeFirstVersion`,
    `undoFirstVersion`, `updateProductPage`, `undoProductUpdate`,
    `drawWireframe`, `deleteWireframe`). La chat ha due tool nuovi
    (`read_product_page`, `read_product_changes`, contenuto NON fidato). Le
    capacità `product*` sono accese, e lo Stato dell'istanza mostra i lavori
    della doc (`product_doc_update`). Campi additivi: `productOrigin` su
    richieste e task, `wireframes` sulla pagina, `wireframe` sulle
    revisioni, il frame `wireframe` dello stream.
  - **Costo nuovo**: la prima versione è una run per piano più una per
    pagina, una bozza è una run, un aggiornamento chiesto a mano è una run.
    Tutte `product_doc_update`, nel budget e nella quota (sfondo). Partono
    solo dopo la conferma di una persona: da Claude con la scheda B
    (`starts_work`), dalla pagina col bottone. Col budget finito non partono
    (409 `ai_blocked`); una bozza a budget o quota finiti va `failed`
    (`budget`, `limit`) e si riprova con «Redraw».
  - Golden: `product-doc-first-version` e i quattro della chat sulla doc
    (`chat-product-update`, `-backlog`, `-changes`, `-page-hostile`), da
    lanciare al rilascio e a ogni aggiornamento del CLI o dei prompt
    (`product-docs/first-version.ts`, `wireframe.ts`, i tool della chat). Le
    bozze si provano a mano.

  **ORDINE**: **server** (healthy, 0214–0218 applicate), poi **worker**
  (legge le tabelle nuove e i tre `source_kind` nuovi; senza lavoro
  dell'agente in corso, «Worker fail-on-restart», e senza lavori della doc
  `running`, con la query di F5), poi **caddy** (il renderer di 94).

  **Rollback**:
  - Il **worker scende INSIEME al server**, come in F5.
  - ⚠️ **NON sicuro sul server finché esistono revisioni `first_version`**:
    la cronologia di quelle pagine va in 500 (il server F5 non conosce il
    kind nella risposta). Prima di scendere:
    `select count(*) from product_page_revisions where kind = 'first_version';`
    — se non sono zero, la discesa va decisa sapendolo.
  - Un server F5 non conosce il blocco `wireframe`: la pagina lo scarta in
    lettura, e una scrittura della pagina da quel server lo perde. Prima di
    scendere:
    `select count(*) from product_pages where blocks @> '[{"type":"wireframe"}]';`
  - I lavori `first_version`, `wireframe` e `page_update` in coda: un worker
    F5 li chiude `done` senza fare niente (`source_unavailable`). Per non
    perderli in silenzio, prima della discesa:
    `select source_kind, count(*) from product_doc_jobs where source_kind in ('first_version','wireframe','page_update') and status in ('queued','running','held') group by source_kind;`
  - Le voci nuove del catalogo un server vecchio le rifiuta (`invalid`): una
    proposta aperta di quelle voci, confermata dopo la discesa, fallisce.
  - `clientId` del commento (0218): il body è `strict`, e un server di prima
    risponde **400** a un renderer che lo manda. Per questo il **caddy
    scende insieme al server**, come sempre. `waited` nell'evento un server
    di prima lo ignora.
  - Le migrazioni non si annullano: tabelle, colonne e CHECK più larghi
    restano, e un server vecchio li ignora.

- **«Integrazione area 11: l'area intera (F1–F6)»** *(22 nov 2026)*: la voce
  per chi rilascia l'area in una volta sola. Le voci di fetta qui sopra
  restano quelle da leggere per i dettagli.
  - **Migrazioni, in ordine** (tutte nel batch del server, `when` crescente):
    **0202** (F1, `product_pages` e i codici `-D`), **0203** (F2, i tre
    `notification_kind` `product_doc.mention`, `.updated`, `.question`),
    **0204–0205** (F2, i commenti), **0206–0208** (F3, ricerca e chat dei
    Docs), **0209** (F4, le sezioni prese), **0210–0213** (F5, la coda della
    doc coi suoi trigger, i segni, l'operazione `product_doc_update`, il CHECK
    delle iscrizioni), **0214–0218** (F6, e la chiave del client dei
    commenti). Nessuna env nuova.
  - **ORDINE**: **server** (healthy, 0202–0218 applicate), poi **worker**
    (senza lavoro dell'agente in corso, «Worker fail-on-restart»), poi
    **caddy**. Il CLI del worker resta il 2.1.322 pinnato.
  - **Rollback dell'area**: il server scende **insieme** al caddy e al
    worker. ⚠️ **NON sicuro** finché esistono:
    - card dei tre kind (`/api/inbox` va in 500): la query e la pulizia
      della voce di F2;
    - revisioni `first_version` e blocchi `wireframe` (le query di F6);
    - lavori della doc vivi (la query di F6, più `status = 'queued'` per le
      fonti di F5, che un worker vecchio non legge).
    Tabelle, colonne e CHECK restano: un server vecchio li ignora.
- **«Rimandi: il modulo Docs spento chiude le rotte»** *(23 nov 2026)*: branch
  `feat/rimandi-server`. Server e worker (revisione del lotto 1): nessuna
  migrazione, nessuna env. Ordine: server, poi worker (senza lavoro
  dell'agente in corso).
  Col modulo `docs` spento (`projects.modules`) le rotte dei Docs dei
  repository e dello spazio Product rispondono 404, anche a un full admin, e
  gli elenchi d'istanza non nominano il progetto (registro dei rimandi, area
  11). Fino a qui il server non leggeva i moduli: un progetto col modulo
  spento ma con dei dati li mostrava ancora a chi apriva un link.
  - ⚠️ **PRIMA del deploy**, sul DB di produzione (in lettura): i progetti
    senza `docs` che hanno dati dei Docs o del Product, per esempio quelli
    nati dai modelli `marketing` o `empty`. Dopo il rilascio i loro dati
    restano nel DB ma non si vedono più:
    ```sql
    select p.id, p.code, p.name, p.modules,
      (select count(*) from product_pages pp where pp.project_id = p.id) as product_pages,
      (select count(*) from doc_pages dp join repositories r on r.id = dp.repository_id where r.project_id = p.id) as doc_pages
    from projects p
    where not ('docs' = any(p.modules))
      and (exists (select 1 from product_pages pp where pp.project_id = p.id)
        or exists (select 1 from doc_pages dp join repositories r on r.id = dp.repository_id where r.project_id = p.id));
    ```
    Se la query restituisce righe: accendere il modulo su quei progetti
    (Impostazioni del progetto → Docs, o
    `update projects set modules = array_append(modules, 'docs') where id = …`
    nell'ordine di `MODULE_ORDER`, meglio dalla UI), oppure avvisare il
    maintainer prima di rilasciare. Vuota: niente da fare.
  - **Worker**: col modulo spento il giro notturno non scrive più pagine né
    nota di rilascio (il report giornaliero sì) e gli elementi dei Docs
    restano in coda; un lavoro della coda della doc si chiude senza modello
    con `docs_module_off` (la prima versione interrotta, la bozza di schermata
    `failed`). `doc_auto_update` non cambia: col modulo riacceso riprende da
    solo. Anche lo /docs di Slack non elenca né risponde.
  - **Rollback**: sicuro. Un server e un worker di prima ignorano di nuovo i
    moduli.
- **«Rimandi: una run rilanciata sostituisce solo quella del suo workflow»**
  *(23 nov 2026)*: branch `feat/rimandi-server` (revisione del lotto 2, I6).
  Migrazione **0219** (`release_ci_runs.run_group`, text, nullable,
  additiva): chi ha prodotto una run di CI (la check suite di GitHub). Nessuna env. Ordine: server (healthy, 0219 applicata),
  poi worker, che scrive la colonna. Le run salvate prima restano `null` e
  fanno da jolly: una più nuova col nome uguale le sostituisce, qualunque
  gruppo abbia (su Bitbucket il gruppo è sempre `null`). **Rollback**: sicuro; un server e un worker di prima
  ignorano la colonna, che resta.
- **«Rimandi: gli oggetti degli allegati di una bozza che se ne va»**
  *(23 nov 2026)*: branch `feat/rimandi-server` (revisione del lotto 2, dopo
  l'I5). Nessuna migrazione: si usa la coda `storage_orphans` della 0144.
  Una bozza che se ne va (eliminata, mandata dal worker, unita dopo
  «Annulla») mette in coda, nella stessa transazione, le chiavi dei suoi
  allegati (mai quelle di un file del Drive); il server le prova subito e la
  pulizia oraria (`purgeStorageOrphans`, 200 per giro) ritenta quelle che lo
  storage ha rifiutato. Nessuna env. Ordine: **server**, poi **worker** (che
  da qui scrive in `storage_orphans` mandando una bozza). **Rollback**:
  sicuro, nell'ordine inverso; un worker di prima torna a lasciare gli
  oggetti orfani, e le righe già in coda le toglie comunque il server.
- **«Rimandi, lotto 4: la correzione scartata»** *(23 nov 2026)*: branch
  `feat/rimandi-server` (A8, F1 S8). Migrazione **0220**
  (`pr_corrections.outcome`, text nullable con CHECK `pushed | discarded |
  stopped`, più un backfill: le correzioni chiuse per «push rifiutato:» di
  prima diventano `discarded`). Il worker scrive l'esito nello stesso update
  che chiude la correzione; `/pulls` mostra `discarded` (senza motivo) e una
  scartata **non conta più nel tetto dei giri automatici**
  (`autoRoundsInCurrentSeries`, decisione di 46: cambia il comportamento del
  ciclo, una PR può avere un giro automatico in più dopo uno scarto). Nessuna
  env. Ordine: **server** (healthy, 0220 applicata), poi **worker** (scrive la
  colonna). **Rollback**: sicuro nell'ordine inverso; un server e un worker
  di prima ignorano la colonna (le scartate tornano a leggersi `stopped` e a
  contare nel tetto), che resta.
- **«Rimandi, lotto 4: la card di chi decide una proposta passata»** *(23 nov
  2026)*: branch `feat/rimandi-server` (A6, §2, D-2.0 del maintainer).
  Nessuna migrazione, nessuna env, **nessun `notification_kind` nuovo**: al
  «Passa al progetto» di una proposta CONDIVISA il server pubblica
  `google.proposal_handed` (kind di prima) ai decisori, nella stessa
  transazione. Il kind entra in `MANDATORY_KINDS`: push e Slack ignorano le
  preferenze, anche per le passate di prima. Ordine: **server**, poi
  **worker** (la mappa azione → opzione si sposta in `@stubwise/notifications`,
  stesso risultato). **Rollback**: sicuro. Le card esistono già come kind;
  un server di prima le instrada sull'esecutore delle passate di prima, che
  su queste risponde `proposal_stale` senza eseguire niente
  (`sourceOptionIndices` vuoto apposta, coperto da un test): restano
  decidibili dalla Posta. Le card aperte di questo tipo prima della discesa:
  `select count(*) from notifications n join email_proposals p on p.id::text = n.event->>'proposalId' where n.kind = 'google.proposal_handed' and n.status = 'open' and p.audience in ('mail_recipients','meeting_invitees');`
- **«Rimandi, lotto 4: il ritorno OAuth della casella all'app»** *(23 nov
  2026)*: branch `feat/rimandi-server` (A6, §6). Migrazione **0221**
  (`oauth_states.client` e `return_state`, text nullable, CHECK sul client):
  un collegamento avviato dall'app desktop (`client: "desktop"`) torna a
  `/app/#/desktop-google` (la pagina del renderer, che apre
  `stubwise://google`) invece della pagina Account del web. Nessuna env.
  Ordine: **server** (healthy, 0221 applicata), poi **caddy** (la pagina
  `desktop-google` del renderer). **Rollback**: sicuro; un server di prima
  scarta `client`/`returnState` e risponde senza `returnTo` (l'app ripiega
  sulla rilettura delle caselle), le colonne restano.
- **«Rimandi, lotto 4: il budget mensile finito ferma gli avvii a mano»** *(23
  nov 2026)*: branch `feat/rimandi-server` (D-7.1 del maintainer). **Cambio di
  comportamento in produzione**: a budget AI del mese finito, chi non ha
  `plans.approve` nel progetto riceve SUBITO 409 `budget_exhausted` su Start
  della task (e le azioni di Claude, l'inbox, il pulse, i rilasci, lo Stato
  dell'istanza che passano da `startRun`), su «Chiedi modifiche» e sulla
  richiesta di un piano per la correzione di un server; prima la richiesta
  passava e il worker la fermava `held`. Chi ha `plans.approve` scavalca come
  prima. L'analisi a mano di un server (senza progetto) a budget finito si
  ferma per TUTTI. `/work` dice `monthly_budget` solo a chi non lo scavalca.
  Nessuna migrazione, nessuna env. Ordine: **server**, poi **caddy** (il
  renderer che legge `blocked`). **Rollback**: sicuro; un server di prima torna
  ad accettare le richieste e a lasciare il fermo al worker.
  Due casi decisi apposta (46, sul prototipo): il «Procedi» di una proposta
  del pulse si rifiuta con `budget_exhausted` PRIMA di creare la task, quindi
  non fa niente e la card resta aperta; l'assegnazione a Claude riesce sempre,
  senza errori, il lavoro non parte (`claudeRun: "refused:budget_exhausted"`)
  e la task mostra il blocco in `/work.blocked`.
- **«Rimandi, lotto 4: lo stato della PR di setup del grafo»** *(24 nov
  2026)*: branch `feat/rimandi-server`. **Migrazione 0222**
  (`repo_graphs.setup_pr_state`, nullable, con CHECK). Il worker la scrive
  `open` quando apre la PR di setup; il webhook la porta a `merged`,
  `closed_unmerged` o di nuovo `open` se riaperta. `GET
  /api/repositories/:id/graph` la espone come `setupPrState`
  (`.default(null)`). Le PR aperte prima restano `null` («non si sa») finché
  non arriva un loro evento. Ordine: **server** prima (healthy e migrazione
  applicata: il worker nomina la colonna), poi **worker** e **caddy**.
  **Rollback**: sicuro scendere d'immagine (la colonna in più è ignorata);
  per togliere la colonna, prima server e worker vecchi, poi `ALTER TABLE
  repo_graphs DROP COLUMN setup_pr_state`.
- **«Rimandi, lotto 4, review: il budget finito scavalcato davvero»** *(24
  nov 2026)*: branch `feat/rimandi-server` (review del lotto 4, I-1).
  **Migrazione 0223** (`product_doc_jobs.budget_bypass`, boolean default
  false). Chi ha `plans.approve` nel progetto ora scavalca il budget finito
  anche su:
  - il «Riprova» dello Stato dell'istanza;
  - la task di riparazione di un rilascio;
  - la prima versione della doc, le bozze di schermata e «aggiorna da fonte».
  Per questi ultimi tre il lavoro porta lo scavalco: col budget finito il
  worker prende e fa girare SOLO quelli con `budget_bypass`. Per chi non lo
  scavalca il codice è ovunque 409 `budget_exhausted` (prima `monthly_budget`
  422 sul «Riprova» e `ai_blocked` 409 sulla doc di prodotto: il renderer
  accetta entrambi). Ordine: **server** prima (healthy e migrazione: il
  worker nomina la colonna), poi **worker**, poi **caddy**. **Rollback**:
  sicuro scendere d'immagine (la colonna in più è ignorata, e un server
  vecchio torna a fermare tutti); per togliere la colonna, prima server e
  worker vecchi, poi `ALTER TABLE product_doc_jobs DROP COLUMN budget_bypass`.
- **«Rimandi, lotto 5: l'ultima prova dei webhook in uscita»** *(24 nov
  2026)*: branch `feat/rimandi-server`. **Migrazione 0224**
  (`outgoing_webhooks.last_test_at` e `last_test_outcome`, nullable, con
  CHECK). `POST /api/settings/webhooks/:id/test` la scrive; cambiare URL o
  formato la toglie; la vista porta `lastTest` (`.default(null)`). Solo
  **server** (poi **caddy** per il renderer). **Rollback**: sicuro scendere
  d'immagine; per togliere le colonne, prima il server vecchio, poi
  `ALTER TABLE outgoing_webhooks DROP COLUMN last_test_at, DROP COLUMN last_test_outcome`.
- **«Rimandi, lotto 5: le ultime 4 dei segreti»** *(24 nov 2026)*: branch
  `feat/rimandi-server`. **Migrazione 0225** (`instance_settings.s3_secret_key_last4`,
  `git_accounts.token_last4`, `google_workspaces.client_secret_last4`, text
  nullable). Si scrivono quando il segreto si crea o si sostituisce; i segreti
  di prima restano senza («••••») finché non li si sostituisce: il server non
  decifra per ricavarle. Viste: `s3SecretKeyLast4`, `tokenLast4`,
  `clientSecretLast4` (`.default(null)`). Solo **server** (poi **caddy**).
  **Rollback**: sicuro; per togliere le colonne, prima il server vecchio, poi
  i tre `DROP COLUMN`.
- **«Rimandi, lotto 5: chi ha registrato e aggiornato un plugin»** *(24 nov
  2026)*: branch `feat/rimandi-server`. **Migrazione 0226**
  (`plugins.registered_by_user_id`, `updated_by_user_id`, FK su `users` con
  `ON DELETE SET NULL`). Le scrive il server (registrare scrive entrambe,
  cambiare il ref la seconda); il worker non le nomina. Vista:
  `registeredById`/`registeredByName`, `updatedById`/`updatedByName`
  (`.default(null)`, mascherati per chi non conosce la persona). Solo
  **server** (poi **caddy**). **Rollback**: sicuro; per togliere le colonne,
  prima il server vecchio, poi i due `DROP COLUMN`.
- **«Rimandi, lotto 5, review: il codice dell'ultima prova dei webhook»**
  *(24 nov 2026)*: branch `feat/rimandi-server` (review M-5). **Migrazione
  0227** (`outgoing_webhooks.last_test_status`, integer nullable; il CHECK di
  `last_test_outcome` accetta anche `destination_error`). `invalid_credentials`
  solo per 401/403, `destination_error` per ogni altro errore della
  destinazione; la prova si scrive solo se URL e formato sono ancora quelli
  provati. Solo **server**. **Rollback**: un server vecchio con righe
  `destination_error` le serializza fuori enum: prima di scendere,
  `UPDATE outgoing_webhooks SET last_test_outcome = 'invalid_credentials'
  WHERE last_test_outcome = 'destination_error'`; poi, se serve,
  `DROP COLUMN last_test_status` e il CHECK di prima.
- **«Lotto 6: l'interruttore degli allegati»** *(24 nov 2026)*: branch
  `feat/rimandi-server`. **Migrazione 0228** (`instance_settings.attachments_switch`,
  boolean NOT NULL **default true**: sulle istanze esistenti non cambia
  niente). `PUT /api/settings/instance/attachments { on }`
  (`settings.manage`, senza riconferma): accenderlo chiede l'archiviazione
  configurata (422 `not_set_up`). Spento, le scritture dello storage rifiutano
  (409 `attachments_off`) e la lettura resta; `attachmentsEnabled` e
  `GET /api/storage/uploads` lo dicono. Solo **server** (poi **caddy**).
  **Rollback**: sicuro; ⚠️ un server vecchio ignora l'interruttore, quindi
  con la colonna a `false` gli allegati tornano accesi. Per togliere la
  colonna: server vecchio, poi `DROP COLUMN attachments_switch`.
- **«Lotto 7: l'esito delle azioni della pagina»** *(24 nov 2026)*: branch
  `feat/rimandi-server`. **Migrazione 0229** (`claude_page_outcomes`, tabella
  nuova: chiave `(proposal_id, action_index)`, `ON DELETE CASCADE` sulla
  proposta; nessun dato esistente toccato). `POST
  /api/claude/proposals/:id/actions/:index/outcome { status }` (solo chi ha
  chiesto la proposta, mosse del prototipo per fn; 409 `invalid_move` col
  `current`, 422 `not_a_page_action`); la vista della proposta porta
  `pageOutcomes` (default `[]`). Solo **server** (poi **caddy** quando il
  renderer lo legge). **Rollback**: sicuro; un server vecchio non legge la
  tabella e le azioni tornano «non applicate» dalla storia. Per toglierla:
  server vecchio, poi `DROP TABLE claude_page_outcomes`.
- **«Lotto 8: la conservazione delle esecuzioni delle automazioni»** *(24 nov
  2026)*: branch `feat/rimandi-server`. **Migrazione 0230**
  (`automation_runs.details_pruned_at`, nullable). Il **worker** (ogni 10′,
  lotti da 200) COMPATTA le esecuzioni FINITE (`done`, `failed`,
  `cancelled`) da più di 90 giorni: cancella il loro registro
  (`automation_run_log`), gli effetti e gli input, svuota evento, variabili,
  cursore, attesa ed errore, e **sostituisce il titolo col nome
  dell'automazione** (decisione di 46: il titolo può contenere l'oggetto di
  un'email). La riga ridotta resta (numerazione, «ultima esecuzione»,
  origine di task e traguardi). Ordine: **server** (migrazione), poi
  **worker**. ⚠️ **Il primo giro toglie lo storico vecchio, ed è
  irreversibile**: prima del deploy, backup del DB e conta quante righe
  toccherà (in lotti da 200 ogni 10′, ~1.200 l'ora):
  `select count(*) from automation_runs where status in ('done','failed','cancelled') and ended_at < now() - interval '90 days';`
  e i passi del registro che se ne andranno:
  `select count(*) from automation_run_log l join automation_runs r on r.id = l.run_id where r.status in ('done','failed','cancelled') and r.ended_at < now() - interval '90 days';`
  Dopo: lo stesso conteggio con `and details_pruned_at is null` scende a 0.
  **Rollback**: un worker vecchio smette di compattare (ciò che è stato tolto
  non torna, se non dal backup); un server vecchio ignora la colonna e
  mostra le compattate come esecuzioni senza registro. Per togliere la
  colonna: worker e server vecchi, poi `DROP COLUMN details_pruned_at`.
- **«Lotto 8: rispondere da un alias di Gmail»** *(24 nov 2026)*: branch
  `feat/rimandi-server`. **Nessun cambio di scope**: `sendAs.list` e l'invio
  da un alias verificato bastano con `gmail.modify`; le caselle senza (in
  sola lettura) dicono `sendAsStatus: scope_missing` e si ricollegano col
  flusso di sempre, nessun riconsenso per le altre. **Migrazione 0231**
  (`google_accounts.send_as` jsonb default `[]`, `send_as_fetched_at`;
  `mail_drafts.from_address`). Ordine: **server** (migrazione), poi
  **worker** (rilegge gli alias al più una volta al giorno a ogni casella, e
  riverifica il «Da» all'invio), poi **caddy** quando il renderer lo usa.
  Finché la copia è `[]` (prima rilettura) ogni casella manda solo dal suo
  indirizzo, come prima. **Rollback**: sicuro; un server vecchio ignora
  `from_address` e una bozza con un alias torna a partire dalla casella (la
  bozza su Gmail ha già il From dell'alias finché non si risalva). Per
  togliere le colonne: server e worker vecchi, poi i tre `DROP COLUMN`.
- **«Lotto 8: più contesti per conversazione con Claude»** *(24 nov 2026)*:
  branch `feat/rimandi-server`. **Migrazione 0232**
  (`claude_conversations.context_refs` jsonb default `[]`, riempita da
  `context_ref` per le conversazioni che ne hanno uno;
  `agent_session_inputs.contexts`, nullable). Ordine: **server**
  (migrazione), poi **worker** (il prompt con tutti i contesti), poi
  **caddy**. **Rollback**: sicuro; il server tiene `context_ref` uguale
  all'ultimo del gruppo, quindi un server vecchio legge il primario come
  prima e ignora il resto. Per togliere le colonne: server e worker
  vecchi, poi i due `DROP COLUMN`. ⚠️ *Revisione 8–9, M-5*: un server
  vecchio scrive solo `context_ref`; tornati al nuovo, se `context_ref` non
  coincide con l'ultimo del gruppo, la lettura lo ACCODA come primario
  (`conversationContextGroup`), quindi il chip scelto durante il rollback
  non si perde.
- **«Lotto 9: le citazioni dei messaggi di Claude»** *(24 nov 2026)*: branch
  `feat/rimandi-server`. **Migrazione 0233** (`claude_turn_citations`,
  tabella nuova, cascata sulla sessione). Solo **server** (l'hook delle
  letture del token del turno, gli eventi, `POST
  /api/claude/citations/resolve`), poi **caddy** quando il renderer lo usa.
  Le conversazioni di prima non hanno citazioni registrate: i loro turni
  portano solo i codici della prosa. **Rollback**: sicuro; un server vecchio
  non legge la tabella e i `turn_end` tornano senza `citations`. Per
  toglierla: server vecchio, poi `DROP TABLE claude_turn_citations`.
- **«Lotto 9: le proposte del calendario condivise fra gli invitati»** *(24
  nov 2026)*: branch `feat/rimandi-server`. **Migrazione 0234**
  (`calendar_proposals`, unique `(ical_uid, project_id)`;
  `calendar_proposal_recipients`; `calendar_events.calendar_proposal_id`,
  nullable). Un appuntamento SINGOLO diventa UNA proposta per appuntamento e
  progetto, con una card per invitato membro esplicito che non ha rifiutato
  (audience `event_invitees`, `docs/invariants/mail-calendar.md`); le serie
  restano per casella. Ordine: **server** (migrazione, healthy), poi
  **worker** (la pubblicazione condivisa, i rifiuti, la potatura), poi
  **caddy** quando il renderer legge `sharedWith` del calendario. Nessun
  `notification_kind` né valore di enum nuovo: le card sono `google.proposal`
  con `mailbox_owner`, `event_invitees` è un testo con CHECK sulla tabella
  nuova. Le proposte pubblicate per casella prima del rilascio restano com'erano.
  **Rollback del server**: sicuro, nessun 500 (stesso kind, stessa
  audience); un server vecchio non vede le condivise in `/proposals` e una
  card condivisa risponde `proposal_stale` (non si decide). Scende INSIEME al
  worker. ⚠️ **Rollback del worker: NON pulito senza un passo prima.** Un
  worker vecchio non conosce `calendar_proposal_id` e ripubblicherebbe PER
  CASELLA ogni evento singolo già condiviso e ancora aperto (una seconda
  card, a ogni proprietario). Prima di scendere, a worker fermo:
  `update calendar_events set outcome = '{"type":"baseline"}'::jsonb where calendar_proposal_id is not null and outcome is null and proposal_notification_id is null;`
  e, se le card condivise aperte non devono restare: chiudere le
  `calendar_proposals` `proposed` e le loro card. Per togliere lo schema:
  server e worker vecchi, poi `ALTER TABLE calendar_events DROP COLUMN
  calendar_proposal_id`, `DROP TABLE calendar_proposal_recipients`, `DROP
  TABLE calendar_proposals`.
- **«Lotto 9: il progetto di un appuntamento con più candidati e la «Quale
  progetto?» del calendario»** *(24 nov 2026, lotto 9, voce 2 (a))*: branch
  `feat/rimandi-server`. **Migrazione 0235** (`agent_run_phase` +
  `calendar_classify`, statement a sé e mai usato nel batch;
  `calendar_events.project_guess` jsonb nullable e `project_guess_attempts`
  smallint default 0; `calendar_proposals.project_id` DROP NOT NULL,
  `candidate_project_ids uuid[]`, CHECK `calendar_proposals_choose_chk`
  `(project_id is null) = (candidate_project_ids is not null)`, indice unico
  parziale `calendar_proposals_ical_uid_choose_unique` su `ical_uid` dove
  `project_id is null`). Col flag `MAIL_CLASSIFY_V2` un evento SINGOLO con più
  progetti candidati: il modello ne sceglie uno (operazione `mail_classify`,
  phase `calendar_classify`, fuori dal tetto giornaliero della posta, una
  volta per evento), sotto la soglia UNA «Quale progetto?» condivisa
  (`docs/invariants/mail-calendar.md`). Nessuna env nuova (il tetto per giro
  è `GMAIL_MAX_PER_TICK`, il modello quello di `mail_classify`/`GMAIL_MODEL`);
  nessun `notification_kind` nuovo (le card sono `google.proposal`).
  **Ordine**: **server** (migrazione applicata, healthy), poi **worker** (la
  scelta, la pubblicazione della domanda), poi **caddy** (nessun cambio del
  renderer necessario: la «Quale progetto?» del calendario ha la stessa forma
  di quella della posta, `projectId` sempre valorizzato nella vista).
  **Rollback del worker**: sicuro. Un worker vecchio non sceglie e non
  pubblica domande; le righe con `project_guess` e progetto scelto le
  pubblica come una proposta di progetto qualsiasi, quelle senza progetto le
  ignora. ⚠️ **Rollback del server: NON pulito se esiste una «Quale
  progetto?» del calendario** (una riga `calendar_proposals` con
  `project_id` nullo). Un server vecchio la legge come una proposta con
  `project_id` nullo: per un destinatario che è full admin costruisce una
  vista con `projectId: null`, che lo schema di risposta rifiuta, e
  `GET /api/me/mail/proposals` gli risponde **500**; e la card in inbox
  passerebbe dall'esecutore di prima, che su un `choose_project` del
  calendario fallisce e chiude la domanda `failed` per tutti. Prima di
  scendere, a worker fermo (o già sceso):
  `update notifications set status = 'handled', handled_at = now() where status = 'open' and id in (select r.notification_id from calendar_proposal_recipients r join calendar_proposals p on p.id = r.proposal_id where p.project_id is null);`
  poi `delete from calendar_proposals where project_id is null;` (i
  destinatari se ne vanno in cascata, le copie si slegano da sole). Se poi si
  torna avanti, quelle domande rinascono al primo giro (le copie hanno ancora
  `project_guess` senza progetto): per non riproporle,
  `update calendar_events set outcome = '{"type":"baseline"}'::jsonb where project_guess is not null and project_guess ->> 'projectId' is null and outcome is null;`.
  Il caddy scende insieme al server. Per togliere lo schema (server e worker
  vecchi, dopo i passi sopra): `DROP INDEX calendar_proposals_ical_uid_choose_unique`,
  `ALTER TABLE calendar_proposals DROP CONSTRAINT calendar_proposals_choose_chk, DROP COLUMN candidate_project_ids, ALTER COLUMN project_id SET NOT NULL`,
  `ALTER TABLE calendar_events DROP COLUMN project_guess, DROP COLUMN project_guess_attempts`;
  il valore `calendar_classify` dell'enum non si toglie (Postgres non lo
  permette senza ricreare il tipo) ed è innocuo.
- **«Lotto 10: la cassaforte dal desktop, il sigillo del Mac»** *(24 nov
  2026, lotto 10, voce 2; design `docs/plans/2026-11-24-cassaforte-desktop-design.md`)*:
  branch `feat/rimandi-server`. **Migrazione 0236** (tabelle
  `vault_device_pairings` — l'associazione chiesta dal PAT desktop, solo
  l'hash dello state, 10 minuti, uso singolo — e `vault_device_seals` — la
  busta opaca, un vivo per PAT, `revoked_at` + `revoked_reason`;
  `credential_access_log.via` text default `'browser'` NOT NULL con CHECK e
  `device_seal_id` nullable; `vault_recovery_challenges.session_id` DROP NOT
  NULL, `pat_id` nullable, CHECK `vault_recovery_challenges_holder_chk`).
  Rotte nuove sotto `/api/vault` (`device-pairings`, `device-pairings/lookup`,
  `device-seals`, `device-seals/mine`, `device-seals/:id`,
  `users/:userId/device-seals[/:id]`), tipi del registro di sicurezza
  `vault_device_sealed`/`vault_device_seal_revoked` e soggetti d'avviso
  omonimi (nessun `notification_kind` nuovo: sono `security.alert`). **Env
  nuova `VAULT_DESKTOP`** (server, SPENTA di default; decisione di 46 del 25
  nov 2026): spenta, l'associazione di un Mac e le rotte aperte al Mac
  rispondono 404 `vault_desktop_disabled` come se non ci fossero, quelle del browser restano. **Si
  accende (`VAULT_DESKTOP=true` in `/opt/stubwise/.env`, poi `docker compose
  up -d server`) SOLO quando l'app desktop distribuita è il build FIRMATO**,
  con la chiave del Mac nel Secure Enclave; spegnerla è il rollback della
  funzione senza scendere d'immagine. **Ordine**: **server** (migrazione applicata, healthy), poi
  **caddy** (la pagina `vault-pair` e l'elenco dei Mac), poi l'app desktop
  (`package:mac`). Il worker non c'entra (non nomina queste tabelle).
  ⚠️ **Rollback del server: NON pulito se un Mac è stato associato o
  tolto** (corretto il 25 nov 2026: era scritto «sicuro»). Le tabelle nuove,
  le sfide (`session_id` sempre scritto dal vecchio) e il registro degli
  accessi (colonne esplicite) non danno problemi; ma il registro di
  sicurezza sì: un server vecchio non conosce `vault_device_sealed` né
  `vault_device_seal_revoked`, e la lista del registro (Impostazioni →
  Sicurezza e la scheda dell'utente) risponde **500** appena ne trova una
  riga, come per `reauth_desktop` (0132). Prima di scendere col server:
  `delete from security_events where kind in ('vault_device_sealed', 'vault_device_seal_revoked');`.
  Le card `security.alert` con quei soggetti non rompono nulla: un soggetto
  ignoto degrada al `kind` nel recinto di chi rende la card. Un Mac
  associato smette di aprire la cassaforte (le rotte non ci sono più) finché
  il server non risale. Il caddy scende insieme al
  server. Per togliere lo schema (server vecchio): `ALTER TABLE
  vault_recovery_challenges DROP CONSTRAINT vault_recovery_challenges_holder_chk, DROP COLUMN pat_id`,
  poi `delete from vault_recovery_challenges where session_id is null;` e
  `ALTER TABLE vault_recovery_challenges ALTER COLUMN session_id SET NOT NULL`;
  `ALTER TABLE credential_access_log DROP CONSTRAINT credential_access_log_via_chk, DROP COLUMN device_seal_id, DROP COLUMN via`;
  `DROP TABLE vault_device_seals`, `DROP TABLE vault_device_pairings`.
- **«Rimandi dell'integrazione (lotti 1–10)»** *(25 nov 2026)*: la voce
  OMBRELLO del ramo `feat/integrazione-rimandi` (server `feat/rimandi-server`,
  renderer `feat/rimandi-renderer`). Non sostituisce le voci di lotto: dice in
  che ORDINE leggerle e cosa fare prima, durante e dopo. Ogni dettaglio
  (schema, rollback completo) sta nella voce richiamata per titolo.

  **Le migrazioni, in ordine (0219–0236)** — girano in UN batch, in una sola
  transazione, al primo avvio del server nuovo (la 0235 aggiunge un valore
  d'enum in uno statement a sé e il batch non lo usa):
  | Migrazione | Voce | Rollback |
  |---|---|---|
  | 0219 `release_ci_runs.run_group` | «Rimandi: una run rilanciata sostituisce solo quella del suo workflow» | sicuro |
  | 0220 `pr_corrections.outcome` (+ backfill) | «Rimandi, lotto 4: la correzione scartata» | sicuro (le scartate tornano `stopped`) |
  | 0221 `oauth_states.client`, `return_state` | «Rimandi, lotto 4: il ritorno OAuth della casella all'app» | sicuro |
  | 0222 `repo_graphs.setup_pr_state` | «Rimandi, lotto 4: lo stato della PR di setup del grafo» | sicuro |
  | 0223 `product_doc_jobs.budget_bypass` | «Rimandi, lotto 4, review: il budget finito scavalcato davvero» | sicuro |
  | 0224 `outgoing_webhooks.last_test_*` | «Rimandi, lotto 5: l'ultima prova dei webhook in uscita» | sicuro |
  | 0225 le ultime 4 dei segreti | «Rimandi, lotto 5: le ultime 4 dei segreti» | sicuro |
  | 0226 `plugins.registered_by/updated_by` | «Rimandi, lotto 5: chi ha registrato e aggiornato un plugin» | sicuro |
  | 0227 `outgoing_webhooks.last_test_status` | «Rimandi, lotto 5, review: il codice dell'ultima prova dei webhook» | ⚠️ SQL prima (sotto) |
  | 0228 `instance_settings.attachments_switch` | «Lotto 6: l'interruttore degli allegati» | ⚠️ l'interruttore spento si riaccende |
  | 0229 `claude_page_outcomes` | «Lotto 7: l'esito delle azioni della pagina» | sicuro |
  | 0230 `automation_runs.details_pruned_at` | «Lotto 8: la conservazione delle esecuzioni delle automazioni» | ⚠️ irreversibile ciò che è compattato |
  | 0231 `google_accounts.send_as`, `mail_drafts.from_address` | «Lotto 8: rispondere da un alias di Gmail» | sicuro |
  | 0232 `claude_conversations.context_refs`, `agent_session_inputs.contexts` | «Lotto 8: più contesti per conversazione con Claude» | sicuro |
  | 0233 `claude_turn_citations` | «Lotto 9: le citazioni dei messaggi di Claude» | sicuro |
  | 0234 `calendar_proposals`, `calendar_proposal_recipients` | «Lotto 9: le proposte del calendario condivise fra gli invitati» | ⚠️ worker: SQL prima (sotto) |
  | 0235 «Quale progetto?» del calendario | «Lotto 9: il progetto di un appuntamento con più candidati e la «Quale progetto?» del calendario» | ⚠️ server: SQL prima (sotto) |
  | 0236 sigillo del Mac | «Lotto 10: la cassaforte dal desktop, il sigillo del Mac» | ⚠️ server: SQL prima (sotto) |
  Le voci SENZA migrazione dello stesso ramo, da leggere comunque: «Rimandi:
  il modulo Docs spento chiude le rotte», «Rimandi: gli oggetti degli
  allegati di una bozza che se ne va», «Rimandi, lotto 4: la card di chi
  decide una proposta passata», «Rimandi, lotto 4: il budget mensile finito
  ferma gli avvii a mano» (un **cambio di comportamento**: a budget finito
  chi non ha `plans.approve` riceve subito 409 `budget_exhausted`).

  **Env nuove: UNA, `VAULT_DESKTOP`** (server, nel compose e in
  `.env.example`; SPENTA di default: la si lascia spenta al deploy, sotto).
  Nessun'altra (il flag `MAIL_CLASSIFY_V2` e `GMAIL_MAX_PER_TICK`, che la
  0235 usa, c'erano già). Nessun `notification_kind` nuovo. Nessuno scope nuovo dei token
  (gli alias di Gmail bastano con `gmail.modify`).

  **PRIMA del deploy** (sul DB di produzione):
  1. **Backup del DB** — obbligatorio: la compattazione delle esecuzioni
     (0230) è irreversibile.
  2. **Il modulo Docs spento** (voce «il modulo Docs spento chiude le
     rotte»): la query dei progetti senza `docs` con dati dei Docs o del
     Product; se torna righe, accendere il modulo o avvisare il maintainer.
  3. **La prima compattazione** (voce di 0230): contare le esecuzioni finite
     da più di 90 giorni e i loro passi di registro (le due `select
     count(*)` della voce): è quanto il primo giro toglierà, ~1.200 righe
     l'ora.
  4. **I webhook**: nessun resync né scope nuovo. I webhook in uscita
     partono senza «ultima prova» (`lastTest` nullo, 0224/0227) finché
     qualcuno non li prova; la card «proposta passata» (lotto 4) cambia solo
     le card nuove.
  5. **Worker a riposo**: nessuna generazione Docs viva
     (`select id from doc_generations where status in ('running','paused');`
     vuota) e nessun elemento del giro notturno reclamato («Giro notturno»):
     il worker si riavvia.

  **ORDINE dei servizi**:
  1. **server** (le 18 migrazioni; aspettare healthy e la 0236 applicata:
     worker e renderer nominano colonne nuove);
  2. **worker** (compattazione, alias, contesti, calendario condiviso e
     «Quale progetto?», bozze e storage);
  3. **caddy** (web, `/guide`, il renderer in `/app`, la pagina
     `vault-pair` e la pagina `desktop-google`);
  4. l'**app desktop**: SOLO il build firmato (sotto).
  Il `push-relay` e `graphify` non cambiano.

  **DOPO il deploy**:
  - le migrazioni ci sono tutte: `select max(created_at) from
    drizzle.__drizzle_migrations;` = `1804809600000` (il `when` della 0236);
  - la compattazione avanza: il conteggio della voce 0230 con `and
    details_pruned_at is null` scende a 0 (ore, non minuti);
  - gli alias di Gmail compaiono entro un giorno per casella (la prima
    rilettura); fino ad allora si manda dall'indirizzo della casella;
  - il calendario condiviso vale per gli appuntamenti pubblicati da ora: le
    proposte per casella di prima restano com'erano;
  - il **plugin MCP**: il changeset del ramo (`.changeset/`) esce al merge su
    `main` con la CI verde; dopo Release, `npm view @stubwise/mcp version`
    deve dire la versione nuova.

  **Le discese NON sicure, con il loro SQL** (il resto scende pulito, e il
  caddy scende SEMPRE insieme al server):
  - **0227, il server**: `UPDATE outgoing_webhooks SET last_test_outcome = 'invalid_credentials' WHERE last_test_outcome = 'destination_error';`
  - **0228, il server**: un server vecchio ignora l'interruttore, quindi con
    `attachments_switch = false` gli allegati tornano ACCESI. Se devono
    restare spenti, spegnerli dall'archiviazione (togliere la configurazione
    S3) prima di scendere.
  - **0230, il worker**: ciò che è già compattato non torna se non dal
    backup; un worker vecchio smette solo di compattare.
  - **0234, il worker** (calendario condiviso), a worker fermo:
    `update calendar_events set outcome = '{"type":"baseline"}'::jsonb where calendar_proposal_id is not null and outcome is null and proposal_notification_id is null;`
  - **0235, il server** («Quale progetto?» senza progetto), a worker fermo:
    `update notifications set status = 'handled', handled_at = now() where status = 'open' and id in (select r.notification_id from calendar_proposal_recipients r join calendar_proposals p on p.id = r.proposal_id where p.project_id is null);`
    poi `delete from calendar_proposals where project_id is null;` (e, per
    tornare avanti senza riproporle, l'`update` di `calendar_events` della
    voce).
  - **0236, il server** (il registro di sicurezza):
    `delete from security_events where kind in ('vault_device_sealed', 'vault_device_seal_revoked');`
  - Le card aperte di «proposta passata» (lotto 4) restano decidibili dalla
    Posta; la query per contarle è nella voce.
  Se scendono tutti e due, l'ordine è: worker (coi suoi passi), poi server
  e caddy insieme (coi loro passi).

  **La cassaforte dal desktop: cosa serve per accenderla**
  (`docs/plans/2026-11-24-cassaforte-desktop-design.md`):
  - **L'app FIRMATA** (Developer ID e i suoi entitlement): la chiave del Mac
    sta nel Secure Enclave via l'helper Swift (review I1), e senza la firma
    il Touch ID si aggira (un programma dello stesso utente legge la chiave
    da `safeStorage`). Il build non firmato di oggi (`package:mac`, dmg
    locale) NON va distribuito con la cassaforte accesa.
  - **Il Team ID al build dell'app**: `STUBWISE_TEAM_ID` nell'ambiente di
    `package:mac` (94). Dà l'access group del Keychain di data protection
    dove sta la chiave del Mac (`<TeamID>.<bundle id>`, review I1): senza,
    il pacchetto firmato non ha il gruppo giusto. È una variabile del BUILD
    del Mac, non del server né del compose.
  - **Accenderla solo col build firmato: l'interruttore `VAULT_DESKTOP`**
    (decisione di 46, 25 nov 2026, difesa in profondità). Al deploy resta
    SPENTO (default): l'associazione e le rotte aperte al Mac rispondono
    404, le rotte del browser restano. Si accende con `VAULT_DESKTOP=true`
    in `/opt/stubwise/.env` e `docker compose up -d server` SOLO quando
    l'app distribuita è il build firmato; spegnerlo è il rollback della
    funzione (i sigilli restano in DB, i Mac non li usano finché non si
    riaccende). Anche acceso, un'associazione chiede la riconferma del
    desktop e la passkey nel browser (review I2): un PAT da solo non basta.
  - Il resto è nella voce di 0236: ordine server → caddy → app.

- **«L'utilizzo degli account dal rate_limit_event» (19 nov 2026)**: design
  `docs/plans/2026-11-19-utilizzo-account-da-rate-limit-event-design.md`.
  **Perché**: dal 30 ott 2026 gli account Ultra non hanno più il limite di 5
  ore, il pannello `/usage` non mostra più «Current session» e il lettore a
  PTY (parser a regex) falliva sempre; ogni giro passava al fallback Haiku
  sulla chiave API (864 chiamate al giorno, ~$12/giorno, operazione
  `usage_probe`) senza estrarre nulla. Il pannello d'uso era fermo, la soglia
  settimanale dei lavori di sfondo non scattava e lo sblocco anticipato di un
  account «al limite» nemmeno. Ora lo snapshot nasce dal `rate_limit_event`
  che il CLI emette a ogni run (`source = 'deterministic'`, `parse_ok = true`,
  `raw_text = null`, `resetsLabel` null) e una sonda minima (Haiku, 1 turno,
  `usage_probe`, solo su account in abbonamento) copre gli account fermi o al
  limite.
  **Da questo branch (`fix/usage-da-rate-limit-event`, base = produzione
  `d3e94841`), NON da `main`** (642 commit avanti col lavoro di altre
  sessioni); come portare il checkout di `/opt/stubwise` sul branch e poi
  riportarlo su `main` lo decide il maintainer al momento del deploy; il merge
  in `main` segue con una PR.
  **Cosa ribuildare**: **`worker`** (obbligatorio); `server` facoltativo (solo
  docblock); **niente `caddy`**: i testi web e docs toccati (`diagnoseHint`
  in `en.json`/`it.json`, la pagina `claude-setup`) arrivano in produzione
  solo col prossimo build di caddy, senza fretta. Nessuna migrazione, nessun
  valore nuovo di enum. Env nuova: `USAGE_PROBE_IDLE_MINUTES` (intero ≥ 1,
  default **30**: ogni quanto sondare un account che non ha fatto run; non
  serve impostarla); `USAGE_POLL_MINUTES` resta (default 5, 0 = spento).
  **Prima del deploy rilancia gli scenari golden** (a mano, col CLI
  pinnato): si è toccato `streaming-cli.ts`. `plan-only` ora fallisce se il
  run non produce nessun `rate_limit_event` (il riepilogo stampa «rate_limit_event:
  N» per scenario): un CLI che cambia l'evento salta fuori lì.
  **Worker**: senza generazioni Docs vive né giro notturno in corso. Controlli
  d'inattività, tutti a 0 / vuoti, in più campioni a distanza di qualche
  minuto: `select id from doc_generations where status in
  ('running','paused');` vuoto; job e job di backlog fermi; `select count(*)
  from agent_sessions where cardinality(live_segment_ids) > 0 and
  heartbeat_at > now() - interval '90 seconds';` = 0; `select count(*) from
  activity_reports where status = 'running';` = 0; `select count(*) from
  nightly_items where status = 'pending' and claimed_at > now() - interval
  '60 minutes';` = 0. Poi `docker compose up -d --build worker`.
  **Verifica dopo il deploy** (entro ~35′, una riga per account in
  abbonamento): `select p.label, s.captured_at, s.weekly_remaining from
  ai_usage_snapshots s join ai_providers p on p.id = s.provider_id where
  s.captured_at > now() - interval '35 minutes' and s.parse_ok;` — e **nessuna
  riga `agent_runs` nuova con operazione `usage_probe` e provider
  `api_key`** (la sonda non deve più toccare la chiave API).
  **Nota sull'overage**: un account con l'overage abilitato (Account Leo) che
  non è marcato «al limite» ma sta al 100% continua a essere sondato ogni 30′
  (costa poco, ma potrebbe essere a pagamento): se dà fastidio si alza
  `USAGE_PROBE_IDLE_MINUTES`, **ma non oltre 45 − `USAGE_POLL_MINUTES`**
  (40′ coi default). Oltre, fra una sonda e l'altra lo snapshot supera i 45′
  (`MAX_SNAPSHOT_AGE_MS`) e diventa stantio, e uno snapshot stantio AMMETTE
  l'account ai lavori di sfondo (`select.ts`) anche se è al 100%: si
  spenderebbe overage proprio con la manopola pensata per risparmiarlo. Il
  worker lo segnala con un warning all'avvio.
  **Rollback**: ricostruire il worker dall'immagine vecchia: torna il lettore
  PTY (rotto) e, peggio, il fallback Haiku sulla chiave API (~$12 al giorno):
  NON è innocuo come prima, quindi un rollback va tenuto breve. Gli snapshot scritti nel frattempo sono
  righe valide nel formato di sempre: niente da ripulire, nessuna migrazione
  da invertire.
- **«Rilascio dell'integrazione: aree 2–11 e rimandi (lotti 1–10)»** *(26 nov
  2026)*: la voce CONSOLIDATA per portare in produzione, in un colpo solo,
  il ramo `feat/integrazione-rimandi` (aree 2–11 dell'integrazione e rimandi,
  lotti 1–10). Non sostituisce le voci di fetta e di lotto: dice cosa fare e
  in che ordine, e per ogni passo nomina fra parentesi la voce da cui viene,
  dove sta il dettaglio. Comprende le voci-ombrello «Integrazione area 10:
  l'area intera», «Integrazione area 11: l'area intera» e «Rimandi
  dell'integrazione (lotti 1–10)». I passi senza una voce sono segnati
  *(nessuna voce)*.

  **Punto di partenza.** In produzione gira `8feede7a1`, il branch della PR
  #124 («L'utilizzo degli account dal rate_limit_event»): niente aree 2–11,
  niente `/app`, migrazioni fino alla **0106**. Il ramo contiene `origin/main`,
  PR #124 compresa: il rilascio non tocca l'utilizzo degli account dal
  `rate_limit_event`, che resta com'è in produzione.

  **Le migrazioni: dalla 0107 alla 0236** (128 file; la 0157 e la 0171 non
  esistono, rinumerate prima del rilascio in 0161 e 0172). Girano TUTTE in UN
  batch, in una sola transazione, al primo avvio del server nuovo. Gli `ADD
  VALUE` d'enum stanno ognuno in uno statement a sé e il batch non li usa
  (0110, 0115, 0136, 0138, 0152, 0169, 0170, 0174, 0175, 0177, 0179, 0181,
  0182, 0200, 0203, 0235). Il `when` della 0236 è `1804809600000`.
  - Per area: 0107–0122 (area 2), 0123–0134 (area 3 e chat con Claude),
    0135–0141 (area 4), 0142–0148 (area 5), 0149–0168 (area 6), 0169–0174
    (area 7), 0175–0184 (area 8), 0185–0196 (area 9), 0197–0201 (area 10),
    0202–0218 (area 11), 0219–0236 (rimandi).
  - ⚠️ **Migrazioni che rendono NON sicura una discesa d'immagine**, con la
    voce che dice cosa ripulire (l'elenco operativo per la discesa verso
    `8feede7a1` sta più sotto, in «Rollback»):
    - **0110, 0115, 0136, 0138, 0169, 0175, 0177, 0179, 0181, 0200, 0203**:
      `notification_kind` nuovi, 500 su `/api/inbox` finché ne esistono righe
      («Integrazione area 2, fetta 1», «fetta 2», «area 4, fetta 1», «fetta
      2», «area 7, fetta 1», «area 8, fetta 1», «fetta 2», «fetta 3», «fetta
      4b», «area 10, F5», «area 11, F2»);
    - **0115**: `ticket_event_kind` nuovi, 500 sull'attività del ticket nel
      web vecchio («area 2, fetta 2»);
    - **0112**: i PAT `desktop` («area 2, fetta 1»);
    - **0114, 0133, 0135, 0143, 0169, 0174, 0179, 0180**: permessi nuovi nei
      preset, che un server vecchio rifiuta salvando un ruolo, e
      `monitor.view` tolto al preset `User` («area 2, fetta 2», «Chat con
      Claude, fetta 5», «area 4, fetta 1», «area 5, fetta 2», «area 7, fetta
      1», «fetta 4», «area 8, fetta 3», «fetta 4a»);
    - **0125**: l'utente di sistema Claude («Claude assegnabile»);
    - **0126, 0140**: le sessioni `free` e `chat_mention`, che un server
      vecchio renderebbe VISIBILI («Chat con Claude, fette 1 e 2», «area 4,
      fetta 3»);
    - **0130**: l'eliminazione vera delle task, irreversibile senza backup
      («Elimina task»);
    - **0131, 0198, 0199, 0201**: tipi d'evento delle sessioni, 500 sulla
      pagina degli eventi («Chat con Claude, fetta 3», «area 10, F2», «F3»,
      «F7»);
    - **0132, 0185, 0236**: tipi nuovi del registro di sicurezza, 500 sulla
      pagina di chi ha quelle righe («Riconferma dal desktop», «area 9, F1»,
      «Lotto 10: la cassaforte dal desktop»);
    - **0141, 0169, 0210**: TRIGGER che continuano a scrivere sotto un codice
      vecchio («area 4, fetta 4», «area 7, fetta 1», «area 11, F5»);
    - **0142**: le citazioni delle note di rilascio tolte dal backfill, che
      non tornano («area 5, fetta 1»);
    - **0152, 0169, 0182**: `ticket_source` nuovi (`email`, `automation`,
      `server`) («area 6, fetta 2», «area 7, fetta 1», «area 8, fetta 4b»);
    - **0161, 0165**: il worker vecchio proporrebbe le occorrenze personali e
      classificherebbe le email di Gemini («area 6, fetta 3b», «fetta 5a»);
    - **0167**: i riferimenti Google del Drive, con `storage_key` nulla
      («area 6, fetta 5b»);
    - **0175**: le PR dei colleghi collegate dal sistema, lette come adottate
      («area 8, fetta 1»);
    - **0185**: i disattivati rientrano con la password, i permessi personali
      si perdono («area 9, F1»);
    - **0188**: i webhook multipli e le consegne con `webhook_id` («area 9,
      F3»);
    - **0193**: un repository staccato manda in 500 `GET /api/repositories`
      («area 9, F6»);
    - **0196**: i permessi dai reparti si perdono («area 9, F8»);
    - **0228**: con l'interruttore spento gli allegati si riaccendono («Lotto
      6»);
    - **0230**: la compattazione è irreversibile («Lotto 8: la conservazione
      delle esecuzioni»);
    - **0234, 0235**: le proposte del calendario condivise e la «Quale
      progetto?» senza progetto (le due voci del calendario del «Lotto 9»).
    Molte discese «NON sicure» dei lotti (0227, i passi della 0234) valgono
    per una discesa intermedia, non verso `8feede7a1`, che quelle funzioni
    non le ha.

  **Env nuove o cambiate, contate dalla produzione** (tutte nel compose,
  nessuna obbligatoria: con tutte assenti il rilascio parte e valgono i
  default):
  - **server**:
    - `VAULT_DESKTOP` (default `false`): spenta, l'associazione di un Mac e
      le rotte aperte al Mac rispondono 404 `vault_desktop_disabled`, quelle
      del browser restano. **In questo rilascio RESTA SPENTA** («Lotto 10: la
      cassaforte dal desktop», «Rimandi dell'integrazione»);
    - `MAIL_CLASSIFY_V2` (default `false`, la stessa del worker): spenta,
      l'ammissione e le regole della posta di sempre. Resta spenta («area 6,
      fetta 2»);
    - `PRODUCT_EMBED_POLL_SECONDS` (default 30, almeno 5; sostituzione con
      `-`: la stringa VUOTA spegne il poller, e la ricerca della doc di
      prodotto resta per testo) («area 11, F3»);
    - `SMTP_URL` e `MAIL_FROM` (facoltative, vuote di default): senza, il
      cambio dell'email di login dalle Preferenze dice «non disponibile» e
      resta quello fatto da un admin («area 9, F1»);
    - `AUTOMATION_WEBHOOK_MAX_PER_MINUTE` (default 600) e
      `AUTOMATION_WEBHOOK_MAX_PER_DAY` (default 50 000): il tetto d'istanza
      del webhook in arrivo, che nessuna scelta per automazione supera
      («area 7, fetta 4»).
  - **worker**:
    - `CHAT_SERVER_URL` (default `http://server:${PORT}`), `CHAT_MAX_CONCURRENT`
      (2), `CHAT_TURN_TIMEOUT_MS` (300000, anche la vita del token del turno),
      `CHAT_MAX_TURNS` (15). Con l'URL sbagliato il ponte dei tool non parte:
      la chat resta muta e i messaggi restano in coda («Chat con Claude,
      fette 1 e 2»);
    - `MAIL_CLASSIFY_V2` (default `false`): vedi sopra («area 6, fetta 2»);
    - `DRIVE_CONTENT_POLL_SECONDS` (default 10, 0 = spento: niente contenuto
      dei file né sincronizzazione delle cartelle Google) («area 5, fetta 3»,
      «area 6, fetta 5b»);
    - `AUTOMATIONS_POLL_SECONDS` (default 5, 0 = spento: gli eventi restano in
      coda e le esecuzioni ferme, nessuna perdita) («area 7, fetta 1»);
    - `RELEASE_POLL_SECONDS` (default 60, 0 = spento: i rilasci nascono dal
      merge, ma senza run di CI) («area 8, fetta 1»).
  - **worker, immagine**: `ARG CLAUDE_CODE_VERSION` da 2.1.287 a **2.1.322**,
    che si rilascia solo insieme alla correzione dei tool nativi (`--tools`)
    («CLI claude 2.1.322»); `ARG` nuovi per poppler, tesseract (ita+eng) e
    libheif, +108,8 MB d'immagine («area 5, fetta 3»).
  - **caddy**: nessuna env. `Dockerfile.caddy` costruisce anche il renderer
    in `/srv/app` (con `ELECTRON_SKIP_BINARY_DOWNLOAD=1` dentro l'immagine) e
    ci lancia `check-no-seed`; il Caddyfile serve `/app` (308 su `/app/`)
    prima del fallback della SPA («area 2, fetta 1»).

  **PRIMA del deploy, in quest'ordine**:
  1. **La prova del `rate_limit_event` sul CLI 2.1.322**, chiesta dal
     maintainer: i golden della PR #124 erano passati col 2.1.287, e ora il
     worker ha il 2.1.322. Il golden `plan-only` fallisce se il run non
     produce nessun `rate_limit_event` (il riepilogo stampa «rate_limit_event:
     N»). Esito: **PASSATO** il 26 nov 2026 (CLI 2.1.322, runner in
     streaming, sonnet, `stubwise-base` + superpowers allo sha di produzione
     `b9e16498`, sorgenti `2e54ad6f8`): exit 0, `rate_limit_event: 1`, tutti i
     controlli del contratto verdi («L'utilizzo degli account dal
     rate_limit_event», «CLI claude 2.1.322»).
  2. **Golden col CLI 2.1.322**: per questo rilascio il maintainer ha
     chiesto la prova del punto 1 (decisione del 26 nov 2026). Degli
     scenari che le voci chiedono, elencati qui sotto, la maggior parte ha
     l'esito sul 2.1.322 scritto nella voce della fetta. ⚠️ Quattro gruppi
     invece le voci li dicono «da lanciare al rilascio» senza riportarne un
     esito: `chat-automation-read`, `chat-mail-hostile`, i `product-doc-*`
     (email, vague, contradicts, hostile) e `product-doc-first-version` con i
     quattro della chat sulla doc. Se lanciarli prima del deploy lo decide il
     maintainer.
     Elenco:
     plan-only, execute, correction, stop-pause, ask-user e no-ask (5
     volte), intervene, intervene-plan, refine, refine-read, cancel (3),
     refine-read-bash, `golden:nightly`, i `chat-*`, `chat-mention-*`,
     `chat-drive-*`, i `chat-*-read`/`-hostile` dell'area 10, i
     `product-doc-*` e i `chat-product-*` («CLI claude 2.1.322», «Annulla il
     lavoro», «Chat con Claude, fetta 3», «area 4, fetta 3», «area 5, fetta
     3», «area 10, F1», «area 11, F5», «F6»). `mail-classify-v2` e
     `automation-step` servono prima di ACCENDERE le loro funzioni, non per il
     deploy («area 6, fetta 2», «area 7, fetta 3»).
  3. **Backup del DB** (`pg_dump`), obbligatorio: la 0130 abilita
     eliminazioni definitive, la 0142 toglie citazioni, la 0188 scarta
     `notify_google_proposal` («area 2, fetta 1», «Elimina task», «area 5,
     fetta 1», «area 9, F3»).
  4. **Il proprietario del database è l'utente dell'app**, in sola lettura:
     la 0137 crea `pg_trgm` (estensione *trusted*) senza superuser, ma solo
     se l'utente ha il permesso `CREATE` sul database; se non ce l'ha, fallisce
     tutto il batch e il server non parte («area 4, fetta 2»). Con le
     credenziali di `DATABASE_URL`:
     ```sql
     select current_user,
            pg_get_userbyid(d.datdba) as proprietario,
            pg_get_userbyid(d.datdba) = current_user as utente_app_proprietario,
            has_database_privilege(current_user, current_database(), 'CREATE') as puo_creare,
            (select count(*) from pg_available_extensions where name = 'pg_trgm') as pg_trgm_disponibile
       from pg_database d
      where d.datname = current_database();
     ```
     Atteso: `utente_app_proprietario`, `puo_creare` veri e
     `pg_trgm_disponibile` = 1.
  5. **Controlli in sola lettura sul DB di produzione**:
     - ⚠️ **una sola produzione per progetto**, o la 0175 si ferma e il
       server NON parte: `select project_id, count(*) from
       project_environments where kind = 'production' group by 1 having
       count(*) > 1;` deve essere vuota, altrimenti le altre diventano
       `staging` («area 8, fetta 1»);
     - i server collegati SOLO dal web (`server_projects`, nessun ambiente):
       la query della voce. Dopo il deploy li vede solo chi ha
       `monitor.view`/`monitor.manage` («area 8, fetta 4a»);
     - il webhook d'istanza con le proposte della posta accese: `select
       webhook_url is not null as configured, enabled, notify_google_proposal
       from notification_settings;`. Se `configured` e
       `notify_google_proposal` sono veri, avvisare chi ci contava: dopo il
       deploy non le riceve più («area 9, F3»);
     - i ruoli con `settings.manage` senza `integrations.manage`, che non
       vedranno più la pagina Notifiche: `select name from roles where
       permissions @> array['settings.manage'] and not permissions @>
       array['integrations.manage'];` («area 9, F3»);
     - quanto pesa la chat nel budget mensile: la query di stima della voce e
       `select monthly_budget_usd from instance_settings;`. Se la somma
       supera il budget, alzarlo prima o accettare che il lavoro si fermi
       («area 6, fetta 3»). Da questo rilascio, inoltre, a budget finito chi
       non ha `plans.approve` riceve SUBITO 409 `budget_exhausted` («Rimandi,
       lotto 4: il budget mensile finito»);
     - le caselle Google: `select count(*) from google_accounts where
       disabled_at is null and not ('https://www.googleapis.com/auth/gmail.modify'
       = any(scopes));` (da ricollegare), `select count(*) from
       google_accounts where not proposals_enabled and disabled_at is null;`
       (da ora si LEGGONO), `select account_id, count(*) from calendar_events
       group by 1;` e `select count(*) from calendar_series where auto;` (la
       linea di base del calendario) («area 6, fetta 1», «fetta 3b»).
     Due controlli «prima» dell'ombrello dei rimandi NON si fanno qui, perché
     nominano tabelle che in produzione nascono con questo rilascio: il
     conteggio della compattazione (`automation_runs`, 0169: non esiste
     un'esecuzione più vecchia di 90 giorni, e il primo giro non toglie
     niente) e l'«ultima prova» dei webhook (`outgoing_webhooks`, 0188: tutti
     partono senza prova). La query del modulo Docs spento si lancia DOPO il
     server (sotto) («Rimandi dell'integrazione», «Lotto 8: la conservazione
     delle esecuzioni», «Rimandi, lotto 5: l'ultima prova dei webhook»).
  6. **Google Cloud Console** (app OAuth **External**): aggiungere alla
     schermata di consenso gli scope `gmail.modify`, `calendar.events` e
     `drive.readonly`, e farli passare dalla **verifica di Google**. Senza,
     nessuno riesce a collegare o ricollegare una casella. Un'app
     **Internal** non ne ha bisogno («area 6, fetta 1», «fetta 4», «fetta
     5b»). Gli alias di Gmail non chiedono scope nuovi («Lotto 8: rispondere
     da un alias di Gmail»).
  7. **Avvisi da mandare prima**:
     - il webhook d'istanza parte SENZA firma (sotto, «Dopo») («area 9, F3»);
     - la chiave d'ingestione non si vede più dai membri: la vede chi crea il
       progetto o chi la rigenera («area 9, F5»);
     - un progetto si elimina solo da archiviato e solo da un full admin
       («area 9, F6»);
     - i `monitor.*` di un server con un solo progetto smettono di andare su
       Slack («area 8, fetta 2»).
  8. **Worker a riposo**, su più campioni a qualche minuto di distanza, tutti
     vuoti o a 0. Oltre al riavvio, la 0142 fa un `CREATE TRIGGER` su
     `doc_pages` che aspetta ogni transazione aperta che ci scrive («area 5,
     fetta 1», «L'utilizzo degli account dal rate_limit_event», «Worker
     fail-on-restart» in `CLAUDE.md`):
     - `select id from doc_generations where status in ('running','paused');`
     - nessun job `triaging`/`fixing` e nessun job di backlog attivo;
     - `select count(*) from agent_sessions where cardinality(live_segment_ids) > 0 and heartbeat_at > now() - interval '90 seconds';`
     - `select count(*) from activity_reports where status = 'running';`
     - `select count(*) from nightly_items where status = 'pending' and claimed_at > now() - interval '60 minutes';`
     Se il giro notturno è in corso si aspetta che finisca, o si fa il
     deploy di giorno.

  **ORDINE dei servizi** (decisione del maintainer: il worker si ferma PRIMA
  del server, così non lavora contro le tabelle bloccate dal batch né contro
  lo schema nuovo con un codice vecchio):
  1. **Controlli d'inattività** (il punto 8 qui sopra).
  2. **Immagini costruite**, senza avviarle: `docker compose build server
     worker caddy`.
  3. **`docker compose stop worker`.**
  4. **`server`**: `docker compose up -d server`. Applica 0107–0236 in un
     batch. Aspettare `docker inspect -f '{{.State.Health.Status}}'
     stubwise-server-1` = `healthy` e le migrazioni applicate: `select
     count(*), max(created_at) from drizzle.__drizzle_migrations;` = 235
     righe e `1804809600000`. Worker e renderer nominano colonne nuove: non si
     va avanti prima («Rimandi dell'integrazione», «area 10: l'area intera»,
     «area 11: l'area intera»).
  5. **Il modulo Docs spento**: ora che le tabelle esistono, la query della
     voce (i progetti senza `docs` con dati dei Docs o del Product). Se
     torna righe, accendere il modulo su quei progetti o avvisare il
     maintainer: col server nuovo i loro dati non si vedono più («Rimandi: il
     modulo Docs spento chiude le rotte»).
  6. **`worker`**: `docker compose up -d worker`. Col worker fermo dal passo 3
     non ci sono invii, analisi, correzioni di server né lavori della doc in
     volo («area 6, fetta 3», «area 8, fetta 4b», «area 11, F5»).
  7. **`caddy`**: `docker compose up -d caddy` (web, `/guide`, `/widget.js`
     col token d'identità, il renderer in `/app` con `vault-pair` e
     `desktop-google`) («area 8, fetta 3», «l'API per i siti», «Rimandi
     dell'integrazione»).
  - `graphify` e `push-relay` NON cambiano: nessun rebuild (il pin
    `graphifyy` è invariato) («Rimandi dell'integrazione»).
  - L'immagine dell'**agente di monitoraggio** la ripubblica la CI al merge
    (`packages/agent` cambia); gli host NON si aggiornano da soli, e non serve
    farlo, salvo volere le operazioni su un host («area 8, fetta 4b»).
  - **Nessuna app per Mac** in questo rilascio (sotto, «Cosa NON si fa»).

  **DOPO il deploy, verifiche**:
  - **Servizi e bundle**:
    - `/health` dall'interno (non passa da caddy): `docker compose exec
      server node -e
      "fetch('http://127.0.0.1:3000/health').then(r=>r.text()).then(console.log)"`
      → `{"status":"ok"}` *(nessuna voce)*;
    - `docker exec stubwise-caddy-1 sh -c 'ls /srv/app/index.html'` e `curl
      -sI https://<istanza>/app` → 308 verso `/app/` («area 2, fetta 1»);
    - `docker exec stubwise-caddy-1 sh -c 'grep -rl "day-arrangements"
      /srv/app'` («area 2, fetta 2») e lo stesso con `desktop-google` per
      l'ultimo lotto *(nessuna voce)*;
    - `docker compose exec worker claude --version` = `2.1.322` («CLI claude
      2.1.322»);
    - nel log del worker: `chat max 2` (non «disabilitata (ponte non
      avviato)»), nessun «annullamenti: LISTEN fallito», nessuna riga
      `[chat]` con un token («Chat con Claude, fette 1 e 2», «Annulla il
      lavoro»);
    - **i tempi dell'estrazione sul VPS**: `docker compose run --rm
      --entrypoint node worker dist/drive/extract/selfcheck.js` esce **0**
      (sei casi col testo atteso); i tempi che stampa si scrivono nella voce
      «Integrazione area 5, fetta 3», accanto a quelli misurati su Apple
      Silicon («area 5, fetta 3»).
  - **Dati delle migrazioni** (le query sono nelle voci):
    - area 2: `tickets.status_id` mai null, un codice per progetto, 5 stati
      per progetto, il reparto «General», i cinque valori d'enum della 0115,
      `planning.others` nel preset `project_lead`, 5 filtri d'esempio, una
      Home per reparto, il trigger e l'indice della 0119/0120, i numeri delle
      richieste senza doppioni («area 2», fette 1–4);
    - `select email, is_agent, role from users where is_agent;` = una riga
      («Claude assegnabile»); `deleted_tickets` = 0 («Elimina task»);
      `claude_proposals` = 0 («Chat con Claude, fetta 3»);
    - `drive.upload` vero per Project Lead, Developer, Contributor, Legacy
      Member e falso per `viewer` («area 5, fetta 2»).
  - **Nelle prime ore** (sola lettura):
    - gli embedding delle pagine manuali arrivano a 0 mancanti entro un'ora,
      con ollama su («area 5, fetta 1»);
    - il contenuto del Drive scende verso `ready`/`no_text`/`unsupported`,
      senza `failed` che crescono, con un riassunto Haiku per file in
      Consumi («area 5, fetta 3»);
    - la linea di base del calendario: `proposal_candidate` dell'ordine di
      prima, nessuna ondata di `google.proposal` nell'ultima ora, la
      dimensione di `calendar_events` che si stabilizza («area 6, fetta 3b»);
    - `mail_outgoing` senza `failed` che crescono, `sent_unrecorded`,
      `claude_actions.effect_failure` («area 6, fetta 3»);
    - `automation_events` non consumati che restano pochi («area 7, fetta
      1»); `select colleague_prs, count(*) from repositories group by 1;`
      tutti `analyze_only` («area 8, fetta 1»);
    - il giudizio del supporto (`support_triage_check`) e quello dei clienti
      in attesa (`mail_reply_judgment`): un picco di run Haiku nelle prime ore,
      poi solo i messaggi nuovi («area 8, fetta 3», «Clienti in attesa»);
    - le analisi dei server partono accese di default all'apertura di un
      episodio (10 min, 1 $): spegnerle o stringerle in Impostazioni se non
      servono; `instance_signing_keys` vive ≤ 1 («area 8, fetta 4b»);
    - `worker_heartbeats` che si aggiornano («area 9, F4»);
    - gli alias di Gmail entro un giorno per casella («Lotto 8: rispondere da
      un alias di Gmail»);
    - le proposte del calendario condivise valgono per gli appuntamenti
      pubblicati da ora («Lotto 9: le proposte del calendario condivise»).
  - **Plugin MCP**: i changeset del ramo (`mcp-get-by-code-prefix`,
    `mcp-task-vocabulary`, `support-mcp-conversation`) escono al merge su
    `main` con la CI verde. Dopo Release, `npm view @stubwise/mcp version`
    dice la versione nuova, e su `main` c'è il commit di versione («area 8,
    fetta 3», «Rimandi dell'integrazione», «Rilascio senza PR di
    versioning»).

  **DOPO il deploy, passi manuali**:
  - **Il segreto del webhook in uscita**: il webhook di oggi diventa il primo
    dei webhook, SENZA segreto, e gli invii partono non firmati. Rigenerarlo
    (Impostazioni → Webhook, con la riconferma) e dare il segreto, che si vede
    una volta sola, ai destinatari JSON che verificano la firma («area 9,
    F3»).
  - **Il segreto del webhook git** non si legge più: chi ha configurato a
    mano un webhook su un provider lo rigenera solo se gli serve, e allora lo
    incolla subito sul provider, o il webhook si rompe («area 9, F5»).
  - **I ruoli personalizzati con `monitor.view` senza `monitor.manage`**
    vedono ancora ogni server: la query della voce; la decisione è
    dell'admin («area 8, fetta 4a»).
  - **Le caselle Google**: a chi manca `gmail.modify`, `calendar.events` o
    `drive.readonly` le ricollega dal cassetto Google (stessa riga). Fino ad
    allora letto/non letto, scritture del calendario e Drive rispondono 409
    `google_scope_missing` («area 6, fetta 1», «fetta 4», «fetta 5b»).
  - **La prova sui Drive condivisi** *(nessuna voce: il comportamento viene
    dalla review della F5b, commit `100e636f7`, `corpora=allDrives` in
    `packages/google/src/drive.ts`)*: collegare dal Drive di un progetto una
    cartella che sta in un Drive CONDIVISO di Google, e controllare che i suoi
    file compaiano e che il contenuto arrivi a `ready`.
  - **Prova a mano del maintainer su `/app`**: login completo, secondo
    fattore e configurazione al primo accesso («area 2, fetta 1»); le prove
    di fetta dell'area 2 (pianificazione, Home, filtri, richieste, nuovo
    progetto), della chat con Claude (`/app/#/claude`), della Chat
    (`/app/#/chat`, `@Nome`, un DM invisibile al full admin) e del webhook in
    arrivo (202, 422) («area 2», fette 2–4, «Chat con Claude, fetta 3», «area
    4, fetta 1», «fetta 2», «area 7, fetta 4»).
  - **Il login del desktop**: vale solo per chi ha un dmg locale. Il token
    del desktop è ora legato all'istanza dello scambio, quindi una sessione
    salvata prima non vale più e si rifà il login una volta *(nessuna voce:
    commit `2802fc7f0`)*.
  - **L'app mobile**: il fix del reader (`d33e0569`) arriva solo con una
    build nuova, a mano; il server non c'entra («area 2, fetta 3»).

  **Cosa NON si fa in questo rilascio**:
  - **Nessuna app per Mac** (decisione del maintainer): si rilascia solo
    `/app`. Il dmg resta una build locale del maintainer (`package:mac`, non
    firmata) e si distribuisce quando c'è la firma Apple (Developer ID,
    `STUBWISE_TEAM_ID` al build), che accende anche la cassaforte dal desktop
    («Rimandi dell'integrazione»).
  - **`VAULT_DESKTOP` resta spenta.** Si accende (`VAULT_DESKTOP=true` in
    `/opt/stubwise/.env`, poi `docker compose up -d server`) solo quando
    l'app distribuita è il build FIRMATO; spegnerla è il rollback della
    funzione («Lotto 10: la cassaforte dal desktop», «Rimandi
    dell'integrazione»).
  - **`MAIL_CLASSIFY_V2` resta spenta**, e con lei la misura del costo
    (`cost.sql` non serve al deploy): si accende dopo la misura, col budget
    impostato di conseguenza e il golden `mail-classify-v2`, con `docker
    compose up -d server worker` («area 6, fetta 2»). Restano spente anche le
    riunioni registrate e la «Quale progetto?» del calendario, che la vogliono
    accesa («area 6, fetta 5a», «Lotto 9: il progetto di un appuntamento con
    più candidati»).
  - **La vecchia ammissione della posta NON si toglie** (le rotte
    `email-routes`, `email-labels`, `mail-admission`, colonne e tabelle): si
    toglie quando la classificazione nuova è accesa e stabile (registro dei
    rimandi, «F2, dopo che la classificazione nuova è accesa e stabile»).
  - Nessuna automazione con un passo di Claude si accende finché il golden
    `automation-step` non è verde («area 7, fetta 3»).
  - Nessun aggiornamento dell'agente sugli host, nessuna build mobile.

  **Rollback dell'intero rilascio** (verso `8feede7a1`). Le migrazioni non si
  annullano: un ritorno pieno è solo il backup. Il caddy scende SEMPRE
  insieme al server, il worker con loro. L'ordine è: worker fermo coi suoi
  passi, poi server e caddy coi loro («Rimandi dell'integrazione»). Il worker
  vecchio torna al CLI 2.1.287 («CLI claude 2.1.322»).
  **Prima di scendere, a worker fermo**:
  - le **card dei 24 `notification_kind` nuovi** (500 su `/api/inbox`):
    `delete from notifications where kind in ('decision.requested',
    'decision.answered', 'ticket.activity', 'planning.changed',
    'task.assigned', 'chat.mention', 'chat.question', 'automation.approval',
    'automation.failed', 'automation.notify', 'automation.paused',
    'release.failed', 'release.merged', 'release.succeeded', 'pr.opened',
    'pr.analysis_issues', 'pr.corrected', 'docs.release_note',
    'support.request', 'server.diagnosis_ready', 'member.added',
    'product_doc.mention', 'product_doc.updated', 'product_doc.question');`
    (le consegne cadono in cascata) (le voci delle migrazioni 0110–0203);
  - gli eventi nuovi del feed: `delete from ticket_events where kind in
    ('planned_week_changed', 'department_changed', 'effort_changed');`
    («area 2, fetta 2»);
  - i PAT del desktop: `delete from personal_access_tokens where kind =
    'desktop';` («area 2, fetta 1»);
  - le sessioni private che un server vecchio renderebbe visibili (va detto
    agli utenti, le loro conversazioni spariscono): `delete from
    agent_sessions where kind in ('free', 'chat_mention');` («Chat con
    Claude, fette 1 e 2», «area 4, fetta 3»);
  - i tipi d'evento delle sessioni rimasti: `delete from agent_session_events
    where type in ('proposal', 'actions_executed', 'question', 'aside',
    'capabilities');` («Chat con Claude, fetta 3», «area 10: l'area
    intera»);
  - il registro di sicurezza: `delete from security_events where kind in
    ('reauth_desktop', 'deactivated', 'reactivated', 'email_changed',
    'slack_linked', 'bitbucket_linked', 'vault_device_sealed',
    'vault_device_seal_revoked');`, o si accetta il 500 sulla pagina di chi
    le ha («Riconferma dal desktop», «area 9, F1», «Lotto 10»);
  - le sorgenti nuove delle task: verso `8feede7a1` lo schema di risposta
    delle task è a enum chiuso, quindi tutte e tre tornano a `manual`:
    `update tickets set source = 'manual' where source in ('email',
    'automation', 'server');` («area 6, fetta 2», «area 7, fetta 1», «area 8,
    fetta 4b»);
  - i permessi nuovi nei ruoli, che un server vecchio rifiuta salvando (400):
    `update roles set permissions = array(select p from unnest(permissions) p
    where p not like 'chat.%' and p not like 'drive.%' and p not in
    ('planning.others', 'claude.public.view', 'automations.manage',
    'automations.general.manage', 'support.manage', 'servers.operate',
    'servers.ssh.manage', 'changelog.view', 'instance.status.view'));`, e il
    ritorno di `monitor.view` al preset `User` con l'`update` della voce
    («area 2, fetta 2», «Chat con Claude, fetta 5», «area 4, fetta 1», «area
    7, fetta 4», «area 8, fetta 4a»). ⚠️ L'elenco è ricostruito dalle voci e
    dalle migrazioni (0114, 0133, 0135, 0143, 0169, 0174, 0179, 0181, 0187,
    0191) e non è stato provato: prima di lanciarlo, confrontarlo col
    catalogo dei permessi di `8feede7a1`;
  - l'utente Claude: lasciare `password_hash = '!agent-no-login'` e avvisare
    gli admin di non reimpostarla, oppure togliere le assegnazioni ed
    eliminare la riga («Claude assegnabile»);
  - nessun repository staccato (500 su `GET /api/repositories`): `select id,
    name from repositories where project_id is null;` vuota. Gli archiviati
    riappaiono aperti («area 9, F6»);
  - i riferimenti Google del Drive: `update drive_files set deleted_at =
    coalesce(deleted_at, now()), storage_purged = true where source =
    'google';` («area 6, fetta 5b»);
  - i trigger: `drop trigger` dei cinque della 0141 (Chat) e `disable
    trigger` dei cinque delle automazioni (0169), con gli statement delle
    voci; la coda della doc: `update product_doc_jobs set status = 'held',
    held_reason = 'paused' where status = 'queued';` («area 4, fetta 4»,
    «area 7, fetta 1», «area 11, F5»);
  - la posta: nessun `mail_outgoing` `queued`; le automazioni con casella in
    pausa e le loro email annullate; le email di Gemini chiuse (`kind =
    'transcript'`); `update email_messages set status = 'ignored' where
    status = 'new' and account_id in (select id from google_accounts where
    not proposals_enabled);` («area 6, fetta 1», «fetta 3», «fetta 5a»,
    «area 7, fetta 2»);
  - il calendario: `delete from calendar_events where proposal_candidate =
    false;` (e azzerare `calendar_baseline_at` e `calendar_sync_token` delle
    caselle), più i passi della 0234 e della 0235 («area 6, fetta 3b», le due
    voci del calendario del «Lotto 9»);
  - le PR dei colleghi collegate dal sistema: l'`update` di
    `ticket_repositories` della voce («area 8, fetta 1»);
  - le consegne con `webhook_id`: `update notification_deliveries set status
    = 'skipped', error = 'rollback area 9 F3' where status = 'pending' and
    webhook_id is not null;` («area 9, F3»);
  - le pause delle code tolte; i disattivati con la password cambiata (o si
    accetta che rientrino); i progetti gestiti solo via reparto con un
    gestore dato a mano (le query delle voci) («area 9, F1», «F4», «F8»);
  - con l'interruttore degli allegati spento: togliere la configurazione S3,
    o gli allegati tornano accesi («Lotto 6»).
  Restano persi comunque: le task eliminate, le citazioni delle note di
  rilascio, il registro delle modifiche per il tempo del rollback (un buco da
  annotare), le esecuzioni compattate («Elimina task», «area 5, fetta 1»,
  «area 9, F2», «Lotto 8»).

  **Ancora aperto al momento della voce**:
  - la decisione del maintainer sui quattro gruppi di golden senza esito
    (passo 2 di «PRIMA»);
  - i tempi dell'estrazione sul VPS: da scrivere nella voce dell'area 5,
    fetta 3 dopo il deploy.

  **Env del compose** (`2e54ad6f8`): nessun cambio di comportamento. Le 27
  env del worker e le 2 del server che mancavano dal `docker-compose.yml`
  (con i default del codice, verificati da `config.test.ts` di worker e
  server) ora sono regolabili da `/opt/stubwise/.env`; basta la ricreazione
  dei container server e worker, già compresa nell'ordine sopra.

  **Estrazione Office nel worker** (`a8956d9a9`): l'estrazione dei file
  Office del Drive gira in un processo figlio (`node --max-old-space-size`),
  non più in un worker_thread, che su Node 22 Linux, oltre il tetto di
  memoria, abbatteva l'intero worker (con il fail-on-restart dei Docs).
  Nessuna env né migrazione. E `claimRuns` delle automazioni prende anche le
  righe dovute nello stesso millesimo (`dd9ca7be9`): prima un giro di ritardo.

- **«Pubblicazione npm col Trusted Publishing» (26 nov 2026)**: solo CI,
  nessun servizio da ribuildare, nessuna migrazione, nessuna env. Il Release
  del 26 nov (sha `16c59b384`, merge della #125) è fallito al passo «Verifica
  il token npm»: `npm whoami` → 401, `NPM_TOKEN` scaduto o revocato. Non è
  uscito nulla (il controllo sta prima della versione). Invece di rinnovare
  il token, `release.yml` pubblica col **Trusted Publishing** di npm (OIDC):
  - il job ha `permissions: id-token: write` (oltre a `contents: write`);
  - `setup-node` senza `registry-url` (niente `.npmrc` con un `_authToken`
    segnaposto), poi `npm install -g npm@11.6.2` (serve npm ≥ 11.5.1, Node
    22 porta npm 10);
  - il controllo prima di versionare non è più `NPM_TOKEN` + `npm whoami`,
    ma la deploy key, il permesso `id-token` (variabili
    `ACTIONS_ID_TOKEN_REQUEST_*` presenti) e la versione di npm;
  - `pnpm changeset publish` resta com'è: changesets lancia `pnpm publish`,
    che in pnpm 10.9 impacchetta da sé (i `workspace:` diventano versioni
    vere, gli stessi tarball di prima) e consegna il `.tgz` a `npm publish`
    dal PATH, cioè lo npm 11 (provato in `node:22-slim` con `--dry-run`:
    `npm info using npm@11.6.2`, `npm publish stubwise-sdk-0.2.13.tgz`). I
    tag li crea changesets come prima;
  - la provenienza è automatica (repository pubblico), senza
    `--provenance`; pretende che `repository.url` del package.json sia
    questo repository: `@stubwise/mcp` e `@stubwise/widget` non l'avevano,
    ora sì.
  **Prerequisito, fatto dal maintainer il 26 nov 2026**: su npmjs.com un
  Trusted Publisher per ciascuno dei 4 pacchetti (`@stubwise/mcp`, `sdk`,
  `shared`, `widget`): GitHub Actions, `Aleloca/stubwise`, workflow
  `release.yml`, environment vuoto. Un pacchetto pubblico nuovo vuole il suo
  Trusted Publisher PRIMA del primo rilascio: con OIDC npm non crea un
  pacchetto che non esiste.
  **Al primo giro** (la CI verde del merge, coi changeset pendenti di
  `@stubwise/mcp`): «Verifica i prerequisiti della pubblicazione» stampa
  `npm 11.6.2, OIDC disponibile.`; poi versione, build e pubblicazione di
  `@stubwise/mcp` (e del plugin, che è privato e non va su npm); su npm la
  versione nuova compare con la provenienza. Verifica: `npm view
  @stubwise/mcp version` e il commit di versione su `main`. Se lo scambio
  OIDC fallisce (Trusted Publisher scritto diverso: nome del workflow,
  repository, environment), `npm publish` risponde 404/401 e il giro esce
  PRIMA del push: nulla su `main`, si corregge la configurazione su
  npmjs.com e si rilancia Release («Run workflow»).
  **Rollback**: revert di questo commit e un `NPM_TOKEN` nuovo (granular,
  bypass 2FA, scope `@stubwise`) nei secret del repository; i Trusted
  Publisher su npmjs.com possono restare. Le versioni già pubblicate non si
  ritirano.

- **«Riconferma su endpoint e bucket dello storage»** *(27 nov 2026)*: branch
  `fix/sicurezza-riconferma-storage`. Due difetti trovati dalla revisione
  della parità MCP, in produzione dal rilascio del 26 nov:
  - confermare una proposta di Claude dopo averla **modificata** («Modifica»)
    saltava la riconferma per campo: la riconferma si calcolava sugli
    argomenti salvati, l'esecuzione usava quelli modificati (`saveStorage`
    con endpoint e bucket nuovi passava con una sessione vecchia). Ora
    riconferma ed esecuzione usano gli stessi argomenti
    (`apps/server/src/claude-actions/proposals.ts`);
  - `PUT /api/settings/instance` chiedeva la riconferma solo per i segreti:
    per decisione del maintainer (27 nov 2026) la chiede anche quando
    cambiano `s3Endpoint` o `s3Bucket`, per qualunque chiamante (403
    `reauth_required` con una sessione non riconfermata, `session_required`
    col PAT). La pagina Storage dell'app nuova apre il dialogo «Confirm it's
    you»; il web vecchio lo faceva già con l'intercettore globale.
  **Deploy**: nessuna migrazione, nessuna env. Ribuildare **`server`** e
  **`caddy`** (il renderer di `/app`); il worker non cambia. **Rollback**:
  sicuro, scendere server e caddy insieme.

- **«Parità MCP con la nuova app» (26 nov 2026)**: design
  `docs/plans/2026-11-26-mcp-parita-design.md` (lotti 0–7). Ogni rotta del
  server dichiara `config.mcp` (un'azione del catalogo o un'esclusione con un
  motivo) e il test di parità lo pretende senza elenchi d'attesa; il
  catalogo (`GET /api/mcp/catalog`) lo servono le rotte stesse. Fuori dal
  PAT, per regola: le password della cassaforte e le rotte con la
  riconferma.
  **Cosa ribuildare, in ordine**:
  1. `server`: applica la **0237** (`via_client` su `comments`,
     `ticket_events`, `decision_requests`, `project_decisions`,
     `change_log`: colonne nullable col DEFAULT della variabile di
     transazione, un ALTER senza riscrittura). Aspetta che sia healthy.
  2. `caddy`: il renderer di `/app` (la riconferma del DSN nella pagina dei
     controlli dei server, `reauth_required` portato così com'è
     dall'adattatore vero). Il codice del web non cambia, ma il web vede
     comportamenti nuovi del server: la riconferma ora la chiedono anche il
     DSN di un controllo postgres/mysql, le credenziali (`user:pass@`) nel
     target di un controllo http, l'endpoint e il bucket dello storage
     (questi due già dal 27 nov, voce precedente); i
     target dei controlli si leggono mascherati (`user:***@`, campo
     `hasCredentials`), e rimandati così come sono valgono «invariato».
     Un `400 masked_credentials` (un `***` come password dove non ce n'è una
     salvata) sul web compare come errore generico.
  3. Il `worker` non cambia: nessun rebuild.
  4. Il pacchetto `@stubwise/mcp` e il plugin escono col changeset
     (`.changeset/mcp-parita-*.md`) quando la CI del merge è verde: verifica
     `npm view @stubwise/mcp version` e il commit di versione su `main`,
     E che il pacchetto pubblicato parta davvero: in una cartella vuota,
     `npx -y @stubwise/mcp@<versione> --help` (o l'avvio del server) deve
     rispondere senza errori di modulo mancante.
     Un client col plugin nuovo contro un server vecchio riceve il 404 del
     catalogo e lo dice («va aggiornata»); gli altri strumenti funzionano.
  **Rollback**: il server e il caddy scendono insieme. Scendere il server è
  sicuro anche con la 0237 applicata: le colonne sono nullable, il codice
  vecchio non le nomina e il DEFAULT vale null fuori dalle richieste
  dell'MCP. Le voci già scritte «via Claude Code» restano nel DB e tornano
  visibili risalendo. Nessun `notification_kind` nuovo.

- **«Workspace» (27 nov 2026)**: design
  `docs/plans/2026-11-27-workspace-design.md` (decisioni D1–D19), piano
  `docs/plans/2026-11-27-workspace-piano.md`. Le workspace raggruppano
  PROGETTI per visibilità: una persona di una workspace vede ogni suo
  progetto col ruolo di workspace, e i permessi effettivi sono l'unione
  delle fonti (`project_access`). Le invarianti in
  `docs/invariants/permissions.md` e (D17) `docs/invariants/mail-calendar.md`.
  **Cosa ribuildare, in ordine**:
  1. `server`: applica la **0239** (tabelle `workspaces`,
     `workspace_projects`, `workspace_members`, `invite_workspaces`, i due
     trigger del ruolo di progetto e la vista `project_access`). Tutto
     additivo, nessun dato: un'istanza senza workspace è identica a prima.
     Aspetta che sia healthy.
  2. `worker`: la regola condivisa (`packages/notifications`, chi riceve
     le card, e i candidati di posta e calendario, D17) legge la vista. Va
     aggiornato prima che esista una workspace con persone; finché non ce
     n'è nessuna il comportamento è identico. Niente riavvii con lavoro
     dell'agente in corso (le regole di sempre).
  3. `caddy`: il renderer di `/app`, con la colonna delle workspace nella
     pagina Progetti, Members, «Who can?», la pagina della persona e
     l'invito.
  4. `@stubwise/mcp`: nessun tool curato cambia, le rotte nuove arrivano dal
     catalogo (`config.mcp`): nessun changeset necessario.
  **Permesso nuovo**: `workspaces.manage` (d'istanza), in nessun preset: lo
  ha solo il full admin finché un admin non lo dà a un ruolo. Senza, nessuno
  vede differenze **di workspace**.
  **Cosa cambia ANCHE su un'istanza senza workspace** (revisione d'insieme,
  M5). Sono cambi veri, da sapere prima del deploy:
  - **`PATCH /api/roles/:id` può rispondere 409 `last_manager`**: togliere
    `project.members.manage` a un ruolo di progetto che è l'unica fonte di
    quel permesso per i gestori di un progetto ora si rifiuta, col progetto
    nel corpo (solo a chi lo vede). Prima passava e lasciava il progetto
    senza gestori. Lo stesso per l'eliminazione di una persona che è l'ultima
    gestrice di un progetto. L'anteprima del ruolo
    (`POST /api/roles/:id/viewer-loses`) porta `lastManager`, additivo.
  - **Le anteprime prendono i lock della scrittura.** `viewer-loses`, e le
    anteprime di membro e di effetto, FANNO la scrittura in una transazione
    annullata: prendono riga del ruolo, workspace e lock advisory dei membri
    come il salvataggio, e lo dicono identico. Un salvataggio concorrente
    sullo stesso ruolo o progetto aspetta l'anteprima, per pochi
    millisecondi.
  - **Il conteggio delle assegnazioni dei ruoli d'istanza era sempre 0**
    (vecchio difetto, `assignmentCountSql`): l'elenco dei ruoli mostrava
    «0 persone» anche per un ruolo in uso. Ora conta le persone vere.
    Eliminare un ruolo d'istanza assegnato dava già 409 `role_in_use`, dal
    vincolo e senza conteggio; ora lo dà prima, col `count`.
  - **Il JIT di Postgres è spento su tutte le connessioni dell'app**
    (`createDb`: server, worker e script), e la WHERE della visibilità
    delle card legge i permessi una volta per riga (I1). Inbox e conteggio
    dei non letti tornano ai tempi di main o meglio; nessun risultato
    cambia.
  - **`GET /api/projects/:id/members`** ha due campi additivi, `explicit` e
    `workspaceId`. Il parametro opzionale `?include=workspace` aggiunge chi
    vede il progetto solo per una workspace (M4). Senza il parametro, gli
    stessi membri di prima. **`GET /api/workspaces`** ha `canManage` (I3).
  - **Un invito con una workspace la perde in un rollback**: il codice
    vecchio non legge `invite_workspaces`, quindi un invito accettato dopo
    la discesa crea la persona senza la workspace promessa. La riga resta,
    ma nessuno la rilegge: va rimessa a mano nella workspace.
  **Rollback**:
  - Prima che esista una workspace: sicuro scendere server, worker e caddy
    insieme. Le tabelle vuote restano e il codice vecchio non le nomina.
  - Con workspace in uso: scendere è sicuro per i DATI ma TOGLIE L'ACCESSO.
    Il codice vecchio non conosce `project_access`, quindi chi vedeva un
    progetto solo per una workspace smette di vederlo. Nessuna riga si
    perde, e risalendo torna tutto. Prima di scendere, conta chi
    perderebbe l'accesso:
    ```sql
    select count(distinct (wm.user_id, wp.project_id))
    from workspace_members wm
    join workspace_projects wp on wp.workspace_id = wm.workspace_id
    left join project_members pm on pm.project_id = wp.project_id and pm.user_id = wm.user_id
    where pm.user_id is null;
    ```
  - Il caddy e il worker scendono INSIEME al server: un worker vecchio con
    un server nuovo consegnerebbe meno card di quante l'inbox ne mostri.
  - Nessun `notification_kind` nuovo: l'ingresso in una workspace usa
    `member.added` (con `workspaceId` nell'evento, additivo), quindi la
    discesa non rompe `/api/inbox`.
  - Non scendere sotto la 0239 con righe in `workspace_members`: la
    migrazione non si toglie a mano (le tabelle restano, innocue).
  - Gli inviti pendenti che promettono una workspace, da ricontrollare dopo
    una discesa (vedi sopra):
    ```sql
    select i.email, w.name from invite_workspaces iw
    join invites i on i.token = iw.invite_token join workspaces w on w.id = iw.workspace_id;
    ```
- **«Il filtro per progetto della Posta e la favicon di /app» (27 nov 2026)**:
  branch `fix/posta-filtro-progetto`. In `/app/#/mail` filtrare per un
  progetto dava «No mail for <codice>» anche per conversazioni etichettate
  con quel progetto: l'etichetta della riga lo prende anche dalle proposte di
  chi guarda (`mailbox_owner`), mentre `?project=` di
  `GET /api/me/mail/threads` guardava solo lo scope della classificazione
  nuova. Ora il filtro usa la stessa fonte dell'etichetta (con la
  visibilità del progetto), e `noProject` ne è il complemento
  (`threadClassificationFilters` in `apps/server/src/routes/me-mail.ts`).
  `/app` ha anche la favicon (le icone del web in
  `apps/desktop/src/renderer/public/`).
  **Deploy**: nessuna migrazione, nessuna env. Ribuildare **`server`** e
  **`caddy`**; il worker non cambia. **Rollback**: sicuro, server e caddy
  insieme.

- **«Una proposta gestita non torna in Home» (27 nov 2026)**: una proposta
  della posta di prima (`mailbox_owner`) o del calendario per casella, ancora
  `proposed` ma con la card già `handled` (archiviata senza decidere),
  compariva fra quelle da decidere e alla decisione rispondeva «Already
  decided by someone». Ora la card chiusa chiude la proposta, derivato a
  lettura (`cardRule`, `docs/invariants/mail-calendar.md`). In produzione ce
  n'erano 6.
  **Cosa ribuildare**: solo `server`. Nessuna migrazione, nessun dato
  riscritto; worker e caddy non cambiano.
  **Controllo dopo il deploy** (sola lettura): le proposte di prima in questo
  stato, che da ora l'app non mostra più fra le aperte.
  ```sql
  select p.id, p.status, n.status as card, n.handled_action, n.handled_at
  from email_proposals p join notifications n on n.id = p.proposal_notification_id
  where p.audience = 'mailbox_owner' and p.status in ('classified', 'proposed') and n.status = 'handled';
  ```
  Le righe restano (6 il 27 nov): è atteso, lo stato si deriva. La verifica
  è che `GET /api/me/mail/proposals?status=open` del proprietario non le
  elenchi più e che il loro dettaglio dica `ignored` (o `handed`).
  **Rollback**: sicuro, nessun dato toccato; scendendo, le 6 tornano visibili
  come prima.
- **«Brief passati e risultati recenti nella ⌘K» (28 nov 2026)**: branch
  `feat/ritiro-buchi-minori`, ritiro del web vecchio (inventario §1.6),
  decisioni del maintainer del 27 nov. Nella nuova app (`/app`):
  - qualunque brief del progetto si apre nel pannello di lettura
    (`GET /api/briefs/:id`), con «Brief of <data> · not the latest» e il link
    all'ultimo. `briefHeadline` passa da `@stubwise/notifications` a
    `@stubwise/shared` (ri-esportata, nessun import cambia);
  - la ⌘K a query vuota mostra i risultati aperti di recente
    (`/api/search/history`): ✕ e ⌘⌫ per togliere una voce, «Clear all» senza
    conferma. Si ricordano task, progetti e pagine Docs aperti dalla ⌘K, mai
    la posta. Le voci registrate dal web vecchio non si mostrano.
  **Server**: nessuna rotta nuova né migrazione (lo spostamento di
  `briefHeadline` non cambia il comportamento). **Ordine**: `caddy` (e il
  `server`/`worker` solo se si vuole il codice di `shared` allineato, senza
  effetti). **Rollback**: sicuro.
  **Dopo la revisione (28 nov 2026)**: la nuova app ricostruisce l'indirizzo
  di un recente da tipo e oggetto (mai dalla `route` salvata), quindi si
  aprono anche le voci scritte dal web vecchio; il web vecchio apre una
  `route` `#/…` scritta dalla nuova app in `/app/`. Va quindi ribuildato
  **anche il web vecchio** (`caddy`, che lo serve). Togliere un recente è
  ottimistico. `latestWeeklyBrief` usa `briefSummaryText` di `shared`: il
  `server` va ribuildato (nessun cambio di comportamento).

- **«Indurimento di sicurezza dell'origine» (27 nov 2026)**: branch
  `fix/sicurezza-origine`. Il modello di minaccia («un XSS più un tocco
  della passkey vale il furto permanente della chiave») e la procedura
  d'incidente stanno in `docs/invariants/vault.md`. Cinque punti:
  - **C1/M1, la CSP come header di Caddy** su `/`, `/app` e `/guide`:
    `script-src 'self'` (la guida in più ammette per hash gli script inline
    di Starlight, e `'wasm-unsafe-eval'` per la ricerca), con
    `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'` e
    `connect-src 'self'`. `/app` ha anche COOP `same-origin`, e il suo
    `index.html` `Cache-Control: no-store`. Non la ricevono le risposte del
    server (`/api`, la vista del grafo, che si incornicia) né
    `/widget.js`, che si incorpora sui siti dei clienti. Il build
    dell'immagine caddy genera il frammento della guida
    (`/etc/caddy/csp-guide.caddy`) e FALLISCE se il web o l'app hanno uno
    script inline (`scripts/caddy-csp.mjs`, test in CI). Zod non prova più
    `new Function` all'avvio (`@stubwise/shared/csp`, primo import dei due
    `main.tsx`). Provato in locale su `caddy:2-alpine` coi bundle veri:
    `caddy validate`, header serviti, Chromium senza violazioni su `/`,
    `/app/` e `/guide/`, e la ricerca della guida funzionante. I Trusted
    Types su `/app` arrivano con la voce «La cassaforte nella nuova app nel
    browser», qui sotto.
  - **I6, lo sblocco della cassaforte non è una riconferma**: migrazione
    **0238** (`sessions.vault_unlocked_at`, nullable). Le rotte della
    cassaforte dichiarano `config.reauth: "vault"`.
  - **I7, un sigillo nuovo** lascia `vault_seal_added` e un
    `security.alert`, come la sostituzione (che ora avvisa anch'essa).
  - **C2, una raffica di reveal**: avviso al 10° segreto distinto in 10
    minuti, 429 `vault_reveal_rate_limited` oltre il 20°
    (`REVEAL_BURST`), con `Retry-After` calcolato dalla finestra (anche nel
    corpo, `retryAfterSeconds`). Il web vecchio dice quanti minuti
    aspettare. Un indice nuovo, `credential_access_log (user_id,
    created_at)`, nella 0238. L'avviso può ripetersi se il conteggio scende
    sotto la soglia e risale (vault.md).
  - **M5, scritture col cookie dalla stessa origine**: 403
    `cross_origin_request` per `Sec-Fetch-Site` same-site o cross-site, o
    per un `Origin` estraneo. PAT, app mobile e desktop non sono toccati.
  La migrazione è la **0238** (`0238_vault_unlock_window`); quella delle
  workspace, che aveva lo stesso numero, è stata rinumerata **0239**
  (`feat/workspace`, 28 nov 2026).
  **Ordine**: prima **`server`** (healthy, migrazione applicata), poi
  **`caddy`**. Il worker non cambia. Nessuna env nuova.
  **Controllo dopo il deploy**: gli header serviti, e una pagina per tipo
  nel browser con la console aperta (nessuna violazione CSP):
  ```sh
  curl -sI https://<istanza>/ | grep -i content-security-policy
  curl -sI https://<istanza>/app/ | grep -iE 'content-security-policy|cross-origin-opener|cache-control'
  curl -sI https://<istanza>/guide/ | grep -i content-security-policy
  curl -sI https://<istanza>/widget.js | grep -ci content-security-policy   # 0
  ```
  Uno sblocco della cassaforte seguito da «crea un PAT» deve chiedere la
  riconferma. Va provato **più di 10 minuti dopo il login**: il login stesso
  vale come riconferma per 10 minuti, e prima di allora il PAT si crea
  comunque.
  **Rollback**: `caddy` da solo è sicuro (sono header). Il `server` NON
  scende finché esistono righe coi valori nuovi: il server vecchio non
  conosce i tipi `vault_seal_added`/`vault_reveal_burst` nel registro di
  sicurezza, né i soggetti `vault_seal_added`/`vault_seal_replaced`/
  `vault_reveal_burst` degli avvisi in inbox. Prima di scendere si
  **esportano** le righe del registro di sicurezza, che sono la traccia di
  eventi da indagare e non si buttano:
  ```sh
  docker compose exec -T postgres psql -U stubwise -d stubwise -c "\copy (select * from security_events where kind in ('vault_seal_added', 'vault_reveal_burst')) to stdout with csv header" > security-events-$(date +%F).csv
  ```
  poi:
  ```sql
  delete from security_events where kind in ('vault_seal_added', 'vault_reveal_burst');
  delete from notifications where kind = 'security.alert'
    and event->>'subject' in ('vault_seal_added', 'vault_seal_replaced', 'vault_reveal_burst');
  ```
  La colonna della 0238 può restare (il codice vecchio non la nomina).
  Scendendo, lo sblocco torna a rinnovare la riconferma.
- **«La cassaforte nel browser, fase 2» (28 nov 2026)**: branch
  `feat/cassaforte-browser-fase2`, sopra `feat/cassaforte-browser` (la voce
  qui sotto va deployata prima, o insieme). Design
  `docs/plans/2026-11-27-cassaforte-browser-design.md` §10 (I7), più la
  revisione di sicurezza della fase 2 (I-1, I-2 e i Minor): quello che oggi
  fa solo il web vecchio, per poterlo ritirare.
  - **La pagina a sé della cassaforte (`/app/vault/`, bundle di caddy)**: un
    documento suo (`vault.html`, buildato a sé in `/srv/vault`), con la sua
    CSP stretta (`VAULT_PAGE_CSP` di `scripts/caddy-csp.mjs`: `default-src
    'none'`… `base-uri 'none'`, Trusted Types del solo worker), COOP e
    `no-store`. Dentro solo il worker della cassaforte e quattro pagine:
    `#/setup` (attivare col kit, creare o ricreare la propria chiave,
    rigenerare il kit), `#/recover` (il recupero col kit, con una presenza
    fresca per ogni conferma e il kit che scade dopo 10 minuti),
    `#/pair?state=…` (sigillare un Mac), `#/passkeys` («Use for the vault»).
    La riconferma la fa la pagina stessa (una passkey senza PRF, o il codice
    che il worker inoltra a `POST /reauth`). Senza sessione manda al login
    dell'app con `next` in elenco chiuso, e ritorna.
  - **La nuova app (`/app`)**: la barra («Create your key», «Activate the
    vault») e «Use for the vault» in Preferenze → Security portano alla
    pagina a sé con una navigazione completa; il login legge `next`.
  - **L'app per Mac**: «Pair this Mac» apre `<istanza>/app/vault/#/pair`
    invece di `/vault-pair` del web vecchio; «Open in the browser» apre
    `/app/vault/#/setup` («nessuna chiave», «non attiva») o `/app/#/vault`
    (gli altri stati), mai più il web vecchio.
  - **Server**: niente. Le tracce del §10 c'erano già: `vault_key_created`,
    `vault_seal_added` (I7) e `vault_device_sealed`, ognuna col suo
    `security.alert`.
  **Deploy**: ribuildare **`caddy`** (il Dockerfile builda e controlla anche
  `dist-vault`). Nessuna migrazione, nessuna env, nessun `notification_kind`
  nuovo. **Ordine**: caddy PRIMA di distribuire un pacchetto per Mac nuovo.
  Un Mac nuovo contro un caddy vecchio apre `/app/vault/`, che lì non c'è
  (il fallback di `/app` dà l'app, non la pagina): l'associazione non parte
  finché caddy non è aggiornato. I Mac vecchi aprono ancora `/vault-pair` del
  web vecchio, che finché c'è funziona.
  ⚠️ **Al ritiro del web vecchio**: `/vault-pair?state=…` deve diventare un
  redirect a `/app/vault/#/pair?state=…` (lo state passa nel frammento),
  altrimenti un Mac non aggiornato non si associa più. ⚠️ **Con R1** (l'app
  alla radice): la pagina diventa `/vault/` cambiando `APP_ENTRY`, la `base`
  di `apps/desktop/vite.vault.config.ts` e il blocco Caddy.
  **Controllo dopo il deploy**:
  ```sh
  curl -sI https://<istanza>/app/vault/ | grep -iE "content-security-policy|cross-origin-opener|cache-control"
  # una sola CSP, con default-src 'none' e trusted-types stubwise-vault-worker;
  # COOP noopener-allow-popups (NON same-origin: seconda revisione, I-1); no-store
  ```
  Poi, con la console aperta (nessuna violazione della CSP né dei Trusted
  Types), su un'istanza di prova: un full admin da `/app/vault/#/setup`
  attiva la cassaforte (il kit una volta, la passkey, la riconferma), crea la
  chiave, rigenera il kit e da `#/recover` usa il kit per confermare una
  persona in attesa; un'altra persona crea la propria chiave e da
  `#/passkeys` aggiunge una seconda passkey (due tocchi); dal Mac, «Pair
  this Mac» fino al ritorno all'app. Da disconnessi, `/app/vault/#/setup`
  porta al login e poi torna lì.
  In Chromium, `pnpm --filter @stubwise/desktop verify:vault-isolation` prova
  che uno script dell'app non governa la pagina a sé (aperta o seguita).
  **Rollback**: scendere caddy non lascia dati, ma è sicuro SOLO se nessun
  pacchetto per Mac nuovo (quello che apre `/app/vault/#/pair`) è già stato
  distribuito. Se lo è, scendendo quei Mac non si associano più finché non
  si risale (il caddy vecchio non ha `/app/vault/`): o si risale presto, o
  prima di scendere si ridistribuisce il pacchetto per Mac precedente (che
  apre `/vault-pair` del web vecchio, ancora lì).

- **«La cassaforte nella nuova app nel browser» (28 nov 2026)**: branch
  `feat/cassaforte-browser` (con dentro `feat/vault-session-tag`). Design
  `docs/plans/2026-11-27-cassaforte-browser-design.md`, tre revisioni di
  sicurezza più quella finale; le regole stanno in `docs/invariants/vault.md`
  («La cassaforte nella nuova app nel browser»). Rispetto a main:
  - **La nuova app (`/app`, bundle di caddy)**: la fase 1 della cassaforte
    nel browser. Sblocco con la passkey (PRF), Show, Copy, crea, cambia,
    condividi e togli, chi aspetta, conferma e rifiuta. Chiave, rete e
    crittografia stanno in un Dedicated Worker; nella pagina resta la sola
    cerimonia della passkey, con le primitive catturate e i prototipi
    congelati al boot. Tetti per sblocco: 15 minuti d'inattività, 60 dallo
    sblocco, 30 reveal, 10 condivisioni, 10 cambi password. Conferma,
    rifiuto e rimozione di un lettore vogliono un tocco nuovo della passkey.
    L'HTML della pagina passa da un solo modulo, con la sua politica dei
    Trusted Types. Il desktop (Electron) non cambia comportamento.
  - **Server**:
    - **`sessionTag` in `GET /api/auth/me`**: un'etichetta opaca della
      sessione del cookie, un HMAC dell'id della sessione con una
      sottochiave HKDF della chiave di cifratura (`info`
      `stubwise:session-tag:v1`), mai l'id. `null` per un PAT; campo
      additivo e opzionale. Il worker la confronta, e se cambia richiude.
    - **`config.reauth: "vault"` vuole SOLO uno sblocco recente** da una
      sessione del browser (`vaultUnlockedAt`): un login non basta più.
      Senza, **403 `vault_unlock_required`**, e il client deve sbloccare,
      non riconfermare; il web vecchio, su quel codice, apre il dialogo
      dello sblocco e ripete la richiesta. Restano su `vault` le rotte
      della chiave aperta: `keys`, `keys/:id/seals`, `recovery-key` e il
      sigillo di un Mac. Passano a `reauth: true` l'attivazione, il
      recupero col kit (`recovery/challenge`, `pending`, `confirm/:id`) e
      togliere un Mac (`DELETE /api/vault/device-seals/:id`, e da un full
      admin `DELETE /api/vault/users/:userId/device-seals/:id`), perché
      chi chiama può non avere una chiave da sbloccare, o è un passo della
      procedura d'incidente. Il PAT desktop non cambia.
    - **Rotta nuova `POST /api/vault/lock`**: azzera `vaultUnlockedAt`
      della sessione del cookie (204, idempotente; da un PAT nessun
      effetto). La chiama il worker a ogni chiusura, best-effort.
  - **Caddy**: su `/app` un secondo campo CSP, `require-trusted-types-for
    'script'; trusted-types stubwise-vault-worker stubwise-html;
    worker-src 'self'`; su tutto il sito 403 a ogni richiesta con
    `Service-Worker: script`.
  **Deploy**: ribuildare **`server`** e **`caddy`**; il worker non cambia.
  Nessuna migrazione, nessuna env, nessun `notification_kind` nuovo.
  **Ordine**: indifferente.
  - Server prima: il web vecchio riceve `vault_unlock_required` sulle rotte
    della chiave e, finché non arriva il caddy nuovo, mostra un errore al
    posto del dialogo, per i minuti del deploy.
  - Caddy prima: la nuova app trova un server senza `sessionTag` (il worker
    lo tratta come «nessuna etichetta», confronta solo l'utente) e senza
    `/api/vault/lock` (best-effort, un 404 non conta).
  **Controllo dopo il deploy**:
  ```sh
  curl -sI https://<istanza>/app/ | grep -i trusted-types
  curl -s -o /dev/null -w "%{http_code}\n" -H "Service-Worker: script" https://<istanza>/app/   # 403
  curl -s -o /dev/null -w "%{http_code}\n" https://<istanza>/app/                                # 200
  ```
  In `/app`, con la console aperta: nessuna violazione della CSP né dei
  Trusted Types su posta (l'originale di un'email con «Show images»), uno
  schizzo in una doc di prodotto, la stampa, il QR della configurazione del
  TOTP e un incolla HTML in una doc di prodotto. Poi la cassaforte: apri,
  Show, crea, condividi e conferma; la conferma chiede la passkey anche a
  cassaforte aperta. Nel web vecchio, subito dopo un login e senza
  sbloccare, un'azione che scrive un sigillo deve aprire «Sblocca la
  cassaforte».
  **Rollback**: sicuro, server e caddy in qualunque ordine: nessun dato
  nuovo, e i client vecchi non leggono `sessionTag` né chiamano `/lock`.
  Scendendo, un login fresco torna ad aprire le rotte della chiave per 10
  minuti, e togliere un Mac dal browser torna a volere lo sblocco.

- **«Nuova app: impostazioni di progetto, polso, design e piano» (27 nov
  2026)**: branch `feat/impostazioni-progetto`, ritiro del web vecchio
  (inventario `docs/plans/2026-11-27-ritiro-web-inventario.md`). Nella nuova
  app (`/app` e desktop): Settings → General, AI e Usage del progetto; le
  proposte del polso in Home → Decide; Remove design / Remove plan su task e
  richieste, con le sezioni Design e Plan sulla task; i Mac di un'altra
  persona per il full admin; lo zip dei Docs e il `graph.json` veri.
  **Cambi di comportamento del server**:
  - con un design attivo (`tickets.origin_content` non null), la modifica
    della descrizione va su `origin_content` e non più sul corpo:
    `PATCH /api/tasks/:id` (descrizione) e `PATCH /api/tickets/:id` (corpo,
    anche dall'MCP `tickets.update`). Il design resta, e «Remove design»
    riporta il testo modificato. Prima una modifica riscriveva il design. La
    regola sta in `descriptionUpdate` (`apps/server/src/services/tickets.ts`);
  - `GET /api/ai-usage/summary` accetta `projectId`: i soli consumi di quel
    progetto, nello scope di chi guarda (`usage.view` o
    `project.usage.view`), 404 per un progetto fuori scope o invisibile
    (R-G5). Contro un server di prima l'app se ne accorge e chiede di
    aggiornarlo.
  **Deploy**: nessuna migrazione, nessuna env, nessun `notification_kind`
  nuovo. Ribuildare **`server`** e **`caddy`**; il worker non cambia.
  **Rollback**: sicuro, server e caddy insieme. Scendendo, la descrizione di
  un ticket con un design attivo torna a scrivere il corpo (cioè il design),
  come prima; i testi già salvati su `origin_content` restano e «Remove
  design» li riporta.

- **«Le immagini delle email passano dal nostro server» (28 nov 2026)**:
  branch `feat/proxy-immagini-posta`, design
  `docs/plans/2026-11-28-proxy-immagini-posta-design.md`. Nella nuova app (nel
  browser e sul Mac) «Show images» funziona: le immagini remote si chiedono
  al server per posizione (`GET /api/me/mail/:source/:id/images/:n`), che le
  scarica col modulo `apps/server/src/mail-images/` (difese SSRF, solo
  raster, mai SVG, 5 MB, 8 s, UA generico; DNS con c-ares, al più 8
  richieste esterne e 4 per persona) e le restituisce coi suoi header
  (`no-store`).
  `/original` numera le immagini (`data-image`). La CSP del frame si stringe
  (`img-src data:` sempre), quella di `/app` e del Mac non cambia. Il web
  vecchio resta com'è (carica dal mittente) fino al ritiro; sulle descrizioni
  del calendario il bottone sparisce.
  **Ordine**: prima `server` (healthy), poi `caddy`. L'app Mac si
  ricostruisce a mano. Nessuna migrazione né env.
  **Controllo dopo il deploy**: aprire nella nuova app un'email con
  immagini, «Show original», «Show images». Le immagini compaiono, e nella
  scheda Network partono solo richieste a `/api/me/mail/…/images/n`, nessuna
  verso il mittente.
  **Rollback**: sicuro. Un renderer nuovo con un server vecchio non trova
  `data-image`, e le immagini restano spente come prima; un renderer vecchio
  ignora l'attributo.

- **«I link portano alla nuova app» (27 nov 2026)**: rami
  `feat/link-nuova-app` e `feat/link-go-routes`, che si appoggia al primo.
  Primo passo del ritiro del web vecchio; il design è
  `docs/plans/2026-11-27-link-nuova-app-design.md`. I link che server,
  worker, notifiche e MCP scrivono nascono da un posto solo
  (`packages/shared/src/app-links.ts`) e portano alla nuova app (`/app/#/…`):
  card, email, push, DM, webhook in uscita, risposte di SDK e MCP.
  - Il consenso Google avviato dalla nuova app nel browser
    (`client: "web"`) torna a `/app/#/preferences/account`; quello del web
    vecchio resta su `/settings/account`.
  - Ci sono i rimandi `GET /go/…`, che dagli id dei link già spediti
    portano alla nuova app.
  - Campi additivi: `appPath` su ticket e voce di backlog, `ticketAppPath`,
    `resultItemAppPath`; `serverId` negli eventi del monitor.
  **Cosa ribuildare**: `server`, `worker` e `caddy`: il `Caddyfile` proxa
  `/go/*`, e le regole del ritiro sono scritte ma commentate. Nessuna
  migrazione, nessuna env. L'MCP esce col suo changeset (patch).
  **Ordine**: `server`, poi `worker`, poi `caddy`. Niente riavvii del worker
  con lavoro dell'agente in corso.
  **Controllo dopo il deploy**: una card nuova (un piano da approvare, un
  avviso di sicurezza) apre la nuova app dal DM o dall'email. Un percorso
  vecchio passato a mano dai rimandi, con la sessione, porta all'oggetto:
  `/go/tickets/<id>`. Senza sessione porta all'ingresso dell'app.
  **Rollback**: sicuro, server, worker e caddy insieme.
  - I link già scritti nei jsonb restano quelli della nuova app, che
    continua a esistere.
  - Le card `monitor.*` nuove, col server vecchio, perdono il codice del
    server (l'inbox vecchia lo cerca nell'URL del web vecchio) e si aprono
    nel web come prima.
  - Il server vecchio ignora `client: "web"` e rimanda a
    `/settings/account`.
  **Al ritiro**: togliere i `#` del blocco «Ritiro del web vecchio» del
  `Caddyfile` (validato anche acceso) e mandare il resto del web vecchio
  alla nuova app.

- **«I repository nella nuova app» (27 nov 2026)**: branch
  `feat/repository-nuova-app`, ritiro del web vecchio (inventario §1.3).
  Progetto → Settings → Repositories nella build app non è più ridotta al
  blocco Releases: elenco, creazione guidata sugli account git (rami del
  repository scelto, verifica dell'accesso), pagina del repository, webhook
  git e file d'ambiente, sulle rotte che già usa il web vecchio
  (`apps/desktop/src/renderer/data/backend/real/projectRepositories.ts`). Il
  segreto del webhook e i valori delle variabili non passano dall'adattatore.
  Le scritture dei file d'ambiente con riconferma passano da `useReauth`.
  Server, cambi additivi: `GET /api/repositories/:id/env-files` dà
  `setAt` per variabile; l'import dà anche `replaced` e `skipped` (righe
  saltate, per sintassi o per chiave), con il nuovo `onSkip` di
  `parseDotenv` (`packages/shared`). L'api-client ha i metodi nuovi
  (`repositories.create`/`update`/`configureWebhook`/env-files,
  `gitAccounts.repositories`/`branches`/`validateRepo`). Regola allineata
  al server: scegliere un account git vuole `git_accounts.manage`, anche
  nel prototipo (shape `project-repositories.md`, correzione del 27 nov).
  **Ordine**: `server`, poi `caddy`. Nessuna migrazione, nessuna env.
  **Controllo dopo il deploy**: da `/app`, in un progetto, aggiungere un
  repository (account, repository, ramo, verifica, Create), poi aprirlo e
  importare un `.env` nell'ambiente test. L'esito dice quante variabili
  sono nuove, sostituite e saltate, e nessun valore ricompare.
  Dopo la revisione: la creazione non rifiuta più dopo il 201 (un ramo di
  rilascio che non si salva è un avviso, mai un doppione al Retry); la
  verifica accetta sempre il ramo predefinito e non rifiuta un ramo con un
  elenco al tetto (~200); gli avvisi del server (`warnings` di POST/PATCH)
  e il messaggio della piattaforma (verifica, webhook) si mostrano.
  **Rollback**: `caddy` scende da solo senza danni (torna la sezione
  ridotta). Il `server` può scendere SENZA il caddy: senza `setAt` la riga
  della variabile non mostra la data (prima della revisione la sezione dei
  file d'ambiente saltava), e senza `replaced`/`skipped` l'esito dell'import
  conta tutto come nuovo, nessuna riga saltata.

- **«Stati senza enum», R0 del ritiro del web vecchio (28 nov 2026)**: ramo
  `feat/stati-senza-enum`, blocco T del piano
  `docs/plans/2026-11-28-ritiro-web-vecchio-piano.md`. Nessuno legge o
  scrive più la colonna enum `tickets.status`: gli scrittori danno un RUOLO
  con `roleUpdate` (`status_id` dalla regola di 0108,
  `stubwise_status_for_legacy`), i lettori usano lo status DERIVATO
  (`ticketStatusSql`, `stubwise_ticket_status(status_id, triaged_at)`), e il
  `PATCH /api/tickets/:id` traduce lo `status` ricevuto in un ruolo. Le
  risposte dell'API hanno ancora `status`, derivato. La colonna resta nel DB,
  tenuta dal trigger `tickets_status_sync`, per un rollback e per R3.
  - **Migrazione `0240_tickets_triaged_at`** (additiva): `tickets.triaged_at`,
    la funzione `stubwise_ticket_status` e il trigger `tickets_triaged_reset`.
    «Smistato» non è uno stato del progetto: vive in `triaged_at`, che il
    trigger azzera quando il ticket esce dalla famiglia todo (rientrando in
    todo è `open`). Il backfill mette `triaged_at = updated_at` sui ticket
    oggi `triaged`. Il trigger riallinea l'enum al derivato quando cambia
    `triaged_at`, così per uno scrittore nuovo la colonna resta quella di
    prima. E tiene allineato uno scrittore VECCHIO, che scrive l'enum senza
    toccare `triaged_at` (il worker nella finestra fra i due rebuild, o un
    rollback del server): `triaged` mette il segno, `open` lo toglie, anche
    all'INSERT. Uno spostamento fra due stati todo che non dice `triaged_at`
    toglie il segno, come faceva lo scrittore vecchio.
  - **L'eccezione voluta, l'unica del test d'accordo**
    (`packages/db/src/ticket-status.test.ts`): una task in «In review» a cui
    la pipeline dà `in_progress` (un fix rilanciato) resta in «In review»
    come prima, ma lo status mostrato (app, mobile, MCP) ora è `in_review`.
    Prima era `in_progress`, perché l'enum restava quello scritto, in
    contraddizione con la board. Di conseguenza in quel caso non nasce più
    un evento `status_changed`: gli eventi degli scrittori di sistema dicono
    lo stato RAGGIUNTO, non il ruolo chiesto.
  - **Stati personalizzati: vale lo stato RAGGIUNTO** (decisione della
    revisione, 28 nov 2026). In un progetto senza uno stato con ruolo
    `in_review`, o con un solo stato chiuso, il ruolo chiesto e lo stato
    raggiunto divergono: `in_review` finisce nell'unico active e lo status è
    `in_progress`, `closed` finisce nello stato `done` e lo status è `done`.
    Prima l'enum diceva il ruolo chiesto, in contraddizione con la board. Il
    test d'accordo lo prova anche su un insieme di stati personalizzati (due
    todo, un active, un closed).
  - **Il webhook della PR chiusa senza merge non guarda più lo status**
    (conseguenza della decisione sopra): riapre il ticket se sta in uno stato
    active e ha una PR aperta (il job `pr_opened`, la riga del repository
    con la PR aperta, o quella che l'evento stesso ha appena chiuso),
    `awaitingPr` in `routes/webhooks.ts`. Prima chiedeva
    lo status `in_review`, che nei progetti senza quello stato non c'è mai:
    lì la PR chiusa lasciava il ticket fermo e il job `pr_opened`. Cambia
    anche nei progetti di default, ai bordi: un ticket `in_review` senza job
    `pr_opened` né riga aperta non si riapre più; uno spostato a mano in
    «In progress» con la PR ancora aperta sì. E un fix rilanciato su una task
    in review, con la PR vecchia chiusa a metà run, ora riapre la task (prima
    l'enum diceva `in_progress` e il webhook non faceva nulla): il fix, a
    fine run, la riporta in review con la PR nuova.
  - **La guardia**: `status` non è più nello schema drizzle di `tickets`,
    quindi il compilatore trova ogni uso. L'SQL grezzo lo copre
    `packages/db/src/ticket-status-guard.test.ts` (sorgenti e script di
    server e worker, notifiche, db, mcp): ogni `status` nudo in un template
    che nomina `tickets`, o in un `sql.raw`. Gli usi dichiarati sono il
    riallineamento dell'enum quando uno stato cambia famiglia
    (`routes/project-statuses.ts`), che va via con R3, e il testo del prompt
    di triage, che non è SQL.
  - **I filtri per status** (`?status=`, gli elenchi del polso, la posta, gli
    script di backfill) non chiamano la funzione riga per riga: `ticketRoleIn`
    / `ticketRoleNotIn` scrivono `status_id IN (gli stati di quei ruoli)`, più
    la condizione su `triaged_at` quando serve distinguere `open` da
    `triaged`, così usano gli indici su `status_id`. L'indice
    `tickets_project_id_status_idx` resta finché resta la colonna.
  **Cosa ribuildare e in che ordine**: prima **`server`** (healthy e
  migrazione applicata), POI **`worker`**: il worker nomina `triaged_at` e
  `stubwise_ticket_status`. Nessuna env, nessun passo manuale. Niente
  riavvii del worker con lavoro dell'agente in corso.
  **Controllo dopo il deploy**: `select count(*) from tickets where status
  <> stubwise_ticket_status(status_id, triaged_at);` dà le sole task che
  l'enum vecchio lasciava incoerenti (il caso «In review» sopra), e non
  cresce coi ticket nuovi.
  **Rollback**: sicuro scendere d'immagine su server e worker insieme. La
  colonna enum è rimasta coerente e il trigger vecchio la tiene. La 0240 non
  si toglie: `triaged_at` e il trigger restano, e tengono «smistato»
  allineato a quello che lo scrittore vecchio scrive nell'enum, quindi
  rimontando il server nuovo lo status derivato è quello giusto. Dopo un
  rollback i ticket smistati nel frattempo hanno l'enum `triaged`, come
  prima.
  ⚠️ La migrazione è la **0240** perché la **0239** è delle workspace
  (#141), che entra prima. Se l'ordine si invertisse, rinumera chi entra per
  secondo.
- **«Il taglio del web vecchio, R1» (28 nov 2026)**: ramo `feat/taglio-r1`,
  piano `docs/plans/2026-11-28-ritiro-web-vecchio-piano.md` §1.1 (R1) e §2.
  ⚠️ **NON si mergia finché i prerequisiti non sono chiusi**: la suite E2E
  della nuova app verde in CI contro la radice (D3), il blocco P (plugin e
  tool MCP sulle rotte dell'app), R0 stabile. La fase 2 della cassaforte nel
  browser è già in main (la pagina a sé): R1 la sposta da `/app/vault/` a
  `/vault/`.
  Cosa cambia:
  - **Caddy**: la nuova app alla RADICE (`/srv/app`, CSP stretta, COOP,
    `index.html` `no-store`). `/app` e `/app/*` sono un 308 alla radice PER
    SEMPRE (il browser tiene il frammento dei link già spediti, `/app/#/…`,
    e del login dei Mac installati). Il blocco «Ritiro del web vecchio» è
    acceso: i percorsi con un id (`/tickets/*`, `/backlog*`, `/projects/*`,
    `/docs/*`, `/monitor/servers/*`, `/agents/job/*`) vanno ai rimandi
    `/go/…`, `/settings/security|account|notifications` e `/inbox` alle
    pagine dell'app. `@graphHtml`, `/api`, `/go`, `/widget.js`,
    `/widget/*`, `/monitor/ingest|config` e `/guide` invariati. Il web
    vecchio non si builda né si serve più (`Dockerfile.caddy`, stage
    `static-build`).
  - **La pagina a sé della cassaforte** passa da `/app/vault/` a `/vault/`
    (`handle_path /vault/*`, PRIMA del fallback dell'app: la SUA CSP sola,
    COOP `noopener-allow-popups`, `vault.html` `no-store`; build con `base`
    da `APP_ENTRY`). Il vecchio `/app/vault/#/…` lo porta a destinazione il
    308 di `/app/*`; i Mac di prima della fase 2, che aprono
    `/vault-pair?state=…`, vanno con un 302 a `/vault/#/pair?state=…`.
    `scripts/caddy-csp.mjs` vuole `--app` e `--vault` (il `--web` non c'è più).
  - **I link nuovi sono `/#/…`** (`APP_ENTRY = "/"`): card, email, push,
    webhook in uscita, MCP, i rimandi `/go`. Il link di reset della password
    (`url` di `POST /api/users/:id/password-reset`) è quello dell'app, e il
    ritorno di Google senza `client` va a Preferenze → Account dell'app.
  - **Risposte**: `webHref` non c'è più in `GET /api/tasks/:id/work`, nelle
    richieste (`/api/requests/to-convert`, l'elenco del progetto) e nelle
    decisioni di Claude (`/api/me/claude-decisions`).
  - **Il Mac**: il login apre `<istanza>/#/desktop-login`.
  - **`apps/web` cancellato**, con il job E2E del web vecchio, il suo gruppo
    nel piano della CI e la voce nei changeset. `design-tokens.ts` è la
    fonte dei colori (D9). La guida ha un banner che dice che descrive
    ancora il web vecchio (D6), finché non è riscritta.
  Nessuna migrazione, nessuna env.
  **Prima del deploy**: TENERE le immagini di adesso, perché il codice del
  web vecchio non è più nel repo e il caddy di prima non si ricostruisce:
  ```sh
  docker tag stubwise-caddy:latest stubwise-caddy:pre-r1
  docker tag stubwise-server:latest stubwise-server:pre-r1
  docker tag stubwise-worker:latest stubwise-worker:pre-r1
  ```
  **Cosa ribuildare e in che ordine**: `server` e `caddy` nello stesso
  deploy, poi `worker` (scrive anche lui i link delle card; finché è quello
  di prima scrive `/app/#/…`, che il redirect porta a destinazione). In
  nessuno dei due ordini fra server e caddy c'è una finestra rotta: col
  caddy prima i link restano `/app/#/…` e passano dal redirect; col server
  prima il caddy vecchio serve il web vecchio alla radice, e un link `/#/…`
  apre la sua Home per qualche minuto, mai un errore. Niente riavvii del
  worker con lavoro dell'agente in corso. **Il Mac installato smette di
  funzionare dal deploy di R1 fino all'installazione nuova, ed è accettato**
  (decisione del maintainer, 28 nov 2026): quello di prima legge `webHref`
  come obbligatorio nel lavoro di Claude di una task, nelle richieste e nelle
  decisioni, e col server nuovo quelle letture falliscono (il suo login invece
  funziona, via `/app/#/desktop-login`). Il pacchetto nuovo, FIRMATO, lo
  costruisce il maintainer UNA volta, dallo stato finale dopo R3 (non dopo
  R1): fino ad allora si usa l'app nel browser.
  **Controllo dopo il deploy**:
  ```sh
  curl -sI https://<istanza>/ | grep -iE 'content-security-policy|cross-origin-opener|cache-control'
  curl -sI https://<istanza>/app/ | grep -iE '^HTTP|location'           # 308, Location: /
  curl -sI https://<istanza>/app/assets/x.js | grep -i location         # /assets/x.js
  curl -sI https://<istanza>/settings/security | grep -i location       # /#/preferences/security
  curl -sI https://<istanza>/widget.js | grep -ci content-security-policy   # 0
  curl -sI https://<istanza>/vault/ | grep -iE 'content-security-policy|cross-origin-opener|cache-control'   # UNA CSP (la sua), COOP noopener-allow-popups, no-store
  curl -sI https://<istanza>/app/vault/ | grep -iE '^HTTP|location'     # 308, Location: /vault/
  curl -sI 'https://<istanza>/vault-pair?state=x' | grep -i location    # /vault/#/pair?state=x
  ```
  E in locale, sul bundle che va in produzione:
  `pnpm --filter @stubwise/desktop verify:vault-isolation`.
  Nel browser: un link vecchio (`/app/#/p/<CODICE>/tasks?task=<CODICE-n>`)
  e uno del web vecchio (`/tickets/<id>`) aprono la task nell'app; `/guide`
  mostra il banner; dal Mac nuovo il login dal browser riapre l'app.
  **Rollback**: le immagini `pre-r1` di `caddy` e `server` (e del `worker`
  se è già salito), insieme:
  ```sh
  docker tag stubwise-caddy:pre-r1 stubwise-caddy:latest
  docker tag stubwise-server:pre-r1 stubwise-server:latest
  docker compose up -d --no-build server caddy
  ```
  Il web vecchio torna alla radice e la nuova app su `/app`. Durante il
  rollback un link `/#/…` scritto dopo R1 apre la Home del web vecchio
  invece della pagina: un degrado, non un errore, che dura finché non si
  risale. Il Mac nuovo, col caddy di prima, apre `/#/desktop-login` sul web
  vecchio e non riesce a fare il login: si usa il browser, o il Mac di
  prima, finché non si risale. **Durante il rollback non funziona nemmeno
  l'associazione di un Mac nuovo alla cassaforte**: apre `/vault/#/pair`,
  che il caddy di prima non serve (la pagina a sé lì è su `/app/vault/`).
  Il pacchetto per Mac nuovo arriva comunque solo dopo R3 (vedi sopra). R2 (la pulizia del server) parte solo
  quando R1 è stabile, perché le rotte del web servono a un rollback.
- **«Il taglio del web vecchio, R2» (28 nov 2026)**: ramo `feat/taglio-r2`
  (sopra `feat/taglio-r1`), piano
  `docs/plans/2026-11-28-ritiro-web-vecchio-piano.md` §1.1 (R2) e §3. Solo
  codice: **nessuna migrazione, nessuna env nuova**. Slack non ha env: le
  credenziali (signing secret e bot token) stanno cifrate in
  `instance_settings`, e da R2 nessuno le legge più (le colonne vanno via
  con R3b, la 0247).
  **Passo per il maintainer, dopo il deploy**: nell'app Slack del
  workspace spegnere lo slash command `/stubwise`, l'interactivity e la
  scorciatoia di messaggio (o disinstallare l'app). Le loro richieste ora
  rispondono 404, e Slack mostrerebbe un errore a chi li usa.
  **Cosa si toglie** (le rotte che l'app non chiama, D4):
  - le 17 del web vecchio senza chiamanti (primo gruppo);
  - **Slack**: `/api/slack/*`, `PUT/DELETE /api/users/:id/slack`,
    `GET /api/slack/workspace-users`; il worker non manda più DM né
    riscrive i DM (`slack_dm`, `slack_update`), e `publish` non li accoda
    più. Le consegne `slack_*` rimaste in coda il poller le chiude come
    `skipped`, `channel_not_implemented`;
  - il gruppo (e): `/api/saved-views`, `/api/settings/mail-admission`,
    `/api/settings/notifications` (e `…/test`), `…/email-routes`,
    `…/email-labels`, `POST …/briefs/generate`, `POST/DELETE …/adoption`
    (le PR già adottate restano, con correzioni e vista),
    `GET /api/auth/invites` (invito e revoca restano);
  - le 9 della sola mobile: `POST /api/auth/mobile-login`,
    `PUT /api/me/devices`, `POST /api/me/devices/delete`,
    `GET /api/me/mail/:source/:id`, `GET /api/me/mail/rejections`,
    `GET /api/projects/:projectId/docs/highlights`,
    `GET /api/search/docs-semantic`, `GET /api/tickets/:id/history`,
    `GET /api/tickets/:id/questions`.
  **Il catalogo MCP si restringe, ed è voluto (D4)**: con le rotte
  spariscono le azioni `savedViews.*`, quelle di Slack e del gruppo (e), e
  `mail.message`, `mail.rejections`, `docs.projectHighlights`,
  `docs.semanticSearch`, `tickets.history`, `tickets.questions`,
  `me.unregisterDevice`. Non si toccano: le 12 rotte dei tool dedicati
  dell'MCP (D10: restano, dichiarate `config.mcp.owner: "mcp"`, #151), le 2
  dei Docs di prodotto e la cassaforte. Lo script delle rotte
  (`apps/server/scripts/route-callers.ts`) su R2 dà 12 «dell'MCP» e 2 senza
  chiamanti (i Docs di prodotto), e conta il worker fra i chiamanti.
  **Effetto noto, deciso col gruppo (e)**: il worker legge ancora le
  regole di posta dei progetti (`project_email_routes`,
  `apps/worker/src/google/poller.ts`) e i filtri dell'ammissione della
  posta (`instance_settings.email_admission_deny_*`). Le regole già salvate
  continuano a valere, ma le rotte per vederle e cambiarle sono tolte: nella
  nuova app non le vede né le cambia nessuno. Per cambiarle serve SQL.
  **Resta `GET /api/projects/pulse`**: la legge la chat del worker (le
  letture del polso), oltre alla mobile.
  **I campi Slack nelle risposte restano, inerti, fino a R3**
  (`slackUserId`, `slackDm` delle preferenze, i flag `slack*Set`
  dell'istanza): li legge l'app mobile, e toglierli dagli schemi condivisi
  la farebbe smettere di compilare. Le richieste non li accettano più e
  nessuno li scrive; vanno via con le colonne in R3.
  **Effetto sulla mobile (D5, accettato)**: niente login (`mobile-login`
  non c'è più), niente registrazioni push nuove; le sezioni che leggevano
  le rotte tolte (Slack, storia e domande del ticket, highlights,
  ricerca semantica, scarti della posta) danno errore. Le push ai telefoni
  già registrati continuano, e reset e cambio della password revocano
  ancora i PAT `mobile` già emessi.
  **Prima del deploy**: tenere le immagini di adesso (R1 stabile):
  ```sh
  docker tag stubwise-server:latest stubwise-server:pre-r2
  docker tag stubwise-worker:latest stubwise-worker:pre-r2
  ```
  **Cosa ribuildare e in che ordine**: `server`, poi `worker` (senza lavoro
  dell'agente in corso, vedi «Worker fail-on-restart»). `caddy` no: il
  renderer non cambia. Fra i due non c'è una finestra rotta: il worker di
  prima con il server nuovo manda ancora i DM Slack per qualche minuto, il
  worker nuovo chiude le consegne Slack che trova.
  **Controllo dopo il deploy**:
  ```sh
  curl -s -o /dev/null -w '%{http_code}\n' https://<istanza>/api/tickets/00000000-0000-0000-0000-000000000000/history   # 404 (rotta inesistente), non 401
  curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<istanza>/api/auth/mobile-login                              # 404
  ```
  ```sql
  -- nessuna consegna Slack ancora in coda
  select channel, status, count(*) from notification_deliveries
   where channel like 'slack%' and status = 'pending' group by 1, 2;
  ```
  Dall'app: il polso dei progetti e la chat che lo legge rispondono; da
  Claude Code, `find_actions` non elenca più `tickets.history`.
  **Rollback**: le immagini `pre-r2` di `server` e `worker`, insieme:
  ```sh
  docker tag stubwise-server:pre-r2 stubwise-server:latest
  docker tag stubwise-worker:pre-r2 stubwise-worker:latest
  docker compose up -d --no-build server worker
  ```
  Sicuro: R2 non tocca dati né schema. Le consegne Slack chiuse `skipped`
  durante R2 restano chiuse (i DM di quel periodo non partono), e le
  scelte fatte nel frattempo (inviti, preferenze) valgono anche per il
  codice di prima. R3 (le colonne) parte solo con R2 stabile, perché dopo
  R3 si scende al massimo a R2.
- **«Il taglio del web vecchio, R3»: le migrazioni (28 nov 2026)**: UN
  rilascio e UNA PR, ramo `feat/taglio-r3-pulizia` (sopra `feat/taglio-r2`,
  con dentro `feat/taglio-r3-stati` di 79). Piano
  `docs/plans/2026-11-28-ritiro-web-vecchio-piano.md` §1.1 («R3»), §1.2 e §3;
  le regole in `docs/invariants/tasks.md` («L'enum non c'è più»). Il passo
  finale, i DROP delle colonne Slack, è **R3b** (la 0247, col suo ramo
  `feat/taglio-r3b` e la sua voce), lo stesso
  giorno ma DOPO la verifica di R3 in produzione: così R3 si può ancora
  annullare scendendo a R2.
  - **Migrazione `0245_tickets_senza_enum`** (DISTRUTTIVA): via i trigger
    `tickets_status_sync` e `tickets_triaged_reset` e le loro funzioni, via
    la colonna `tickets.status` (e con lei l'indice
    `tickets_project_id_status_idx`), `project_statuses.legacy_status` da
    enum a `text` con un CHECK sui sei valori di prima, le funzioni
    `stubwise_legacy_family`, `stubwise_status_for_legacy` e
    `stubwise_ticket_status` ricreate con `text`, il trigger nuovo
    `tickets_state` (INSERT senza stato → il primo todo; cambio di progetto →
    lo stato dal ruolo dello stato di prima; `closed_at` dalla famiglia; il
    segno dello smistamento solo in todo), e infine `DROP TYPE
    ticket_status`. Ogni DROP in uno statement a sé, nessun `ADD VALUE`. I
    dati dei ticket non si muovono (stato, `closed_at`, `triaged_at`, status
    derivato: il test lo prova riga per riga).
  - **Server**: l'ultimo scrittore dichiarato dell'enum (il riallineamento
    in `routes/project-statuses.ts` quando uno stato cambia famiglia) non
    scrive più la colonna; tiene `closed_at` e `triaged_at` delle task di uno
    stato che cambia famiglia. La guardia sul sorgente dell'SQL grezzo
    diventa «la colonna non esiste» (un lettore o uno scrittore nuovo fallisce
    con 42703); resta quella sulle scritture drizzle con una chiave `status`.
  - **Migrazione `0246_slack_saved_views_inviti`** (distruttiva per i dati
    che toglie, non per lo schema che R2 legge):
    - via le consegne `slack_dm`/`slack_update` (da R2 il poller le chiudeva
      `skipped`, nessuno le legge);
    - `DROP TABLE saved_views` (le viste salvate del web vecchio; R2 dichiara
      la tabella ma non la interroga);
    - **il token degli inviti come hash**, calcolato sul posto:
      `encode(sha256(convert_to(token, 'UTF8')), 'hex')` su `invites.token`
      e sulle due tabelle figlie (`invite_projects`, `invite_workspaces`),
      togliendo e rimettendo identiche le loro chiavi esterne. I link già
      spediti funzionano ancora: il server ora cerca l'hash del token che
      riceve (`apps/server/src/services/invite-token.ts`), e il token in
      chiaro esiste solo nella risposta che crea l'invito.
    Le colonne Slack ed `external_ref` RESTANO (le toglie la 0247): il codice
    di R2 le nomina, a ogni richiesta autenticata.
  - **Codice**: niente più Slack nelle risposte e negli schemi (il campo
    `slackUserId` della sessione e degli utenti, `slackDm`/`slackLinked`
    delle preferenze di notifica, i flag `slack*` dell'istanza); un body con
    `slackDm` ora è un 400 (lo schema è `strict`). L'avatar è solo la foto
    caricata (`/api/users/:id/avatar`), mai più quello di Slack. Il
    riallineamento degli stati che cambiano famiglia non scrive più la
    colonna enum (79).
  ⚠️ **Il journal**: 0245 e 0246 viaggiano insieme, nell'ordine di numero e
  di `when` (drizzle applica per `when`, e una migrazione con un `when` più
  piccolo arrivata dopo si salterebbe in silenzio). `migration-0245.test.ts`
  («il journal delle migrazioni») controlla l'ordine su tutto il journal, e
  che il journal elenchi esattamente i file `.sql` della cartella.
  ⚠️ **Condizioni**: in produzione c'è già R2, e con lui
  `fix/ruoli-senza-cast-enum` (#149, i frammenti dei ruoli senza il cast al
  tipo `ticket_status`): senza, un'immagine di prima sul DB di dopo fallisce
  a ogni scrittura di un ruolo, e il rollback a R2 non regge. Le «due
  settimane dopo R2» di D8 non valgono più: il maintainer ha deciso di
  rilasciare R1, R2 e R3 lo stesso giorno, col backup prima di R3.
  **Chi si rompe, accettato**:
  - **l'app mobile** (D5): legge `slackUserId` e le preferenze di prima, e
    il parse fallisce;
  - **il Mac installato smette di funzionare dal deploy di R3** (se non si
    era già fermato con R1) **fino all'installazione nuova**: il suo parse
    di `/api/auth/me` pretende `slackUserId`. Il pacchetto FIRMATO lo
    costruisce il maintainer una volta, da questo stato finale;
  - una scheda del browser aperta col JS di prima, fino al ricaricamento
    (l'`index.html` non va in cache: basta un reload).
  **Deploy**:
  1. **backup del DB prima** (la 0245 toglie una colonna e un tipo, la 0246
     cancella righe e una tabella e riscrive i token degli inviti);
  2. `server` (applica 0245 e 0246 all'avvio), healthy e migrazioni
     applicate;
  3. `worker` (senza lavoro dell'agente in corso) e `caddy`, nello stesso
     giro: il renderer nuovo legge la sessione senza `slackUserId`. Fra
     server e caddy, una scheda aperta può dare errore sulla sessione per
     qualche minuto.
  Nessuna env, nessun `notification_kind` nuovo.
  **Controllo dopo il deploy**:
```sql
  select count(*) from information_schema.columns where table_name = 'tickets' and column_name = 'status';  -- 0
  select count(*) from pg_type where typname = 'ticket_status';                                            -- 0
  select tgname from pg_trigger where tgrelid = 'tickets'::regclass and not tgisinternal and tgname like 'tickets_st%';  -- tickets_state
  ```
  ```sql
  select count(*) from information_schema.tables where table_name = 'saved_views';   -- 0
  select count(*) from notification_deliveries where channel::text like 'slack%';    -- 0
  select count(*) from invites where token !~ '^[0-9a-f]{64}$';                       -- 0 (tutti hash)
  ```
  Poi, nella nuova app: una task che si chiude e si riapre (la data di
  chiusura), una spostata di progetto, uno stato che cambia famiglia in
  Impostazioni → Stati; un invito nuovo aperto dal suo link fino alla
  registrazione, e un invito spedito PRIMA del deploy che si apre ancora.
  **Rollback**: si scende **AL MASSIMO a R2**, sull'immagine R2 (che ha già
  #149). È sicuro per lo schema: R2 non legge l'enum né `saved_views`, e le
  colonne Slack ci sono ancora. Due limiti, accettati:
  - gli **inviti in sospeso non si aprono** finché si resta su R2 (R2 li
    cerca col token in chiaro, nel DB c'è l'hash); un invito creato durante
    il rollback funziona su R2, ma tornando su R3 non si apre più (R3 cerca
    l'hash di un token salvato in chiaro): va rifatto;
  - i DM Slack di prima non ci sono più (le righe le ha tolte la 0246), ma
    da R2 non partivano comunque.
  Per tornare sotto R2 serve il backup fatto prima di R3, coi dati di dopo
  persi.

- **«Il taglio del web vecchio, R3b»: le colonne Slack (28 nov 2026)**: ramo
  `feat/taglio-r3b` (sopra `feat/taglio-r3-pulizia`), una PR a sé. Piano
  `docs/plans/2026-11-28-ritiro-web-vecchio-piano.md` §1.1 e §3. Si
  rilascia lo stesso giorno di R3, **DOPO** la verifica di R3 in produzione
  (il controllo della voce di R3 tutto verde, e un giro della nuova app).
  - **Migrazione `0247_slack_colonne`** (DISTRUTTIVA): via
    `users.slack_user_id` (col suo unique), `users.slack_avatar_url`,
    `users.notify_slack_dm`, `invites.slack_user_id`,
    `invites.slack_avatar_url`, `instance_settings.slack_signing_secret_encrypted`
    e `slack_bot_token_encrypted` (le credenziali Slack cifrate, che da R2
    nessuno legge), `notification_deliveries.external_ref`; le consegne
    Slack eventualmente rimaste; e l'enum `delivery_channel` RICREATO con i
    soli `webhook` e `push` (il tipo vecchio rinominato, il nuovo col nome di
    sempre, la colonna convertita per testo, i due CHECK della forma tolti e
    rimessi identici, il tipo vecchio tolto). Nessun `ADD VALUE`.
  - **Codice**: solo lo schema TypeScript dell'enum e i test che nominavano
    i canali Slack. Server e worker di R3 non nominano nessuna delle colonne
    tolte, quindi R3b è la sola migrazione: basta che il server la applichi.
  **Prima del deploy**: un **backup del DB nuovo**, fatto dopo R3 (quello di
  prima di R3 non ha i dati di R3). Tenere le immagini di R3:
  ```sh
  docker tag stubwise-server:latest stubwise-server:r3
  docker tag stubwise-worker:latest stubwise-worker:r3
  ```
  **Deploy**: `server` (applica la 0247 all'avvio), healthy e migrazione
  applicata, poi `worker` (senza lavoro dell'agente in corso). `caddy` no: il
  renderer non cambia.
  **Controllo dopo il deploy**:
  ```sql
  select table_name, column_name from information_schema.columns
   where column_name like 'slack%' or column_name like 'notify_slack%' or column_name = 'external_ref';  -- nessuna riga
  select unnest(enum_range(null::delivery_channel));   -- webhook, push
  ```
  Poi, nella nuova app: una notifica con push sul telefono (se c'è un
  device), un webhook in uscita di prova, un invito nuovo.
  **Rollback**: si scende **AL MASSIMO a R3**, sulle immagini `r3`: R3 non
  nomina le colonne tolte ed è sicuro. **Sotto R3 non si scende**: il codice
  di R2 nomina le colonne Slack a ogni richiesta autenticata, e darebbe 500.
  Per tornare a R2 o prima serve il backup fatto prima di R3b (o quello di
  prima di R3), coi dati di dopo persi.

- **«Widget e correzioni sui server raggiungibili» (28 nov 2026)**: ramo
  `fix/widget-monitor`, due difetti trovati riscrivendo la guida.
  - **Correzioni sui server**: il Caddyfile passava al server solo
    `/monitor/ingest` e `/monitor/config`; l'agente con
    `STUBWISE_OPERATIONS=1` chiama anche `GET /monitor/commands` e
    `POST /monitor/commands/<id>/result`, che ricevevano l'app (200
    `text/html`) invece del server. Ora `@backend` li proxa.
  - **Snippet del widget**: l'app faceva copiare un DSN
    (`https://host/widget/<id progetto>?key=…`) che il widget rifiuta
    («DSN malformato»); ora è `https://KEY@host/p/<slug del progetto>`, la
    forma di `parseWidgetDsn`. Chi ha già incollato lo snippet vecchio deve
    ricopiarlo (quello vecchio non è mai partito).
  **Deploy**: solo `caddy` (Caddyfile e renderer). Server, worker e
  l'agente sui server monitorati NON si toccano: l'agente chiama già quei
  percorsi, e riprende da solo al giro dopo il deploy.
  **Controllo dopo il deploy**: `curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://<dominio>/monitor/commands`
  non deve più dire `text/html` (senza chiave: la 401 JSON del server).
  **Rollback**: si scende `caddy` all'immagine di prima, senza altro da
  ripulire (tornano i due difetti).

- **«Difetti della guida, seconda parte» (29 nov 2026)**: ramo
  `feat/difetti-guida-2`, da `main`, un commit per punto. Nessuna
  migrazione, nessuna env nuova.
  - **Rifiutare un piano senza indicazioni ferma il lavoro** (server): il
    job si chiude `skipped` come un «Annulla il lavoro», con la voce nel
    registro decisioni; con le indicazioni si ripianifica come prima. Vale
    da ogni superficie (app, inbox, MCP `reject_plan`).
  - **Le regole di Automazione `feedback` e `review` seguono la famiglia**
    (renderer): salvando Feature si scrive anche `feedback`, salvando
    Activity anche `review`, con l'auto-fix di `review` sempre spento.
    Cambia la riga di `automation_rules` solo al primo salvataggio dopo il
    deploy.
  - **«Save to Drive» su un allegato di un'email** (server + renderer):
    `POST /api/me/mail/:source/:id/attachments/:index/save-to-drive`. Scarica
    da Gmail con l'account della casella (lo stesso accesso con cui si
    rilegge già l'originale) e carica nel Drive; nient'altro si conserva.
  - **«From the project's Drive» nel composer della Chat** (server +
    renderer): `driveFileIds` sul messaggio, il server copia i file come
    allegati della Chat. Servono lo storage e l'interruttore degli allegati
    acceso, come per un caricamento.
  - **MCP**: changeset patch per `@stubwise/mcp` e `@stubwise/claude-plugin`
    (la descrizione di `reject_plan`): esce col merge, quando Release ha
    finito (`npm view @stubwise/mcp version`).
  **Deploy**: `server`, healthy, poi `caddy` (il renderer chiama le rotte
  nuove). `worker` no: nessun suo codice cambia.
  **Controllo dopo il deploy**: nella nuova app, (1) rifiutare senza testo
  il piano di una task di prova: la task dice che il lavoro si è fermato e
  non riparte; (2) su un'email con un PDF allegato, «Save to Drive»: il file
  compare nel Drive del progetto; (3) nel canale di un progetto, Allega →
  «From the project's Drive», scegliere un file e mandare: il messaggio ha
  l'allegato e si scarica.
  **Rollback**: `server` e `caddy` scendono INSIEME all'immagine di prima
  (un renderer nuovo su un server vecchio chiamerebbe rotte che non ci
  sono). È sicuro per i dati: i job fermati sono `skipped` (uno stato di
  sempre), le copie dal Drive sono allegati della Chat come gli altri, i
  file salvati dalla posta sono file del Drive come gli altri. Sul server
  vecchio un rifiuto senza indicazioni torna a ripianificare.

- **«La posta solo con la classificazione nuova», primo rilascio (29 nov
  2026)**: ramo `feat/posta-solo-v2`. Scelte del maintainer A–D (29 nov 2026)
  dopo la misura del costo e il golden della voce «Integrazione area 6, fetta
  2». Il flag `MAIL_CLASSIFY_V2` era già acceso in produzione: qui la
  classificazione nuova diventa l'UNICA e il flag sparisce.
  - **A, una proposta per richiesta**: portata nella classificazione nuova.
    Di un thread con più mail da classificare nello stesso giro si classifica
    l'ultima e le precedenti si chiudono `superseded_in_thread`; con una
    proposta già aperta nel thread il modello dice se la mail nuova la
    integra o la sostituisce (la vecchia si chiude, riga e card) o è una
    richiesta nuova (resta).
  - **B e C, niente cancello**: via le liste d'esclusione (in produzione
    Promozioni, Social, Spam e la posta automatica) e il cancello
    d'ammissione. Il modello valuta OGNI mail ricevuta, automatica compresa:
    è il costo misurato nella voce della fetta 2 (≈ 40 mail al giorno, ≈ 54 $
    al mese equivalenti sugli abbonamenti).
  - **D, niente regole della posta**: via le 52 regole su 14 progetti (27
    domini e 25 parole chiave). Il progetto lo decide il modello dal
    contenuto e dai membri fra i destinatari. ⚠️ **Effetto voluto**: una
    riunione con soli esterni (nessun invitato membro di un progetto) non
    propone più niente, nemmeno se il dominio del cliente era in una regola;
    lo stesso per una mail che arriva solo a chi non è membro di nessun
    progetto (si classifica per l'importanza, nessuna proposta).
  - **Il calendario**: la dottrina nuova è l'unica. Le caselle hanno già la
    loro `calendar_v2_baseline_at` (il flag era acceso); una casella che non
    l'avesse ancora la fa al primo giro completo, chiudendo come `baseline`
    ciò che diventa candidato.
  - **Le proposte di prima si chiudono SCADUTE** (scelta del maintainer, 29
    nov 2026; in produzione 197 `mailbox_owner` in `proposed`), con la
    migrazione 0249: le proposte per casella ancora aperte e lo smistamento
    `email_triage` di prima passano a `ignored` con `outcome` `{type:
    "expired", reason: "legacy_classification_retired"}`, e si chiudono le
    loro card e le copie passate (anche rinviate). Non tocca le decise, le
    condivise, le card del calendario. È nel PRIMO rilascio, non in uno a sé,
    perché è sicura per il rollback: ogni immagine di prima conosce `ignored`
    e una card chiusa, e niente la riapre.
  - **Via il codice di prima che le decideva**: la classificazione v1, la
    riclassificazione di «Sposta su un altro progetto»
    (`reclassifyReassignedProposal`), il pubblicatore delle proposte per
    casella e dello smistamento. Le proposte di prima restano LEGGIBILI nella
    storia della posta (`mail-proposals-legacy.ts`, scelta (b) del
    maintainer), in SOLA LETTURA: decidere risponde `already_handled`. ⚠️ La
    lettura si toglie in un rilascio futuro, quando quella storia non serve
    più.
  - **Via anche**: il permesso d'istanza `mail_admission.view`; la schermata
    «Tenute fuori» dell'app mobile e `mail.rejections` di `api-client` (la
    rotta non c'era più dal ritiro del web vecchio); il modulo delle regole
    in `@stubwise/notifications` (restano `normalizeAddress` e
    `parseAddressList`).
  **Migrazioni 0248 e 0249**, solo dati: la 0248 toglie `mail_admission.view`
  dalle righe dei ruoli (un ruolo che lo portava non si sarebbe più potuto
  salvare); la 0249 chiude scadute le proposte di prima (sopra). Le
  tabelle `project_email_routes` ed `email_rejections` e le tre colonne
  `email_admission_*`/`email_admit_*` di `instance_settings` RESTANO: le
  toglie la migrazione del rilascio dopo (voce «La posta solo con la
  classificazione nuova, il drop»), come R3/R3b.
  **Prima del deploy**:
  ```sql
  -- quante proposte di prima la 0249 chiuderà (in produzione il 29 nov: 197 `mailbox_owner` in `proposed`)
  select audience, status, count(*) from email_proposals where status in ('classified', 'proposed') group by 1, 2;
  select count(*) from email_messages where status in ('classified', 'proposed') and classification->>'triage' = 'true';
  ```
  - **Revisione della #164**: «Riproponi» non riapre più le proposte di
    prima, le scadute e le superate (409 `not_reproposable`), e lo
    smistamento non si ripropone; le card della posta di prima rispondono
    `already_handled` anche dall'inbox; una proposta scaduta o superata si
    legge `expired` (valore nuovo, additivo); collegare una casella scrive la
    linea di base della posta (`proposals_since = now()`), così la posta
    ricevuta PRIMA della prima connessione non si classifica.
  **Deploy**: `server` (applica la 0248 e la 0249), healthy, poi `worker` (senza lavoro
  dell'agente in corso), poi `caddy` (il renderer non nomina più il
  permesso). ⚠️ **Tieni `MAIL_CLASSIFY_V2` nell'`.env` fino al drop**: il
  codice nuovo non la legge, ma serve al rollback (sotto). Si toglie col
  rilascio del drop.
  ⚠️ **Istanza self-hosted col flag SPENTO** (il worker gira ancora la
  classificazione di prima): **ferma il worker PRIMA del server**
  (`docker compose stop worker`), poi `server`, healthy, poi `worker` e
  `caddy`. Altrimenti, fra la 0249 e il worker nuovo, il worker vecchio
  continua a pubblicare proposte per casella che nascono già indecidibili.
  **Controllo dopo il deploy**: le stesse query del passo 4 di «Accendere la
  classificazione nuova» (fetta 2); e `select count(*) from email_rejections
  where rejected_at > now() - interval '1 hour';` resta 0 (nessuno scrive
  più scarti); `select count(*) from roles where 'mail_admission.view' =
  any(permissions);` è 0; `select count(*) from email_proposals where
  audience = 'mailbox_owner' and status in ('classified', 'proposed');` è 0.
  **Rollback**: si scende `server`, `worker` e `caddy` alle immagini di
  prima, **col compose di prima** (`git checkout` del commit precedente):
  ⚠️ il compose nuovo non passa più `MAIL_CLASSIFY_V2`, e un worker vecchio
  senza la variabile tornerebbe IN SILENZIO all'ammissione e alle regole.
  Con l'`.env` che ha ancora `MAIL_CLASSIFY_V2=true`, il worker di prima
  riparte con la classificazione nuova, cioè quello che girava ieri. La 0248
  e la 0249 non si annullano e sono innocue: nessuna rotta di prima usa quel
  permesso, e le proposte scadute restano chiuse anche sotto l'immagine di
  prima (la loro card è gestita). Le regole e le liste sono ancora nel DB,
  intatte.

- **«La posta solo con la classificazione nuova», il drop (rilascio dopo il
  primo)**: ramo `feat/posta-solo-v2-drop`, sopra `feat/posta-solo-v2`. Si
  rilascia SOLO dopo che il primo rilascio è verificato in produzione (il
  controllo della sua voce tutto verde, e qualche giorno di posta e
  calendario senza sorprese). Come R3/R3b.
  - **Migrazione `0250_posta_solo_v2_drop`** (DISTRUTTIVA): via
    `project_email_routes` (le 52 regole), `email_rejections` e le colonne
    `email_admit_workspace_domains`, `email_admission_deny_labels`,
    `email_admission_deny_automated` di `instance_settings`. Nessun codice del
    primo rilascio le nomina: basta che il server la applichi.
  - **Codice**: solo lo schema Drizzle e i test di schema che le provavano.
  **Prima del deploy**: un backup del DB, fatto DOPO il primo rilascio. Le
  regole, se servisse rileggerle, sono lì dentro:
  ```sql
  select p.name, r.kind, r.value from project_email_routes r join projects p on p.id = r.project_id order by 1, 2, 3;
  ```
  **Deploy**: `server` (applica la 0250 all'avvio), healthy. `worker` e
  `caddy` no: non cambiano.
  **Controllo dopo il deploy**:
  ```sql
  select table_name from information_schema.tables where table_name in ('project_email_routes', 'email_rejections');   -- nessuna riga
  select column_name from information_schema.columns where table_name = 'instance_settings' and column_name like 'email_admi%';   -- nessuna riga
  ```
  **Rollback**: si scende AL MASSIMO al primo rilascio (immagini e compose
  della 0248 e 0249), che non nomina tabelle e colonne tolte. Sotto, il codice di
  prima le nomina e darebbe errore: serve il backup, coi dati di dopo persi.

- **«Un solo posto per i rilasci» (29 nov 2026)**: ramo `docs/rilasci-unici`.
  ⚠️ **Ordine dei merge e dei deploy: prima #164 (posta, 0248–0249), poi il
  drop della posta (0250), POI questo (0251).** Drizzle applica per `when`:
  una migrazione con un `when` minore di una già applicata si salta IN
  SILENZIO, quindi la 0251 in produzione prima della 0250 farebbe saltare il
  drop per sempre. Dopo il merge di main sul ramo, il test del journal
  (`migration-0245.test.ts`) deve restare verde.
  Design `docs/plans/2026-11-29-rilasci-unici-design.md`, invarianti
  `docs/invariants/releases.md` e `docs/invariants/nightly.md`. Un push
  diretto sul ramo di rilascio diventa un rilascio (raggruppati: 60′ di
  pausa, tetto 4 h); ogni rilascio ha la sua nota, scritta di notte dai
  riassunti dei commit; le note escono dai Docs e quelle di prima sono lo
  STORICO della sezione Rilasci (719 note su 16 repository al 29 nov 2026).
  - **Migrazione 0251** (dopo le 0248–0250 della posta): colonne nuove su
    `releases` (`origin`, `from_sha`, `open_until`, `group_started_at`,
    `rewritten`), tabelle `release_pushes` e `release_notes_written`, e la
    COPIA dello storico da `doc_pages` kind `releases` (idempotente su
    `legacy_doc_page_id`; le note di un repository staccato restano solo nei
    Docs). Le `doc_pages` restano: si tolgono in un rilascio successivo, con
    il backup.
  - **Nessuna env nuova, nessun `notification_kind` nuovo**
    (`docs.release_note` smette di uscire, il valore resta).
  **Ordine**: backup del DB; `server` (applica la 0251; healthy, poi
  `select count(*) from release_notes_written` = le note di Q1 del design,
  meno quelle dei repository staccati); `worker` solo senza giro notturno in
  corso né generazioni Docs vive (le regole di sempre, «Worker
  fail-on-restart» in CLAUDE.md); `caddy` (nuova app e guida).
  **Controllo dopo il deploy**: (1) un push diretto sul ramo di rilascio di
  un progetto di prova: dopo un paio di minuti c'è il rilascio «Direct
  push» con la CI; un secondo push entro l'ora lo estende invece di farne
  un altro; (2) la sezione Rilasci di Audin ha lo Storico con le note di
  prima, cercabili da ⌘K; (3) i Docs non hanno più la scheda «Release
  notes»; (4) la mattina dopo il primo giro, i rilasci del giorno hanno la
  nota e `select count(*) from doc_pages where kind = 'releases' and
  created_at > <ora del deploy>` è 0.
  **Rollback**: `server`, `worker` e `caddy` scendono INSIEME. Lo schema è
  solo additivo: il server di prima ignora colonne e tabelle nuove e legge i
  rilasci da push come rilasci col link al confronto al posto della PR
  (`pr_url` non è mai null); il worker di prima riparte con le note
  giornaliere dal `toSha` dell'ultimo elemento `release` (il payload nuovo lo
  tiene), senza rifare giorni già coperti — esatto quando il ramo di
  rilascio è il ramo di default; con un `release_branch` diverso quel
  `toSha` non è sul ramo che il worker di prima pianifica, e la sua prima
  nota ripiega sui commit della finestra (`listDefaultBranchCommitsSince`).
  Gli elementi `release` del formato di prima ancora in coda al deploy il
  worker nuovo li chiude senza note. Le note scritte dopo il deploy
  restano solo in `release_notes_written` (non compaiono nei Docs di prima):
  limite accettato. Da togliere prima di riportare su il rilascio dopo un
  rollback: niente (le righe `pending` di `release_pushes` si trattano al
  primo giro del worker nuovo).
- **«Chiusure automatiche» (30 nov 2026)**: ramo `feat/chiusure-automatiche`.
  Design `docs/plans/2026-11-30-chiusure-automatiche-design.md`, piano
  accanto; invarianti `docs/invariants/closures.md`. Una mail del thread che
  dice «fatto» chiude da sola la voce legata a quel thread: la proposta
  aperta, o la task o la richiesta nata da una proposta confermata, solo
  se è del thread della stessa casella (revisione di sicurezza: il legame per
  Message-ID fra caselle resta per le card). Le chiusure automatiche sono al
  più 2 per mail e 2 per thread in 24 ore (tetti tolti il 10 dic 2026, voce
  «Chiusure senza tetti»), e ognuna ha «Riapri», anche sulla
  voce stessa. Il resto, compresi i rilasci e le task in lavorazione,
  diventa una card «Sembra fatta» in Decide.
  - **Migrazioni 0252 e 0253**:
    - la 0252 crea la tabella `closures` e allarga il CHECK
      `project_decisions_source_chk` all'origine `closure`;
    - la 0253 è SOLO `ALTER TYPE notification_kind ADD VALUE
      'closure.applied'`.
  - **Env nuova sul worker**: `CLOSURES_AUTO` (default `true`; `false` o `0`
    trasforma ogni chiusura automatica in una card). Il compose la passa.
    Lasciala vuota al primo deploy; è l'interruttore per spegnere le
    chiusure automatiche senza scendere d'immagine.
  - **`notification_kind` nuovo**: `closure.applied` (vedi il rollback).
  **Ordine**:
  1. backup del DB;
  2. `server` (applica la 0252 e la 0253), poi aspetta che sia healthy;
  3. `worker`, senza lavoro dell'agente in corso né giro notturno («Worker
     fail-on-restart» in CLAUDE.md);
  4. `caddy` (card, blocco «Chiuse da sole», notifica, «Fatta» sulle
     richieste).
  **Controllo dopo il deploy**:
  ```sql
  -- nelle prime ore: chiusure per fonte, stato e tipo
  select source, state, auto, target_kind, count(*) from closures group by 1, 2, 3, 4;
  -- mai più di 2 automatiche per mail
  -- dal 3 dic 2026 le righe di ciò che nasce chiuso (source_code proposal:…) non contano per il tetto
  select source_ref, count(*) from closures where source = 'email' and auto and (source_code is null or source_code not like 'proposal:%') group by 1 having count(*) > 2;
  ```
  La seconda query deve restituire 0 righe. La mattina dopo il primo giro
  notturno, le card con `source = 'release'` hanno `source_code` = il codice
  del rilascio.
  **Rollback**: `server`, `worker` e `caddy` scendono INSIEME. ⚠️ Prima della
  discesa del server, siccome `closure.applied` è un `notification_kind`
  nuovo (500 su `/api/inbox` per il server di prima finché ne esistono
  righe):
  ```sql
  delete from notifications where kind = 'closure.applied';
  ```
  Si perde solo l'avviso: la chiusura resta sulla voce e in `closures`. Il
  valore dell'enum Postgres resta, ed è innocuo. La tabella `closures` e il
  CHECK allargato restano: il server di prima non li legge, e le sue righe
  del registro passano anche il CHECK nuovo. Le voci chiuse RESTANO chiuse,
  come stati normali (senza «Riapri» sotto l'immagine di prima). Per
  riaprire in blocco le task chiuse da sole in una finestra, PRIMA della
  discesa e solo per quelle non toccate dopo:
  ```sql
  -- task chiuse da sole dal <inizio> (la data della CHIUSURA: decided_at, non
  -- created_at, che per una card poi chiusa da sola è la data della card), non
  -- toccate dopo, con lo stato di prima ancora nel progetto; la seconda UPDATE
  -- marca `reopened` SOLO le chiusure che la prima ha riaperto davvero.
  with riaperte as (
    update tickets t set status_id = (c.previous->>'statusId')::uuid,
           triaged_at = (c.previous->>'triagedAt')::timestamptz,
           updated_at = now()
      from closures c
     where c.target_kind = 'task' and c.state = 'applied' and c.auto
       and c.decided_at >= '<inizio>' and t.id = c.target_id
       and t.status_id = (c.previous->>'closedStatusId')::uuid
       and exists (select 1 from project_statuses s
                    where s.id = (c.previous->>'statusId')::uuid and s.project_id = t.project_id)
       and not exists (select 1 from ticket_events e where e.ticket_id = t.id
                        and e.created_at >= c.decided_at
                        and coalesce(e.payload->>'closureId', '') <> c.id::text)
    returning c.id
  )
  update closures c set state = 'reopened', reopened_at = now()
    from riaperte r where c.id = r.id;

  -- le richieste, con la stessa forma (`previous` = {status}; toccata = non più
  -- archiviata o aggiornata dopo la chiusura)
  with riaperte as (
    update backlog_items b set status = (c.previous->>'status')::backlog_item_status,
           updated_at = now()
      from closures c
     where c.target_kind = 'request' and c.state = 'applied' and c.auto
       and c.decided_at >= '<inizio>' and b.id = c.target_id
       and b.status = 'archived' and b.updated_at <= c.decided_at
    returning c.id
  )
  update closures c set state = 'reopened', reopened_at = now()
    from riaperte r where c.id = r.id;
  ```
  Una proposta resta chiusa: la si ripropone dalla Posta.
  Dopo un rollback, prima di riportare su il rilascio non c'è niente da
  togliere.
- **«Backfill delle chiusure» (30 nov 2026)**: ramo `feat/chiusure-backfill`.
  Design `docs/plans/2026-11-30-chiusure-backfill-design.md`; invarianti
  `docs/invariants/closures.md` (le regole della voce precedente valgono
  tutte). Uno script a mano sul worker controlla se le voci aperte di oggi
  (task `todo`/`active`, richieste `new`/`refining`/`ready`, proposte
  condivise da decidere) lo sono davvero: chiude da sola solo una voce che un
  messaggio del suo thread (stessa casella) dice fatta, coi tetti della #170;
  il resto diventa una card in Decide (fonte `release`, `email` o la nuova
  `backfill`: «Dal controllo delle voci aperte» con la prova breve). Nessuna
  notifica. Un run del modello per lotto (`closures_backfill`, Sonnet di
  default, sceglibile in Impostazioni → Modelli).
  - **Migrazione 0254**: allarga `closures_source_chk` a `backfill`, rende
    `closures.source_ref` nullable SOLO per `backfill`
    (`closures_source_ref_chk`) e aggiunge `closures_backfill` ai CHECK di
    `agent_runs` e `ai_model_settings`. Solo additiva, nessun enum Postgres.
  - **Migrazione 0255** (revisione, 1 dic 2026): la colonna nullable
    `closures.backfill_run_id` (uuid) con un indice parziale. È il MARCATORE
    del rollback: ogni riga che un giro del backfill scrive (una chiusura
    automatica, una card nuova) porta l'id del giro, che lo script stampa
    all'inizio (`Giro <uuid> …`); le righe della posta (#170), dei rilasci e
    delle persone restano null. Solo additiva.
  - **Nessuna env nuova.** `CLOSURES_AUTO=false` vale anche per lo script
    (ogni chiusura «certa» diventa una card).
  **Ordine**:
  1. backup del DB;
  2. `server` (applica la 0254 e la 0255 e legge la fonte `backfill`), poi
     aspetta che sia healthy;
  3. `worker` (lo script è `dist/closures/backfill.js`), senza lavoro
     dell'agente in corso né giro notturno («Worker fail-on-restart» in
     CLAUDE.md);
  4. `caddy` (il motivo «Dal controllo delle voci aperte» nelle card e sulla
     voce).
  **Il giro, a mano**:
  1. `docker compose exec worker node dist/closures/backfill.js --dry`
     → l'uscita (il piano con la stima, poi per ogni voce cosa farebbe, con
     gli id e i tipi delle prove, mai il testo di una mail) va
     all'orchestratrice, che la guarda col maintainer. Il `--dry` chiama il
     modello (il costo vero è nell'ultima riga) ma non scrive niente: né
     `closures`, né le voci, né `agent_runs`.
  2. SOLO col loro via: un progetto alla volta,
     `docker compose exec worker node dist/closures/backfill.js --project <CODE>`,
     poi gli altri. Annota l'ora di inizio (`select now();`): è il `<inizio>`
     del rollback; e annota l'id del giro che lo script stampa nella seconda
     riga (`Giro <uuid> …`): è il `<giro>` del rollback, uno per progetto. Lo script si ferma da solo se la stima supera `--max-usd`
     (default 5 $), o se il costo VERO sommato lotto per lotto lo supera, e
     stampa il costo vero alla fine (da `agent_runs`). I run sono lavoro di
     SFONDO: un abbonamento oltre `BACKGROUND_WEEKLY_THRESHOLD` (default 90%
     della settimana, con una lettura d'uso fresca) non si usa, e con tutti
     gli abbonamenti oltre la soglia lo script si ferma
     (`all_over_threshold`) e va rilanciato dopo il reset settimanale o con
     la soglia alzata. La chiave API, se è il provider del progetto, resta
     ammessa.
  **Controllo dopo il giro**:
  ```sql
  -- quello che ha fatto il backfill (il marcatore del giro, 0255)
  select backfill_run_id, source, state, auto, target_kind, count(*) from closures where backfill_run_id is not null group by 1, 2, 3, 4, 5;
  -- mai più di 2 automatiche per mail (il tetto della #170 vale anche qui)
  -- dal 3 dic 2026 le righe di ciò che nasce chiuso (source_code proposal:…) non contano per il tetto
  select source_ref, count(*) from closures where source = 'email' and auto and (source_code is null or source_code not like 'proposal:%') group by 1 having count(*) > 2;
  -- il costo
  select count(*), sum(cost_usd) from agent_runs where operation = 'closures_backfill' and created_at >= '<inizio>';
  ```
  La seconda query deve restituire 0 righe. Nessuna riga `closures` con
  `source = 'backfill'` e `auto` vero (lo scrittore la rifiuta).
  **Rollback del GIRO** (le immagini restano): prende SOLO il lavoro del
  backfill, grazie al marcatore `backfill_run_id` (0255), anche se nella
  stessa finestra la posta della #170 ha chiuso o proposto altro. Elenca in
  `giri` gli id annotati (uno per giro); `<inizio>` = l'ora annotata. Le task
  e le richieste chiuse da sole dal giro si riaprono solo se nessuno le ha
  toccate dopo (la stessa guardia di «Riapri»); una proposta della posta
  chiusa da sola resta chiusa e si ripropone dalla Posta. Le card nuove del
  giro si CANCELLANO (nessuno le ha decise: così un giro successivo le può
  riproporre); una card della posta a cui il giro si è solo unito non porta
  il marcatore e resta.
  ⚠️ **Dal 3 dic 2026 una proposta chiusa da sola ESEGUE le sue azioni**
  («Una proposta chiusa da una mail esegue le sue azioni», in fondo): le
  task e le richieste NATE chiuse dal giro (righe `closures` col marcatore e
  `source_code` `proposal:<id>`) NON si riaprono — esistono solo per il
  giro. I primi tre passi qui sotto mettono le task nate in uno stato
  «scartato» del progetto (`closed`, se nessuno le ha toccate dopo; le
  richieste nascono già `archived`), riportano la proposta a com'era prima
  di quel rilascio (`ignored` + `resolved_by_message`, senza risultati: si
  ripropone dalla Posta) e cancellano le righe di ciò che è nato. Restano,
  da guardare a mano: i commenti di sistema, le patch delle task e le righe
  del registro decisioni (`source_ref` con `auto` e la proposta) che quelle
  proposte hanno scritto, e i traguardi nati chiusi.
  ```sql
  -- ROLLBACK DEL GIRO DEL BACKFILL
  -- 1. le task NATE chiuse da una proposta eseguita dal giro: in uno stato «scartato», se nessuno le ha toccate dopo
  with giri(id) as (values ('<giro>'::uuid))
  update tickets t set status_id = stubwise_status_for_legacy(t.project_id, 'closed', t.status_id), updated_at = now()
    from closures c
   where c.backfill_run_id in (select id from giri)
     and c.source_code like 'proposal:%' and c.target_kind = 'task' and c.state = 'applied'
     and t.id = c.target_id and t.status_id = (c.previous->>'closedStatusId')::uuid
     and not exists (select 1 from ticket_events e where e.ticket_id = t.id
                      and e.created_at >= c.decided_at
                      and coalesce(e.payload->>'closureId', '') <> c.id::text);

  -- 2. la proposta CHIUSA dal giro (la sua chiusura finale, non un parziale) torna chiusa da una mail come prima del 3 dic 2026;
  --    restano le azioni chiuse da sole FUORI dal giro (0263: `auto_done` e i loro `results`), e la riga della chiusura (per «Riapri»;
  --    se la chiusura finale venne dopo un parziale ha `action_indices` e non si riapre: la proposta si ripropone dalla Posta)
  with giri(id) as (values ('<giro>'::uuid)),
  del_giro as (select c.id from closures c where c.backfill_run_id in (select id from giri)
                and c.target_kind = 'email_proposal' and c.state = 'applied')
  update email_proposals p set status = 'ignored', decided_by_user_id = null, decided_at = null,
         auto_done = nullif((select coalesce(jsonb_agg(d), '[]'::jsonb) from jsonb_array_elements(coalesce(p.auto_done, '[]'::jsonb)) d
                              where d->>'closureId' is null or (d->>'closureId')::uuid not in (select id from del_giro)), '[]'::jsonb),
         results = (select jsonb_agg(r) from jsonb_array_elements(coalesce(p.results, '[]'::jsonb)) r
                     where exists (select 1 from jsonb_array_elements(coalesce(p.auto_done, '[]'::jsonb)) d
                                    where (d->>'closureId' is null or (d->>'closureId')::uuid not in (select id from del_giro))
                                      and d->'result'->>'kind' = r->>'kind' and d->'result'->>'id' = r->>'id')),
         outcome = jsonb_build_object('type', 'resolved_by_message', 'byEmailMessageId', p.outcome->>'byEmailMessageId'),
         updated_at = now()
   where p.status = 'actioned' and p.outcome->>'type' = 'already_done' and p.outcome->>'auto' = 'true'
     and exists (select 1 from closures c where c.backfill_run_id in (select id from giri)
                  and c.target_kind = 'email_proposal' and c.target_id = p.id and c.state = 'applied'
                  and coalesce(c.previous->>'partial', '') <> 'true');

  -- 2b. una proposta chiusa dal giro solo IN PARTE (0263, per azione): resta aperta, e tornano aperte le azioni chiuse dal giro
  with giri(id) as (values ('<giro>'::uuid)),
  fatte as (select c.id from closures c where c.backfill_run_id in (select id from giri)
             and c.target_kind = 'email_proposal' and c.previous->>'partial' = 'true' and c.state = 'applied')
  update email_proposals p
     set auto_done = nullif((select coalesce(jsonb_agg(d), '[]'::jsonb) from jsonb_array_elements(p.auto_done) d
                              where d->>'closureId' is null or (d->>'closureId')::uuid not in (select id from fatte)), '[]'::jsonb),
         results = (select jsonb_agg(r) from jsonb_array_elements(p.results) r
                     where not exists (select 1 from jsonb_array_elements(p.auto_done) d
                                        where (d->>'closureId')::uuid in (select id from fatte)
                                          and d->'result'->>'kind' = r->>'kind' and d->'result'->>'id' = r->>'id')),
         updated_at = now()
   where p.status in ('classified', 'proposed') and p.auto_done is not null
     and exists (select 1 from jsonb_array_elements(p.auto_done) d where (d->>'closureId')::uuid in (select id from fatte));

  -- 3. via le righe di ciò che è nato chiuso dal giro e le sue chiusure PARZIALI delle proposte (`previous.partial`); la chiusura
  --    finale di una proposta resta (per «Riapri»), e un «Riapri» di una persona pure
  with giri(id) as (values ('<giro>'::uuid))
  delete from closures c where c.backfill_run_id in (select id from giri) and c.state <> 'reopened'
     and (c.source_code like 'proposal:%' or (c.target_kind = 'email_proposal' and c.previous->>'partial' = 'true'));

  -- 4. le task chiuse da sole dal giro: si riaprono
  with giri(id) as (values ('<giro>'::uuid)),
  riaperte as (
    update tickets t set status_id = (c.previous->>'statusId')::uuid,
           triaged_at = (c.previous->>'triagedAt')::timestamptz,
           updated_at = now()
      from closures c
     where c.backfill_run_id in (select id from giri)
       and c.target_kind = 'task' and c.state = 'applied' and c.auto
       and c.decided_at >= '<inizio>' and t.id = c.target_id
       and t.status_id = (c.previous->>'closedStatusId')::uuid
       and exists (select 1 from project_statuses s
                    where s.id = (c.previous->>'statusId')::uuid and s.project_id = t.project_id)
       and not exists (select 1 from ticket_events e where e.ticket_id = t.id
                        and e.created_at >= c.decided_at
                        and coalesce(e.payload->>'closureId', '') <> c.id::text)
    returning c.id
  )
  update closures c set state = 'reopened', reopened_at = now()
    from riaperte r where c.id = r.id;

  -- 5. le richieste chiuse da sole dal giro: si riaprono
  with giri(id) as (values ('<giro>'::uuid)),
  riaperte as (
    update backlog_items b set status = (c.previous->>'status')::backlog_item_status,
           updated_at = now()
      from closures c
     where c.backfill_run_id in (select id from giri)
       and c.target_kind = 'request' and c.state = 'applied' and c.auto
       and c.decided_at >= '<inizio>' and b.id = c.target_id
       and b.status = 'archived' and b.updated_at <= c.decided_at
    returning c.id
  )
  update closures c set state = 'reopened', reopened_at = now()
    from riaperte r where c.id = r.id;

  -- 6. le card nuove del giro
  with giri(id) as (values ('<giro>'::uuid))
  delete from closures c
   where c.backfill_run_id in (select id from giri) and c.state = 'suggested';
  
  ```
  Con più giri: `values ('<giro1>'::uuid), ('<giro2>'::uuid)`. ⚠️ Una task
  riaperta così porta una riga `reopened`: da lì non si chiude più da sola
  (`reopened_before`, solo card), come dopo un «Riapri» di una persona. La
  SQL è provata da `apps/worker/src/closures/backfill.test.ts` («il rollback
  del deploy-log…»), che la legge da qui: chi la cambia tenga la prima riga
  di commento.
  **Rollback delle IMMAGINI**: `server`, `worker` e `caddy` scendono INSIEME.
  ⚠️ Prima della discesa del server: il server di prima valida le risposte
  con la fonte a due valori, e una riga `backfill` (una card, o una chiusura
  confermata che la vista della task porta per «Riapri») gli darebbe un
  errore. Quindi:
  ```sql
  delete from closures where source = 'backfill';
  ```
  Le voci chiuse confermando una card del backfill RESTANO chiuse (senza
  «Riapri» sotto l'immagine di prima); la loro riga del registro decisioni
  resta. La migrazione 0254 resta: i CHECK allargati e `source_ref` nullable
  sono innocui per il codice di prima, e le righe `agent_runs` con
  `closures_backfill` le legge solo l'Utilizzo (un'operazione che non conosce
  si mostra col suo nome). Dopo un rollback, prima di riportare su il
  rilascio non c'è niente da togliere.
- **«Già fatta» (1 dic 2026)**: ramo `feat/gia-fatta`. Piano
  `docs/plans/2026-12-01-gia-fatta.md`; invariante in
  `docs/invariants/mail-calendar.md`. Un bottone «Già fatta» accanto a
  Conferma sulle proposte della posta e del calendario: le azioni si
  eseguono come la conferma ma nascono già chiuse (task fatta, traguardo
  completato, richiesta archiviata senza stima), la proposta resta
  `confirmed` con `alreadyDone`, e il registro decisioni prende una riga da
  template. Rotta nuova `POST /api/me/mail/proposals/:id/already-done`;
  `decide_mail_proposal` dell'MCP guadagna `already_done` (changeset
  `@stubwise/mcp` + `@stubwise/claude-plugin`, esce con Release).
  - **Una migrazione, `0256_gia_fatta_nasce_zitto`** (revisione della PR,
    I1): ciò che nasce già fatto non accende automazioni né Chat. Riscrive
    `automation_event_task_created` (salta una task nata in uno stato
    «closed») e ricrea `backlog_items_automation_request_created` e
    `backlog_items_chat_request_new` con `status <> 'archived'` nel WHEN.
    Nessuna colonna, nessun enum: la applica il server all'avvio. Nessuna
    env, nessun `notification_kind` nuovo. Gli esiti sono jsonb senza CHECK
    (`email_proposals.outcome` `{type: "already_done"}`, `alreadyDone: true`
    negli esiti del calendario).
  - ⚠️ **CAMBIO DI COMPORTAMENTO, anche fuori da «Già fatta» (voluto,
    decisione del maintainer)**: una task creata GIÀ CHIUSA da qualunque
    porta (l'app con «Fatto» scelto nel dialogo di creazione, l'MCP, Claude,
    «Già fatta») «nasce fatta»: non pubblica `task_created`, non pubblica
    `task_closed` (né l'evento delle automazioni né il messaggio della Chat:
    quei trigger sono sull'UPDATE che ENTRA in «closed», e una task nata
    chiusa non ci entra), e non accoda la doc di prodotto (lo fa solo
    «Già fatta», esplicitamente). Una richiesta creata `archived` non
    pubblica `request_created` né `request_new`. **Per le automazioni
    esistenti con inizio «task creata»**: fino a questo rilascio una task
    creata direttamente chiusa le faceva partire, da qui no — e non parte
    nemmeno un'automazione su «task chiusa». Prima del deploy, se un progetto
    conta su quel comportamento, il proprietario dell'automazione va
    avvisato: la task va creata aperta e poi chiusa. Per sapere se succede:
    ```sql
    select count(*) from tickets t join project_statuses s on s.id = t.status_id
     where s.family = 'closed' and t.closed_at - t.created_at < interval '1 second'
       and t.created_at > now() - interval '90 days';
    ```
    (le task nate chiuse negli ultimi 90 giorni; quelle di «Già fatta» ci
    entrano solo dopo il deploy). Regola: `docs/invariants/automations.md`,
    «Ciò che NASCE già fatto non è un evento».
  **Ordine**: `server`, poi `caddy` (il bottone e le etichette). Il
  `worker` non cambia comportamento (nessun suo file è toccato): non serve
  ribuildarlo.
  **Controllo dopo il deploy**: in «Da decidere» una proposta che posso
  confermare ha «Già fatta»; dopo, la Posta dice «Segnata già fatta da te».
  ```sql
  select id, status, outcome from email_proposals where outcome->>'type' = 'already_done' order by decided_at desc limit 5;
  select title, source_key from project_decisions where source_key like '%:already_done:%' order by decided_at desc limit 5;
  ```
  **Rollback**: `server` e `caddy` scendono INSIEME (un caddy nuovo su un
  server di prima non mostra il bottone, perché `canAlreadyDone` manca, ma
  tenerli allineati evita sorprese). È sicuro: il server di prima legge una
  proposta «già fatta» come una confermata qualunque (lo stato è
  `actioned`), ignora l'esito, e le task, i traguardi, le richieste e le
  righe del registro nate già chiuse restano tali. Niente da ripulire. La
  0256 resta applicata ed è innocua per il server di prima: crea la task
  «già fatta» aperta e poi la chiude con un UPDATE, quindi pubblica
  `task_created` e `task_closed` come faceva prima della revisione. Il
  pacchetto `@stubwise/mcp` già pubblicato con `already_done` contro un
  server di prima riceve 404 su quella decisione (le altre funzionano).

- **«L'avviso di assegnazione nasce con la task» (1 dic 2026)**: ramo
  `feat/assegnazione-alla-creazione`. Regole in `docs/invariants/tasks.md`
  («L'avviso di assegnazione nasce con la task»). Il server pubblica
  `task.assigned` anche quando una task NASCE aperta e assegnata a un'altra
  persona, da ogni porta che crea (app, REST/MCP, conversione di una
  richiesta, fix di un rilascio, conferma di una proposta della posta o del
  calendario). Non avvisa chi se la assegna da sé, Claude, una task nata
  chiusa («Già fatta», uno stato chiuso scelto alla creazione), le
  automazioni (hanno già `task.created_by_automation`) né le sorgenti
  esterne (webhook in entrata, ingestion SDK, widget).
  - ⚠️ **CAMBIO DI COMPORTAMENTO (voluto)**: da questo rilascio chi riceve
    una task alla creazione trova la card «assegnata» in inbox (con gli
    stessi canali), come la riceveva già per una riassegnazione. Nessun `notification_kind` nuovo (`task.assigned`
    esiste dalla fetta 2), nessuna migrazione, nessuna env.
  - Nel codice: `createTicket` si sposta da `@stubwise/db` (dove resta lo
    scrittore grezzo, rinominato `insertTicketRow`) a
    `@stubwise/notifications`, con `actorId` obbligatorio. Server e worker
    lo usano entrambi.
  **Ordine**: `server` e `worker`, in qualunque ordine (nessuna migrazione;
  il worker cambia solo l'import, le automazioni non avvisano). Il worker
  segue le regole di sempre: nessun riavvio con lavoro dell'agente o
  generazioni Docs in corso. `caddy` non cambia.
  **Controllo dopo il deploy**: creare dall'app una task assegnata a un
  collega → lui ha la card «assegnata»; assegnata a sé → nessuna card.
  ```sql
  select n.created_at, n.user_id, n.ticket_id from notifications n
    join tickets t on t.id = n.ticket_id
   where n.kind = 'task.assigned' and n.created_at - t.created_at < interval '5 seconds'
   order by n.created_at desc limit 5;
  ```
  **Rollback**: `server` e `worker` scendono senza pulizie: le card nate
  alla creazione restano normali `task.assigned` (kind già noto al server
  di prima), e il server di prima smette solo di pubblicarne di nuove alla
  creazione.

- **«Una proposta chiusa da una mail esegue le sue azioni» (3 dic 2026)**:
  ramo `fix/chiusura-esegue-azioni`. Regole in `docs/invariants/closures.md`
  («Una proposta chiusa da sola ESEGUE le sue azioni», e l'eccezione datata
  in «Il registro solo alla conferma di una persona»). Una proposta della
  posta che una mail del thread dice fatta non finisce più `ignored`: esegue
  TUTTE le sue azioni come «Già fatta», senza persona (task, richiesta e
  traguardo nati chiusi, commento e patch come nella conferma,
  `record_decision` nel registro da template con `decided_by_user_id` null
  e `auto: true` nel `source_ref`). Ogni task o richiesta nata chiusa ha una
  riga `closures` `applied`/automatica (`source_code = 'proposal:<id>'`,
  fuori dai tetti): sta in «Chiuse da sole» e «Riapri» la rimette aperta.
  La vista della proposta guadagna `closedByMessage` (additivo, default
  falso). Il ciclo delle azioni, `patchTicket`, la scrittura dei commenti,
  l'intake e «Già fatta» si spostano in `@stubwise/notifications` (il
  server li ri-esporta). Nessuna migrazione, nessuna env, nessun
  `notification_kind` nuovo, prompt della classificazione invariato
  (`golden:closures` non va rilanciato).
  **Ordine**: `server`, poi `worker` (il worker comincia a scrivere gli
  esiti nuovi: il server nuovo li mostra bene e toglie da «Chiuse da sole»
  la riga della proposta eseguita). Per il worker le regole di sempre:
  nessun riavvio con lavoro dell'agente, generazioni Docs o un giro
  notturno in corso. `caddy` non cambia (il desktop non legge ancora
  `closedByMessage`: una proposta così si legge «Segnata già fatta» senza
  nome finché il desktop non ha l'etichetta sua).
  **Dopo il deploy, la proposta chiusa prima** (in produzione
  `4c2a3fa2-3894-4835-814b-ad1391200317`, una `create_task`), da
  `/opt/stubwise`:
  ```sh
  docker compose exec worker node dist/closures/execute-resolved.js --proposal 4c2a3fa2-3894-4835-814b-ad1391200317 --dry
  docker compose exec worker node dist/closures/execute-resolved.js --proposal 4c2a3fa2-3894-4835-814b-ad1391200317
  ```
  Il primo dice cosa nascerebbe senza scrivere; il secondo esegue, in una
  transazione. Idempotente: rilanciato stampa «già eseguita». Se stampa
  «NON eseguita (<motivo>)» non ha scritto niente (`not_resolved`: non è
  una proposta chiusa da una mail; `no_closure`: la sua chiusura è stata
  riaperta; `choose_project`, `project_archived`, `invalid_assignee`,
  `action_failed:…`: il ripiego).
  **Controllo dopo il deploy**:
  ```sql
  select id, status, decided_by_user_id, outcome, results from email_proposals
   where outcome->>'type' = 'already_done' and outcome->>'auto' = 'true' order by decided_at desc limit 5;
  select target_kind, target_id, state, source_code from closures where source_code like 'proposal:%' order by decided_at desc limit 10;
  ```
  **Rollback**: prima il `worker` (smette di eseguire le proposte), poi il
  `server`, senza pulizie obbligatorie: per il server di prima una proposta
  eseguita è una confermata «già fatta» qualunque, e le righe
  `proposal:<id>` sono chiusure automatiche normali (fonte `email`), che
  sanno riaprirsi. Due differenze accettate sotto l'immagine di prima: la
  riga della proposta eseguita ricompare in «Chiuse da sole» con un
  «Riapri» che risponde 409 `changed_after` (la proposta non è più
  `ignored`), e il worker di prima conta anche le righe `proposal:<id>` nei
  tetti (più prudente, non meno). Le task, le richieste e le righe del
  registro nate restano. Il ROLLBACK DEL GIRO del backfill (voce «Backfill
  delle chiusure») sa disfare anche le proposte eseguite da un giro: scarta
  le task nate e riporta la proposta chiusa da una mail com'era prima.

- **«La posta inviata si classifica» (3 dic 2026)**: ramo
  `fix/posta-inviata-ammessa`. Regole in `docs/invariants/mail-calendar.md`
  («Il CONTESTO del thread è `admitted = false`…», «La posta mandata entra
  solo in un thread già noto…») e `docs/invariants/closures.md`. Due scelte
  del maintainer:
  1. la posta MANDATA dalla casella, che entra solo in un thread già noto o
     se l'ha mandata Stubwise (la posta ingerita NON si allarga), ora entra
     AMMESSA e in coda e si classifica come la ricevuta: può proporre e
     chiudere voci del thread. Il prompt sa che l'ha scritta il titolare
     (`sentByOwner`). «Mandata» è l'etichetta `SENT` di Gmail, mai il
     `From` (revisione di sicurezza). Una mail mandata da un'AUTOMAZIONE
     resta contesto. Le automazioni non la vedono (`automationMailIn` resta
     la posta ricevuta), i fratelli del thread restano contesto, le righe
     entrate prima restano contesto. Fra le copie della stessa mail in più
     caselle guida quella MANDATA (le ricevute copiano da lei); se una
     ricevuta ha già classificato, la mandata fa solo le risoluzioni nella
     sua casella. Una risposta del titolare tirata dentro col thread (dopo
     il messaggio ricevuto) entra ammessa anche lei;
  2. dalla posta una task IN LAVORAZIONE (famiglia `active`) si chiude da
     sola come una da fare: il motivo `task_active` non c'è più.
  «Clienti in attesa» prende progetto, stato e oggetto dall'ultima ammessa
  e RICEVUTA, come prima. Nessuna migrazione, nessuna env, nessun
  `notification_kind` nuovo. Il prompt della classificazione cambia solo per
  la posta inviata: golden `closures` rilanciati (scenari nuovi
  `owner-resolves` e `owner-not-yet`), vedi il README dei golden.
  **Ordine**: `server` (la query di «Clienti in attesa»), poi `worker` (da
  lì la posta inviata entra ammessa). Per il worker le regole di sempre:
  nessun riavvio con lavoro dell'agente, generazioni Docs o un giro
  notturno in corso. `caddy` non cambia.
  ⚠️ **Costo**: ogni risposta mandata dalla casella in un thread noto ora è
  una classificazione in più (Haiku), con gli stessi freni della ricevuta
  (tetto giornaliero, budget mensile, cooldown del thread).
  **Dopo il deploy, la mail del caso VLS-4** (`63b18ffc-144a-4090-a575-a2490508f313`,
  la risposta «fatto» del maintainer, entrata come contesto). Prima il
  controllo: se la stessa mail (stesso Message-ID) è già classificata in
  un'altra casella, la copia NON rifà le chiusure (`copyFromTwin`) e VLS-4
  non si chiuderebbe da qui.
  ```sql
  select m.id, m.account_id, m.admitted, m.status, m.classification_state, 'SENT' = any(m.labels) as sent
    from email_messages m
   where m.rfc_message_id = (select rfc_message_id from email_messages where id = '63b18ffc-144a-4090-a575-a2490508f313');
  ```
  La riga 63b18ffc deve avere `sent = true` (è l'etichetta a dire «scritta
  dal titolare»). Un'altra copia `sent = true` già `done` (stessa mail,
  un'altra casella del titolare) la farebbe copiare senza rifare le
  chiusure. Una copia RICEVUTA già `done` (un collega in copia) invece va
  bene: la copia del titolare farà solo le risoluzioni, nella sua casella
  (un run). Se va bene, la si ammette e la si rimette in coda:
  ```sql
  update email_messages
     set admitted = true, status = 'new', classification_state = null, outcome = null, error = null
   where id = '63b18ffc-144a-4090-a575-a2490508f313' and admitted = false;
  ```
  La classifica il giro successivo della casella. Il cooldown del thread
  (60 minuti dall'ultima classificazione di un messaggio di quel thread) la
  può solo RITARDARE: la riga resta in coda e passa al primo giro dopo. Non
  serve toccare altro: la casella deve avere le proposte accese
  (`proposals_enabled`, il taglio `proposals_since` precede la mail). Dopo:
  ```sql
  select status, classification_state from email_messages where id = '63b18ffc-144a-4090-a575-a2490508f313';
  select c.target_kind, c.state, c.auto from closures c
   where c.source = 'email' and c.source_ref = '63b18ffc-144a-4090-a575-a2490508f313';
  ```
  Ci si aspetta una riga `task`/`applied`/automatica su VLS-4
  (`32044369-cf30-4801-b259-fd2ab1ad4f10`). Se il modello dice `low`, è
  una card «Sembra fatta».
  **Rollback**: prima il `worker`, poi il `server`, senza pulizie: le righe
  di posta mandata entrate ammesse restano tali e già classificate (il
  worker di prima non le tocca più). Sotto il server di prima, «Clienti in
  attesa» può prendere l'oggetto o lo stato da una di quelle righe (la sua
  query non distingue la posta mandata); se dà fastidio,
  `update email_messages set admitted = false where 'SENT' = any(labels)
   and created_at >= '<deploy>'` le riporta a contesto (le loro proposte
  restano).

- **«Cartelle nel Drive» (4 dic 2026, fetta 1 di clienti e cartelle del
  Drive)**: ramo `feat/drive-cartelle`. Design e piano
  `docs/plans/2026-12-04-clienti-e-cartelle-drive-*.md`; regole in
  `docs/invariants/drive.md`, «Le cartelle». Migrazione **0257**
  (`drive_folders`, `drive_files.folder_id`, CHECK
  `drive_files_folder_upload_chk`, indice `drive_files_live_name_idx`
  ricreato PER CARTELLA). Nessun backfill: i file di oggi restano alla radice
  (`folder_id` null), e per loro l'indice nuovo vale come quello di prima.
  Nessuna env. Rotte nuove (tutte azioni del catalogo MCP): `GET/POST
  /api/projects/:projectId/drive/folders`, `GET
  …/drive/folders/contents`, `PATCH/DELETE /api/drive/folders/:id`,
  `PATCH /api/drive/files/:id` (sposta un file); l'upload accetta
  `?folderId=`.
  **Ordine**: backup del DB; `server` (healthy, migrazione applicata); poi
  `caddy` (il renderer con la pagina Drive a cartelle). Il worker non cambia.
  Controllo dopo il deploy:
  ```sql
  select count(*) from drive_folders;
  select indexdef from pg_indexes where indexname = 'drive_files_live_name_idx';
  ```
  (l'indice deve contenere `coalesce(folder_id, …)`).
  **Rollback**: `caddy` e `server` scendono INSIEME. Il server di prima non
  conosce `folder_id`: i file restano dov'erano nel DB, ma lui li vede tutti
  alla radice, e le cartelle restano nel DB senza che nessuno le mostri. La
  discesa del CODICE è sicura: l'indice nuovo resta, e il codice di prima non
  lo contraddice (il suo nome libero guarda tutto il progetto, quindi è più
  severo). ⚠️ **Non** fare il DROP della colonna né ricreare l'indice di prima
  se due file caricati vivi dello stesso progetto hanno lo stesso nome in
  cartelle diverse: l'indice per progetto non si potrebbe ricreare.
  Controllo:
  ```sql
  select project_id, lower(name), count(*) from drive_files
   where deleted_at is null and source = 'upload'
   group by 1, 2 having count(*) > 1;
  ```

- **«Quale progetto? anche fuori dai candidati» (4 dic 2026)**: ramo
  `fix/scelta-progetto-visibile`. Regole in `docs/invariants/mail-calendar.md`
  («I candidati di una mail…»). Nata da una mail di produzione: la «Quale
  progetto?» proponeva solo due progetti e quello giusto non si poteva
  scegliere. Tre cambi:
  1. il server accetta come risposta qualunque progetto che chi sceglie
     vede e che non è archiviato (prima: solo i candidati della domanda);
  2. il worker, dopo la scelta, carica direttamente il progetto scelto
     invece di filtrarlo dai candidati dei destinatari;
  3. fra i candidati di una mail entrano, dopo i progetti espliciti, al più
     4 progetti che vede un destinatario full admin (prima quelli con una
     proposta della posta nello stesso thread o dallo stesso mittente negli
     ultimi 90 giorni, poi i più attivi). Gli espliciti ora sono in ordine
     di attività, non di nome. Il prompt non cambia forma: cambia solo
     QUALI progetti ci entrano, quindi una mail a un admin costa fino a 4
     candidati in più (stima: 2-3k token). Attività e storia sono una query
     sola per mail (CTE): circa 25 ms su 300 progetti, 60k task, 60k
     proposte e 100k mail, nessun indice nuovo.
  In più: una scelta su un progetto dove la mail ha già una proposta (viva
  o decisa) risponde 400 `already_in_project`; nelle riunioni il progetto
  dell'evento si carica direttamente, fuori dal tetto dei candidati; l'MCP
  (`decide_mail_proposal`, `list_mail_proposals`) lo dice, con un changeset.
  Nessuna migrazione, nessuna env, nessun `notification_kind` nuovo. La
  scelta di un progetto fuori dai candidati dalla card arriva con la PR del
  renderer («Another project…»), separata.
  **Ordine**: `server` e `worker` (in qualunque ordine fra loro; il worker
  con le regole di sempre: nessun riavvio con lavoro dell'agente o
  generazioni Docs in corso), POI `caddy` quando c'è la PR del renderer.
  **Controllo dopo il deploy**: una «Quale progetto?» risposta con un
  progetto fuori dalle opzioni (dall'MCP, o dalla card quando c'è la PR del
  renderer) produce, al giro dopo, la proposta per quel progetto:
  ```sql
  select m.id, m.project_id, ep.project_id as proposta, ep.status, ep.created_at
    from email_messages m
    join email_proposals ep on ep.email_message_id = m.id
   where m.project_id is not null and ep.created_at > '<deploy>'
   order by ep.created_at desc limit 10;
  ```
  `proposta` deve coincidere con `project_id`.
  **Rollback**: `server` e `worker` scendono senza pulizie. Sotto il worker
  di prima una mail già rimessa in coda con un progetto scelto FUORI dai
  candidati dei destinatari si classifica senza proposte (il filtro di
  prima); il server di prima torna a rifiutare quelle scelte con
  `invalid_target`.
- **«Clienti di progetto» (4 dic 2026, fetta 2 di clienti e cartelle del
  Drive)**: ramo `feat/clienti-progetto`, DOPO «Cartelle nel Drive» (la 0258
  vuole la 0257). Regole in `docs/invariants/project-clients.md`. Migrazione
  **0258** (`project_clients`, `project_client_contacts`, FK di
  `drive_folders.client_id`, `client_id` su `tickets` e `backlog_items` con
  FK composta sul progetto). Nessuna env. Rotte nuove sotto
  `/api/projects/:projectId/clients` (azioni `clients.*`); `clientId` su
  task e richieste, `clientIds` nel filtro delle task, `clientId`
  nell'elenco delle richieste. Changeset per `@stubwise/mcp` e
  `@stubwise/claude-plugin` (`update_task`, `list_tasks`,
  `list_task_fields`): esce col giro di Release dopo la CI verde.
  **Ordine**: backup del DB; `server` (healthy, migrazione applicata); poi
  `caddy`. Il worker non cambia.
  Controllo:
  ```sql
  select count(*) from project_clients;
  select conname from pg_constraint where conname in ('tickets_client_fk', 'backlog_items_client_fk');
  ```
  **Rollback**: `caddy` e `server` scendono INSIEME; le colonne e le tabelle
  restano e il codice di prima non le legge. Prima della discesa:
  ⚠️ (precauzione) nessun codice di prima cambia `project_id` di una task o
  di una richiesta, ma uno script o un intervento a mano che lo facesse su
  una voce con cliente fallirebbe sulla FK composta (23503). Se serve, si
  azzerano le etichette (si perde solo quella):
  ```sql
  update tickets set client_id = null where client_id is not null;
  update backlog_items set client_id = null where client_id is not null;
  ```
  ⚠️ il server di prima valida il `type` delle voci del registro con
  `z.enum(CHANGE_LOG_KINDS)` (`changeEntrySchema`): una voce
  `project.client_*` farebbe fallire la pagina del registro. Si tolgono
  (si perde la storia delle modifiche dei clienti):
  Il registro è solo in aggiunta (trigger `change_log_append_only_row`,
  0187): la pulizia va fatta col trigger sospeso, in una transazione.
  ```sql
  begin;
  alter table change_log disable trigger change_log_append_only_row;
  delete from change_log where type like 'project.client_%';
  alter table change_log enable trigger change_log_append_only_row;
  commit;
  ```
- **«API pubbliche, fetta 1: chiavi» (7 dic 2026)**: ramo `pr/api-chiavi`.
  Regole in `docs/invariants/api-keys.md`. Migrazione **0259**
  (`users.is_api_key`, `api_keys`, `api_key_projects`, ruolo d'istanza
  `api_key_base`, vista `project_access` ricreata con la fonte `api_key`,
  CHECK di `change_log.actor_kind` con `api_key`, trigger
  `users_default_department` che salta gli utenti di servizio). Nessuna
  env. Rotte nuove sotto `/api/api-keys` e `/api/projects/:projectId/api-keys`;
  le chiavi chiamano solo le rotte pubbliche (le altre: 403
  `api_key_not_allowed`). Niente changeset: le azioni `apiKeys.*` arrivano
  all'MCP dal catalogo del server. **Nessun annuncio** ai colleghi: la guida
  «API» esce con la fetta 2, il messaggio dopo la 3.
  **Ordine**: backup del DB; `server` (healthy, migrazione applicata);
  `worker` (`@stubwise/notifications` cambia destinatari e assegnatari;
  senza lavoro vivo, «Worker fail-on-restart»); `caddy`.
  Controllo:
  ```sql
  select preset_key, permissions from roles where preset_key = 'api_key_base';
  select count(*) from project_access where source = 'api_key';
  select pg_get_constraintdef(oid) from pg_constraint where conname = 'change_log_actor_kind_chk';
  ```
  **Rollback** — prima della discesa, con le chiavi revocate (il codice di
  prima conterebbe le righe `api_key` della vista come persone) e il
  registro ripulito (il server di prima valida `actor.kind` e `type` con un
  enum chiuso: la pagina del registro fallirebbe). Il registro è solo in
  aggiunta: il trigger va sospeso nella transazione.
  ```sql
  begin;
  update api_keys set revoked_at = now() where revoked_at is null;
  update users set deactivated_at = now() where is_api_key and deactivated_at is null;
  alter table change_log disable trigger change_log_append_only_row;
  update change_log set actor_kind = 'user' where actor_kind = 'api_key';
  delete from change_log where type like 'api_key.%' or type like 'project.api_key_%';
  alter table change_log enable trigger change_log_append_only_row;
  commit;
  ```
  Poi `caddy` e `server` insieme, poi `worker`. Restano visibili, innocui:
  gli utenti di servizio come persone disattivate in People e il ruolo
  «Stubwise API key…» in Ruoli. La 0259 non si annulla: colonne, tabelle e
  vista restano, e il codice di prima non le legge (una vista con righe
  `api_key` di chiavi revocate non ne ha).
- **«API pubbliche, fetta 2: compatibilità e guida» (7 dic 2026)**: ramo
  `pr/api-compat`, DOPO la fetta 1. Regole in
  `docs/invariants/public-api.md`. Nessuna migrazione, nessuna env
  (`STUBWISE_STRICT_RESPONSES` è solo dei test: MAI in `.env`), nessun
  changeset (l'MCP non cambia).
  **Ordine**: `server` (gli schemi di risposta, i codici d'errore, gli header
  di deprecazione, lo schema `DataField` nella spec), poi `caddy` (la guida:
  la sezione «API» costruita dalla copia congelata `docs/api/`).
  Controllo:
  ```sh
  curl -s <istanza>/api/nope        # {"code":"route_not_found",…}
  docker exec stubwise-caddy-1 sh -c 'grep -rl "api_key_not_allowed" /srv/docs'
  curl -sI <istanza>/guide/openapi.json   # 200
  ```
  Nessun annuncio ai colleghi prima della fetta 3.
  **Rollback**: `server` e `caddy` scendono ognuno da solo, senza pulizie: il
  server di prima risponde senza i codici nuovi e senza filtrare le risposte;
  la guida di prima torna al riferimento intero.
- **«Webhook in uscita anti-SSRF» (7 dic 2026, fetta 3 di «API pubbliche»,
  decisione del maintainer)**: ramo `pr/api-webhook`. I webhook in uscita
  d'istanza (Impostazioni → Webhook) passano dal client condiviso coi webhook
  delle chiavi (`postPublicHttps` di `@stubwise/notifications`): solo `https`
  sulla 443, DNS risolto dal server e solo su indirizzi pubblici
  (connessione all'IP controllato), nessun redirect seguito. Creare o
  modificare un webhook verso un indirizzo interno, `localhost`, una porta
  diversa da 443 o con credenziali nell'URL risponde 400 `url_not_public`.
  ⚠️ **Un webhook GIÀ salvato verso un indirizzo interno smette di
  consegnare** (le consegne falliscono e vanno in errore come oggi): «Prova»
  nelle Impostazioni lo mostra. Prima del deploy, per vederli:
  ```sql
  select id, name, url from outgoing_webhooks
   where url !~* '^https://' or url ~* '^https://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|169\.254\.|\[)' or url ~ '^https://[^/]+:[0-9]+';
  ```
  Nessuna migrazione, nessuna env. **Ordine**: `server` e `worker` (il worker
  consegna, il server fa la prova). **Rollback**: scendono senza pulizie.
- **«Webhook delle chiavi API» (7 dic 2026, fetta 3 delle API pubbliche)**:
  ramo `pr/api-webhook`, DOPO la fetta 1 (0259). Regole in
  `docs/invariants/api-webhooks.md`. Migrazioni **0260** (`data_events`,
  `api_key_webhooks`, `api_key_webhook_deliveries`, `data_publish_event` e i
  trigger su task, richieste, commenti, pagine Docs, documenti di prodotto,
  rilasci e note) e **0261** (il solo `ADD VALUE` di `notification_kind`
  `api_key.webhook_disabled`). Env nuove del worker: `KEY_WEBHOOKS_POLL_SECONDS`
  (default 5, 0 = spento) e `WEBHOOK_SERVER_URL` (default
  `http://server:3000`, il server da cui il worker chiede i payload come la
  chiave). Changeset `@stubwise/mcp` + `@stubwise/claude-plugin` (chiavi e
  webhook nel catalogo; esce col giro di Release dopo la CI verde). Nella
  stessa PR: i webhook in uscita d'istanza passano dal client anti-SSRF (voce
  «Webhook in uscita anti-SSRF» qui sopra).
  **Ordine**: backup del DB; `server` (healthy, migrazioni applicate);
  `worker` (la consegna non tiene lavoro lungo: un riavvio rifà al più una
  POST già partita, e chi riceve deduplica su `id`; le regole di sempre per
  il resto del worker); `caddy`.
  Controllo: la coda resta vicina a zero, e le consegne escono.
  ```sql
  select count(*) from data_events where dispatched_at is null;
  select status, count(*) from api_key_webhook_deliveries where created_at > now() - interval '1 hour' group by status;
  ```
  **Rollback**: prima `worker` (si ferma la consegna), poi `server` e `caddy`
  INSIEME. Prima della discesa, in una transazione (il registro è solo in
  aggiunta: il trigger si sospende e si riaccende):
  ```sql
  begin;
  -- I trigger restano e, senza webhook accesi, non scrivono niente.
  update api_key_webhooks set enabled = false;
  -- ⚠️ Un notification_kind nuovo rende NON sicuro scendere sul server (500 su /api/inbox).
  delete from notifications where kind = 'api_key.webhook_disabled';
  -- ⚠️ Il server di prima valida i kind del registro con un enum chiuso.
  alter table change_log disable trigger change_log_append_only_row;
  delete from change_log where type like 'api_key.webhook_%' or type like 'project.api_key_webhook_%';
  alter table change_log enable trigger change_log_append_only_row;
  commit;
  ```
  Le migrazioni non si annullano: tabelle e trigger restano, innocui.

- **«Proposte superate» (9 dic 2026)**: ramo `pr/proposte-superate`.
  Design `docs/plans/2026-12-09-proposte-superate-design.md`, piano accanto;
  regole in `docs/invariants/closures.md` (sezioni «La rilettura delle
  risposte», «I rilasci sulle proposte», «Il backfill»). Tre parti:
  - A: una proposta nata tardi rilegge le risposte già classificate del thread
    (operazione `mail_reread`, dopo la pubblicazione) e si chiude da sola
    come «Già fatta» se una la dice fatta;
  - B: il backfill vede le proposte nate tardi e le mail inviate prima della
    #188;
  - C: la nota di rilascio propone anche le proposte della posta aperte
    («Sembra fatta · rilascio» sulla card della proposta, `seemsDoneBy`
    derivato a lettura).

  Migrazione **0262**: solo i CHECK `agent_runs_operation_chk` e
  `ai_model_settings_operation_chk` con `mail_reread`. Nessuna env (il
  modello della rilettura segue `GMAIL_MODEL`), nessun changeset. La copia
  congelata dell'API cambia: l'enum delle operazioni di
  `/api/settings/models`.

  **Ordine**:
  1. backup del DB;
  2. `server` (0262), poi aspetta che sia healthy;
  3. `worker`, senza lavoro vivo («Worker fail-on-restart»);
  4. `caddy`.

  **Dopo il deploy, prima del giro notturno delle 02:00** (una card di
  rilascio sulle proposte non ferma più il backfill, ma la lista da
  approvare cambierebbe):
  ```sh
  docker compose exec worker node dist/closures/backfill.js --dry
  ```
  La lista va al maintainer, compreso «dipende dall'ammissione della mail
  inviata prima della #188». Al suo sì, lo stesso comando senza `--dry`.
  L'id del giro è stampato in testa.

  **Controllo**:
  ```sql
  -- righe dei rilasci sulle proposte: solo suggested/applied/dismissed, nessuna card a sé
  select state, count(*) from closures where target_kind = 'email_proposal' and source = 'release' group by 1;
  -- mail ammesse dal giro del backfill
  select count(*) from email_messages where outcome->>'type' = 'admitted_by_backfill';
  ```

  **Rollback del giro del backfill** (prima, o senza scendere d'immagine):
  il rollback del giro della voce «Chiusure automatiche» per `closures` e
  proposte, poi le mail ammesse:
  ```sql
  update email_messages
     set admitted = false, classification_state = null, status = 'new', outcome = null
   where outcome->>'type' = 'admitted_by_backfill'
     and outcome->>'backfillRunId' = '<id del giro>';
  ```

  **Rollback dell'immagine**: `worker` prima, poi `server` e `caddy`
  insieme. ⚠️ Prima della discesa del server, le righe `suggested` sulle
  proposte vanno chiuse, altrimenti il server di prima le mostrerebbe come
  card «Sembra fatta» a sé:
  ```sql
  update closures set state = 'dismissed', decided_at = now()
   where target_kind = 'email_proposal' and state = 'suggested';
  ```
  La 0262 non si annulla: il CHECK allargato è innocuo, e le righe
  `agent_runs` `mail_reread` restano.

- **«Il titolo delle proposte per le chiusure» (9 dic 2026)**: ramo
  `fix/titolo-proposte-chiusure`. Quando il modello decide se una mail, la
  rilettura, il backfill o la nota di rilascio chiudono una proposta della
  posta, la vede con le sue azioni («task: …», «request: …», …) seguite dal
  riassunto della mail come contesto (`proposalClosureTitle` in
  `packages/db/src/closures.ts`, tetto 400), non più col solo riassunto
  tagliato a 200. Regola in `docs/invariants/closures.md`, sezione della
  posta. Nessuna migrazione, nessuna env, nessun changeset, API invariata.

  **Ordine**: `worker` (senza lavoro vivo, «Worker fail-on-restart»), poi
  `server` (la funzione sta in `packages/db`, che il server include: nessun
  comportamento suo cambia, ma l'immagine resta allineata). Niente caddy.

  **Dopo il deploy**: il backfill mirato sui progetti con proposte rimaste
  aperte per questo difetto, prima in prova:
  ```sh
  docker compose exec worker node dist/closures/backfill.js --dry --project <CODICE>
  ```
  La lista va al maintainer; al suo sì, lo stesso comando senza `--dry`.

  **Rollback**: scendere d'immagine su `worker` e `server` è sicuro, nessun
  dato nuovo. Le chiusure già fatte col titolo nuovo restano (il rollback
  del giro del backfill è nella voce «Chiusure automatiche»).

- **«La confidenza delle chiusure con un perché» (9 dic 2026)**: ramo
  `fix/descrizione-proposte-chiusure`. Tre cambi a ciò che il modello
  vede e scrive quando decide se una mail, la rilettura, il backfill o la
  nota di rilascio chiudono una voce:
  - il titolo di una proposta porta anche la descrizione di ogni azione
    (`PROPOSAL_ACTION_DETAIL_MAX` 200 per azione, tetto del titolo
    `PROPOSAL_CLOSURE_TITLE_MAX` da 400 a 900);
  - nei prompt di classificazione, rilettura e backfill il modello scrive
    un `reason` PRIMA della `confidence`: lo scarta Zod, non va in DB né
    nei log;
  - le regole della confidenza (`CLOSURE_CONFIDENCE_RULES`): una
    dichiarazione che il lavoro è fatto vale chiunque la scriva;
    «organizzato/fissato/inviato» vale solo se la voce è proprio
    organizzare, fissare o inviare quella cosa (pianificare un evento
    futuro è un piano, inviarne una parte è un passo parziale); la
    conferma del richiedente vale se dice che è FATTO, non «ok, procedi»;
    «fatto in un altro modo» vale solo se la descrizione mostrata lo
    ammette.
  Regole in `docs/invariants/closures.md`. Golden `closures` rilanciati
  col CLI pinnato, tutti verdi (esiti nel README del golden). Nessuna
  migrazione, nessuna env, nessun changeset, API invariata.

  **Ordine**: `worker` (senza lavoro vivo, «Worker fail-on-restart»), poi
  `server` (i prompt stanno nel worker, le costanti in `packages/shared` e
  `packages/db`, che il server include). Niente caddy.

  **Dopo il deploy**: il backfill sui progetti con voci rimaste aperte pur
  con un «fatto» in posta, prima in prova:
  ```sh
  docker compose exec worker node dist/closures/backfill.js --dry --project <CODICE>
  ```
  La lista va al maintainer; al suo sì, lo stesso comando senza `--dry`.

  **Rollback**: scendere d'immagine su `worker` e `server` è sicuro, nessun
  dato nuovo. Le chiusure fatte con le regole nuove restano (il rollback
  del giro del backfill è nella voce «Chiusure automatiche»).

- **«Chiusure fra thread e per azione» (9 dic 2026)**: ramo
  `feat/chiusure-fra-thread`, che unisce i rami `-worker` e `-app`
  (design e piano in `docs/plans/2026-12-09-chiusure-fra-thread-*.md`).
  - **Fra thread**: una mail INVIATA dal titolare in un altro thread,
    successiva all'origine e con il progetto fra i suoi `scope_project_ids`,
    può chiudere una proposta (il titolare deve esserne destinatario), una
    task (`tickets.edit`) o una richiesta (`backlog.edit`).
    - Candidate degli ultimi 30 giorni: 10 proposte, 10 task e 5 richieste.
    - Freni: al più 1 voce chiusa fra thread per mail; due voci high → nessuna
      chiusura (tolti il 10 dic 2026, voce «Chiusure senza tetti»).
    - Un caso incerto diventa «Sembra fatta · mail» sulla card o una card di
      Decide. Vale anche nello stesso thread, per scelta del maintainer.
  - **Per azione**: le azioni di una proposta si chiudono una a una (id
    `P1.1`, `X1.2`); la proposta resta aperta finché ne ha di aperte. Per
    annullare un'azione si usa il «Riapri» della voce nata da quell'azione.
  - **Regole della confidenza**: «c'è già / esiste già» detto in prima
    persona dal titolare su quella voce è esplicito; detto al condizionale
    o in modo generico resta low.
  - **«Quale progetto?» senza lavoro non nasce più**: la classificazione
    dice `uncertainWork`; con false la mail diventa `ignored` con outcome
    `{ type: "no_work" }`.
  - Regole in `docs/invariants/closures.md`; golden `closures` col CLI
    pinnato, esiti nel README del golden.

  **Migrazione 0263**, solo additiva: `email_proposals.auto_done` (jsonb) e
  `closures.action_indices` (integer[]), nullable, più
  `closures.cross_thread` (boolean, default false). Una chiusura o una card
  da una mail di un altro thread mostra mittente ed estratto solo a chi è
  fra gli indirizzi di quella mail; nello stesso thread resta la Scelta 7.
  Nessuna env. Changeset
  `mcp-azioni-fatte-da-sole` (patch di `@stubwise/mcp` e
  `@stubwise/claude-plugin`): esce con Release dopo il merge, poi si
  verifica con `npm view @stubwise/mcp version`.

  **Ordine**:
  1. backup;
  2. `server`: applica la 0263, aspettare che sia healthy. Il worker
     nomina le colonne nuove;
  3. `worker`, senza lavoro vivo («Worker fail-on-restart»);
  4. `caddy`: la card della proposta nel renderer.

  **Dopo il deploy**:
  1. Togli le card «Quale progetto?» rimaste senza lavoro. Gli id interi si
     leggono da `email_proposals`. Prima la prova, poi lo stesso comando
     senza `--dry`:
     ```sh
     docker compose exec worker node dist/google/close-choose-without-work.js --proposal <id> [--proposal <id>…] --dry
     ```
     Lo script rifiuta `not_choose`, `has_actions`, `not_open` e
     `not_found`, ed è idempotente.
  2. Il backfill sui progetti con voci chiuse in un altro thread o in
     parte: `--dry --project <CODICE>`, la lista al maintainer e, al suo
     sì, lo stesso comando senza `--dry`. Il rollback di un giro del
     backfill (passo 2b compreso) è nella voce «Chiusure automatiche».

  **Rollback**:
  - Lo script dei «Quale progetto?»:
    ```sql
    update email_proposals set status = 'proposed', outcome = null
     where id in (<id>) and outcome->>'by' = 'cleanup';
    ```
    Le card chiuse dallo script NON si riaprono da sole: si riaprono a mano
    (`notifications.status = 'open'`).
  - Scendere d'immagine NON è sicuro finché esistono righe nuove:
    - un server vecchio ignora `auto_done`, quindi mostrerebbe da confermare
      azioni già eseguite (conferma = doppioni);
    - un worker vecchio leggerebbe una riga «suggested» per azione come
      riguardante la proposta intera.
    Prima di scendere, in quest'ordine:
    1. fermare il worker (`docker compose stop worker`, senza lavoro vivo):
       finché gira può chiudere altre azioni fra la verifica e la discesa;
    2. elencare le proposte aperte con azioni già chiuse:
       ```sql
       select id, status, auto_done from email_proposals where auto_done is not null and status in ('classified', 'proposed');
       ```
       vanno al maintainer, che le decide o le ignora dall'app nuova, ancora
       su;
    3. togliere le righe che un'immagine vecchia leggerebbe male: le card
       per azione o con fonte mail, e le chiusure per azione (un server
       vecchio le mostrerebbe in «Chiuse da sole» con un «Riapri» che
       riaprirebbe la proposta intera; la traccia resta in `auto_done` e
       nelle righe `proposal:<id>` delle voci nate):
       ```sql
       delete from closures where target_kind = 'email_proposal'
          and (action_indices is not null or (state = 'suggested' and source = 'email'))
          and state in ('suggested', 'applied');
       ```
    Poi l'immagine vecchia di `worker`, e `server` e `caddy` insieme. La
    0263 non si annulla: le tre colonne (nullable o con default) sono
    innocue.

- **«Chiusure senza tetti» (10 dic 2026)**: ramo `feat/chiusure-senza-tetti`.
  Decisione del maintainer: le chiusure automatiche non hanno più tetti
  fissi, perché un thread lungo con tante proposte li riempiva da solo.
  - **Tolti**:
    - il tetto per mail (`CLOSURES_MAX_AUTO_PER_MAIL`, 2);
    - il tetto per thread (`CLOSURES_MAX_AUTO_PER_THREAD`, 2 in 24 ore);
    - i due freni fra thread della voce precedente (al più 1 voce per mail;
      due voci high → nessuna chiusura).
    Un'inviata, nello stesso thread o in un altro, chiude da sola ogni voce
    su cui il modello è `high`.
  - **Restano**:
    - solo `high` e l'interruttore `CLOSURES_AUTO`;
    - solo inviate di chi può chiudere la voce (fra thread: dopo la nascita
      e col progetto in `scope_project_ids`);
    - rivalidazione, `reopened_before`, «Lascia aperta»;
    - `CLOSURES_MAX_PER_MAIL` (5), che limita ciò che il modello dice di una
      mail, non le chiusure. Nel backfill non vale: limite noto, scritto in
      `docs/invariants/closures.md`.
  - **Backfill**: una proposta con una mail valida passa sempre dalla strada
    della posta (`applyResolutions`) con la sua confidenza vera. Un `low`, o
    un esito che non chiude, dà «Sembra fatta · mail» (riga `suggested`,
    fonte email), dove prima dava «niente». Il `--dry` dice quello che fa il
    giro vero: per azione conta e rivalida solo quell'azione, e stampa il
    motivo vero di un rifiuto.
  - Guida utente (`apps/docs`, pagina delle chiusure e self-hosting)
    aggiornata. Nessuna migrazione, nessuna env, nessun changeset, prompt
    invariato. In `packages/db` è tolta solo `countsTowardAutoCapSql`, che
    il server non usa.

  **Ordine**: `worker` (senza lavoro vivo, «Worker fail-on-restart»), poi
  `caddy` (la guida è buildata nella sua immagine). Il server non va
  ribuildato.

  **Dopo il deploy**: il backfill in prova sui progetti con voci rimaste
  aperte (BRV2 e MEE al momento del rilascio):
  ```sh
  docker compose exec worker node dist/closures/backfill.js --dry --project <CODICE>
  ```
  La lista va al maintainer; al suo sì, lo stesso comando senza `--dry`.

  **Rollback**: scendere d'immagine su `worker` e `caddy` è sicuro, anche
  separatamente: nessuna riga e nessun valore di enum nuovi. Tornano i
  tetti; le chiusure già fatte oltre i vecchi tetti restano, e si riaprono
  con «Riapri» se serve. Le righe `suggested` scritte da un giro del
  backfill si tolgono col rollback per `backfill_run_id` della voce
  «Chiusure automatiche».

- **«Date e fonti delle proposte» (10 dic 2026)**: ramo
  `feat/proposte-date-fonti`. Sulle card delle proposte della posta (Home
  e Posta del desktop) e in `list_mail_proposals` dell'MCP:
  - «Creata il … · aggiornata il …». `chainCreatedAt` (campo nuovo) è la
    nascita della catena delle proposte superate, stesso progetto, al più
    20 passaggi. `createdAt` resta la riga, e l'ordine di «Da decidere» non
    cambia. «Aggiornata» (`updatedAt`) prende il massimo fra la proposta che
    ne supera altre, gli `at` di `auto_done` e la `decidedAt` delle
    chiusure applicate. Un «Edit» o un «Sembra fatta» non contano.
  - Le fonti (`sources`) in ordine di data: mail d'origine, mail
    precedenti, mail che hanno chiuso azioni o la proposta, «Sembra fatta»,
    rilasci. Il clic apre la conversazione su quel messaggio
    (`/mail/<thread>?message=<id>`) o il rilascio.
  - Tutto è derivato a lettura: compare anche sulle card vecchie, e non c'è
    nessuna scrittura nuova. Privacy in `docs/invariants/mail-calendar.md`,
    voce «Date e fonti»: mittente e oggetto solo ai destinatari (fra thread,
    a chi è fra gli indirizzi della mail); agli altri, admin compresi, «Una
    mail» con data e ora; il link solo a chi ha la sua copia della mail.
  - Nessuna migrazione, nessuna env. Il changeset `mcp-date-fonti-proposte`
    fa uscire una patch di `@stubwise/mcp` e `@stubwise/claude-plugin`.

  **Ordine**: `server`, poi `caddy` (il renderer del desktop).
  Il worker non va toccato. Dopo il merge verifica che Release abbia
  pubblicato la nuova versione (`npm view @stubwise/mcp version`).
  L'app desktop impacchettata si rifà a mano (`package:mac`), se serve.

  **Rollback**: scendere d'immagine su `server` e `caddy`, insieme, è
  sicuro: nessuna riga e nessun valore di enum nuovi. Un desktop nuovo
  contro un server vecchio mostra solo «Creata» con la data della riga,
  senza «aggiornata» né fonti, perché i campi hanno un default. Il plugin già uscito non si ritira: con un server vecchio
  l'MCP mostra solo «creata» con la data della riga.

- **«La scelta del progetto con il suo contesto» (10 dic 2026)**: ramo
  `fix/card-scelta-progetto-fuso`. Due correzioni del desktop:
  - La card «Quale progetto?» (azione `chooseProject`) aveva solo la
    domanda e i bottoni: in Home non si capiva a quale mail si riferisse.
    Ora mostra il riassunto della classificazione, le fonti con la mail
    d'origine, «Mostra cosa ha letto Stubwise» e il menu, senza «Sposta».
    Il campo nuovo `summary` (string|null, default null) arriva da
    `classification.summary` SOLO sulle «Quale progetto?», solo a chi vede
    l'estratto e tutti i candidati; altrimenti è null (regola in
    `docs/invariants/mail-calendar.md`). Lo mostrano la card del desktop e
    `list_mail_proposals` dell'MCP.
  - Fuso degli orari: il desktop formattava tutto in UTC, convenzione del
    prototipo, quindi nell'app vera l'ora era indietro di un'ora in
    Italia. `DISPLAY_TIME_ZONE` di `@backend/clock` vale "UTC" nel
    prototipo e nei test e il fuso locale nell'app vera. Lo usano
    `formatDateTime`/`formatDate`. I giorni senza ora e gli all-day del
    calendario restano in UTC. Gli altri formatter con orari arrivano con
    una PR a parte.
  - Nessuna migrazione, nessuna env. Il changeset fa uscire una patch di
    `@stubwise/mcp` e `@stubwise/claude-plugin`.

  **Ordine**: `server`, poi `caddy`. Il worker non va toccato. Dopo il
  merge verifica che Release abbia pubblicato la nuova versione (`npm view
  @stubwise/mcp version`). L'app desktop impacchettata si rifà a mano
  (`package:mac`), se serve.

  **Rollback**: scendere d'immagine su `server` e `caddy`, insieme, è
  sicuro: nessuna riga e nessun valore di enum nuovi. Un desktop nuovo con
  un server vecchio mostra la card senza riassunto (il campo ha un
  default), con fonti ed estratto. Il plugin già uscito non si ritira.

- **«Gli orari nel fuso di chi guarda» (10 dic 2026)**: ramo
  `fix/orari-fuso-locale`, sopra la voce precedente, e va in produzione
  insieme a lei. Nell'app vera tutti gli istanti del desktop si leggono
  nel fuso locale di chi guarda: Posta, chat, amministrazione, Drive,
  timeline del progetto, doc, conversazione di Claude, rilasci,
  automazioni, accesso, export, più il formatter i18n `instant`. Anche
  «oggi», «ieri» e i gruppi per giorno usano quel giorno, e i separatori
  si ridisegnano alla mezzanotte locale (`useDisplayToday`). Restano in
  UTC gli all-day e i giorni del calendario, le date senza ora, le
  scadenze e il mese del budget; la settimana resta di Roma. Il prototipo
  e i test restano in UTC (`DISPLAY_TIME_ZONE`).
  - Limite noto: un `dueDate` con orario che arrivi dalla classificazione
    del worker (`z.string()` libero) a ovest di UTC si legge come il
    giorno prima, perché la data si riconosce dalla lunghezza.
  - Solo renderer: niente server, migrazioni, env o changeset.

  **Ordine**: `caddy`, dopo (o insieme a) la voce precedente. L'app
  desktop impacchettata si rifà a mano (`package:mac`), se serve.

  **Rollback**: scendere d'immagine su `caddy` è sicuro e riporta gli
  orari in UTC.

- **«Rimandare alle 9 di chi guarda» (10 dic 2026)**: ramo
  `feat/snooze-ora-locale`. «Rimanda a domani» e «fra tre giorni» del
  desktop scattavano 24 ore o 3 giorni dopo il clic, perché il server
  calcolava `now() + 24 hours`. Ora `POST /api/inbox/:id/snooze` accetta
  in `until`, oltre alle durate `1h`/`tomorrow`/`3d`, un istante ISO col
  fuso: futuro ed entro 30 giorni (`SNOOZE_MAX_DAYS`, misurati con
  l'orologio del DB), altrimenti 400 `invalid_until`. L'app vera manda le
  09:00 locali del giorno scelto; «un'ora» resta `1h`. Mobile, MCP e
  Slack continuano a mandare le durate: il cambio è additivo.
  - Nessuna migrazione, nessuna env, nessun changeset.

  **Ordine**: `server`, poi `caddy`. Un desktop nuovo contro un server
  vecchio prende 400 su «domani» e «fra tre giorni». Il worker non va
  toccato.

  **Rollback**: `server` e `caddy` scendono insieme, ed è sicuro: i
  rinvii già salvati sono istanti come prima. Non scendere col solo
  server, per il 400 detto sopra.

- **«Cambiare il codice di un progetto» (10 dic 2026)**: ramo
  `feat/codice-progetto`. Nelle impostazioni del progetto del desktop il
  campo «Code» è modificabile da chi ha `project.settings.manage`. I
  codici vecchi restano come alias:
  - i link con il codice vecchio (`/projects/BRV2/…`, `BRV2-12` nel testo,
    URL nelle notifiche già inviate) aprono il progetto, e il desktop
    porta l'indirizzo su quello nuovo;
  - un alias non si può riusare per un altro progetto (409 `code_taken`,
    anche alla creazione), ma il progetto può tornare al suo codice
    vecchio;
  - la PATCH riscrive nella stessa transazione i prefissi di
    `automations.code` (`<PRJ>-A<n>`), `releases.code` (`<PRJ>-V<n>`) e
    `closures.source_code`;
  - l'alias di un progetto che chi guarda non vede risponde 404;
  - con l'eliminazione del progetto gli alias se ne vanno (ON DELETE
    CASCADE), come il suo codice.

  **Migrazione 0264** (`project_code_aliases`), additiva: tabella, due
  trigger di unicità fra codici attuali e alias, sotto l'advisory lock di
  `stubwise_next_project_code`, che ora salta gli alias. Nessun enum,
  nessuna env, nessun changeset: `projects.update` dell'MCP accetta già
  il codice.

  I trigger riscrivono in un prefisso alias il codice di un rilascio, di
  un'automazione o della fonte di una chiusura scritti mentre il codice
  cambia. Chi blocca quelle righe e poi inserisce prende per primo il lock
  condiviso (`holdProjectCodes`); la PATCH prende l'esclusivo, solo se il
  codice cambia davvero. L'ordine dei lock è scritto in testa alla 0264.

  **Ordine**: backup del DB, poi `server` (applica la 0264 all'avvio),
  poi `worker` e `caddy`. Il worker serve davvero: `handlePush` prende il
  lock per primo, e senza un force push durante un cambio di codice può
  andare in deadlock. Riavvialo senza lavoro dell'agente in corso
  (controllo d'inattività).

  **Rollback**: `server`, `worker` e `caddy` scendono insieme, e la tabella resta
  (un server vecchio la ignora). Un codice già cambiato resta, ma i link
  col codice vecchio tornano a non aprirsi. Trigger e funzione restano
  nel DB, quindi anche un server vecchio rifiuta un codice vecchio
  (`code_taken`).
  Prima di scendere, se c'è un alias:
  `select code, project_id from project_code_aliases;`.

  **Limite noto**: un messaggio di chat che cita «OLD-12», modificato
  dopo il cambio, può perdere la citazione.

- **«Il sito comodo dal telefono, tappa 1: il guscio» (11 dic 2026)**: ramo
  `feat/web-mobile-tappa1`, PR #208. Design
  `docs/plans/2026-12-10-web-mobile-design.md`, piano della tappa accanto.
  Sotto i 900 px di larghezza (`COMPACT_QUERY`, variante CSS `compact:`)
  il renderer mostra il formato compatto:
  - barra in basso (Home, Posta, Chat, Progetti, Altro) con i pallini del
    binario; sparisce con la tastiera aperta;
  - testata con ‹, titolo, Claude, ricerca e campanella; ▾ sul titolo apre
    la colonna di oggi (provvisorio, fino alle tappe 2–5);
  - pagina Altro (`/more`, sopra la soglia rimanda alla Home);
  - pillole delle sezioni dentro un progetto;
  - pannelli di dettaglio, dialoghi, palette, notifiche e riquadro di
    Claude a tutto schermo; nel compatto chiudere torna indietro nella
    cronologia.

  Sopra i 900 px non cambia niente; l'app desktop (Electron, larghezza
  minima 1024) non vede mai il formato compatto.

  **Solo `caddy`.** Nessuna migrazione, nessuna env, nessun changeset.
  L'app desktop installata non cambia (non può scendere sotto i 1024 px).

  **Rollback**: discesa d'immagine di `caddy` sicura.

  **Limiti noti** (nel registro dei rimandi):
  - attraversare la soglia (ruotare il telefono, stringere la finestra)
    rimonta la pagina: indirizzo e pannello restano, il testo non salvato
    si perde;
  - Home, Drive del progetto e `/vault` sforano ancora un po' in
    larghezza (tappe 2, 4, 5);
  - il piede dei dialoghi resta in fondo;
  - dentro un progetto ci sono due campanelle che si somigliano (tappa 2).

- **«Il sito comodo dal telefono, tappa 2: il lavoro di ogni giorno» (11
  dic 2026)**: ramo `feat/web-mobile-tappa2`, PR #209. Piano
  `docs/plans/2026-12-11-web-mobile-tappa2-plan.md`. Sotto i 900 px:
  - Tasks a elenco raggruppato per stato e My week per giorno, con
    «⋯ → Sposta in…/Sposta a…» al posto del trascinamento;
  - Home a schede, editor con «Sposta su/giù»;
  - dettaglio di task e richieste su una colonna, controlli sempre visibili;
  - Posta con la scelta della casella fra i filtri e la risposta a tutto
    schermo; Chat che parte dall'elenco dei canali, azioni del messaggio
    in «⋯»;
  - Overview a schede; una sola campanella nel progetto (gli avvisi stanno
    nel «⋯» del progetto);
  - campi di testo a 16 px (niente zoom di iOS sul fuoco), regola solo
    sotto la soglia;
  - Claude resta aperto attraversando la soglia (rotazione del telefono).

  Sopra i 900 px non cambia niente.

  **Solo `caddy`.** Nessuna migrazione, nessuna env, nessun changeset.

  **Rollback**: discesa d'immagine di `caddy` sicura.

  **Limiti noti** (nel registro dei rimandi):
  - attraversando la soglia le pagine si rimontano ancora (indirizzo,
    pannello e Claude restano; lo stato locale della pagina no);
  - l'azione principale dei dialoghi resta in fondo al foglio (tappa 5);
  - J/K con una tastiera esterna seguono l'ordine piatto, non i gruppi;
  - Drive del progetto e `/vault` sforano ancora in larghezza (tappe 4, 5).

- **«Il sito comodo dal telefono, tappa 3: pianificare» (11 dic 2026)**:
  ramo `feat/web-mobile-tappa3`, PR #210. Piano
  `docs/plans/2026-12-11-web-mobile-tappa3-plan.md`. Sotto i 900 px:
  - le due Planning mostrano una settimana alla volta (pillole delle
    settimane in testa, persone una sotto l'altra), «To plan» come elenco
    a sé e «⋯ → Plan for…» al posto del trascinamento;
  - il Calendario parte dalla vista giorno; il mese, i calendari e le
    serie stanno nel foglio «Choose a day» aperto dal titolo; «Move to…»
    anche dal dettaglio dell'evento.

  Corregge anche la tappa 1: dal telefono le pagine `/p/*` erano larghe
  più di 1000 px (uno sr-only delle pillole del progetto). Sopra i 900 px
  non cambia niente.

  **Solo `caddy`.** Nessuna migrazione, nessuna env, nessun changeset.

  **Rollback**: discesa d'immagine di `caddy` sicura (tornando alla tappa 2
  ritorna anche la larghezza eccessiva di `/p/*` sul telefono).

  **Limiti noti** (nel registro dei rimandi):
  - niente vista agenda: dal telefono si parte dal giorno;
  - nel Calendario il trascinamento col dito resta;
  - Esc con due fogli impilati, selettore delle settimane non sticky.

- **«Il sito comodo dal telefono, tappa 4: il resto del progetto» (11 dic 2026)**:
  ramo `feat/web-mobile-tappa4`, PR #211. Piano
  `docs/plans/2026-12-11-web-mobile-tappa4-plan.md`. Sotto i 900 px:
  - Drive, Releases, Servers (anche `/admin/servers/:id`), sorgenti e
    clienti delle Automazioni diventano schede con un «⋯» da 44 px;
    `/p/STW/drive` esce da `KNOWN_WIDE` (resta `/vault`, tappa 5);
  - alberi dei Docs, editor a blocchi e costruttore delle Automazioni
    perdono il trascinamento: Move up/down, Indent/Outdent, Turn into,
    Add after e Move to stanno nei menu «⋯»/⋮⋮, sempre in vista;
  - il costruttore perde il minimo di 520 px; Support ha i bersagli da
    44 px. Nessuna funzione nuova.

  `check:compact` sceglie ora la persona dalla pagina Altro (Roberta) per
  le rotte che la persona di default non vede. Sopra i 900 px non cambia
  niente, salvo la barra del server che sul Mac scorreva di 1 px.

  Gli stili condivisi dei bottoni hanno un minimo di 44 px nel compatto:
  vale anche per Posta, Chat, Tasks e Calendario (tappe 2–3), dove i
  bottoni diventano solo più alti. `check:compact` misura i bersagli e
  fallisce sotto i 44 px sulle rotte della tappa 4; sulle tappe 1–3 per ora
  è solo un indicatore.

  **Solo `caddy`.** Nessuna migrazione, nessuna env, nessun changeset.

  **Rollback**: discesa d'immagine di `caddy` sicura (tornando alla tappa 3
  il Drive e i dettagli di server e automazione tornano più larghi dello
  schermo).

  **Limiti noti** (nel registro dei rimandi):
  - l'Annulla dei Docs dal telefono è solo il gesto di iOS, come sul Mac
    (⌘Z) non c'è un bottone;
  - nell'editor le due corsie lasciano al testo circa 270 px;
  - la tabella dei servizi del server scorre invece di diventare schede;
  - la testata del costruttore non resta in alto; i riquadri «Prototype
    only» stanno sopra la barra.

- **«Il sito comodo dal telefono, tappa 5: configurazione, Cassaforte e ingresso» (14 dic 2026)**:
  ramo `feat/web-mobile-tappa5`, PR #212. Piano
  `docs/plans/2026-12-14-web-mobile-tappa5-plan.md`. Ultima tappa. Sotto i
  900 px:
  - Preferenze, Admin e Settings del progetto: le sezioni sono il primo
    livello (elenco a tutto schermo, ‹ per tornare); Ruoli e provider
    dell'AI a schede; interruttori, «⋯» e Copy a 44 px;
  - Cassaforte (`/vault`, Credentials) a schede, solo ordine visivo (DOM e
    tastiera invariati); ‹ di `?credential=`/`?pending=` torna all'elenco
    (`useCloseToParent`, solo navigazione); `vault.html` e pagine di
    ingresso solo classi (campi dei codici del secondo fattore a 16 px);
  - i dialoghi: il piede segue la tastiera (`visualViewport`, solo in
    `Dialog.tsx`), scelta dell'utente del 14 dic 2026;
  - tappe 1–3 portate a 44 px: il mese del Calendario mostra gli eventi a
    puntini e la cella intera apre il giorno; l'editor della Home perde la
    maniglia (restano Move up/down).

  Nessuna logica di Cassaforte, chiavi, reveal o login toccata.
  `check:compact` ora è severo ovunque (niente più `KNOWN_WIDE` né
  `STRICT_TARGETS`); `data-touch-exempt` solo dove la misura è una durata.
  Sopra i 900 px non cambia niente.

  **Solo `caddy`.** Nessuna migrazione, nessuna env, nessun changeset.

  **Rollback**: discesa d'immagine di `caddy` sicura (tornando alla tappa 4
  `/vault` torna più largo dello schermo e i dialoghi tornano sotto la
  tastiera).

  **Dopo il deploy**: provare dall'iPhone vero che, aprendo un dialogo con
  un campo, il piede con i bottoni resti sopra la tastiera (non si
  verifica in Playwright).

  **Limiti noti** (nel registro dei rimandi): mese a puntini (un evento si
  apre in due tocchi), `data-touch-exempt`, il ▾ di Drive, Automazioni e
  Docs.

- **«Sviluppo prodotti, fetta 1a: i tipi di task del progetto» (14 dic 2026)**:
  PR #215. Design §A di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`, regole
  `docs/invariants/task-types.md`. Tabella `project_task_types`,
  `tickets.task_type_id` con FK composta sul progetto e trigger
  `tickets_task_type` che azzera il tipo quando `type <> 'task'`; rotte
  `/api/projects/:id/task-types` (crea, rinomina, archivia, riordina con
  `project.settings.manage`), tipo su `/api/tasks` e `/api/tickets`, filtro
  `taskTypeIds` e `groupBy=taskType`; MCP e desktop.

  **Migrazione 0265, additiva con un trigger nuovo** (e `taskType` nei
  campi pubblici di `tickets_data_event`, CHECK di `task_filters.group_by`
  allargato). Nessuna env. Changeset di `@stubwise/mcp` e
  `@stubwise/claude-plugin`: dopo il merge verificare Release
  (`npm view @stubwise/mcp version` e il commit di versione su `main`).

  **Ordine**: backup del DB, poi **`server`** (healthy e 0265 applicata),
  poi **`caddy`**. Il worker non cambia (il trigger vale anche per le sue
  scritture di `type`).

  **Rollback**: discesa d'immagine del server sicura con la colonna
  presente, a UNA condizione: un filtro salvato con `group_by = 'taskType'`
  fa fallire `/api/filters` sul server vecchio. Prima di scendere:
  `update task_filters set group_by = 'none' where group_by = 'taskType';`.
  Caddy scende **insieme** al server. Tabella, colonna e trigger restano,
  inerti: non si toglie la migrazione.

- **«Sviluppo prodotti, fetta 1b: le definizioni dei campi personalizzati» (14 dic 2026)**:
  PR #216. Design §B di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`, regole
  `docs/invariants/custom-fields.md`. Tabelle `custom_field_groups`
  (bersaglio: i traguardi o un tipo di task) e `custom_fields`; lettura
  `GET /api/projects/:id/fields`, scritture con `project.settings.manage`;
  sezione «Fields» nelle impostazioni del progetto. Nessun valore: arrivano
  con la 1c.

  **Migrazione 0266, solo additiva** (due tabelle). Nessuna env, nessun
  changeset (l'MCP usa le azioni del catalogo servito dal server).

  **Ordine**: backup del DB, poi **`server`** (healthy e 0266 applicata),
  poi **`caddy`**. Il worker non cambia.

  **Rollback**: discesa d'immagine di server e caddy sicura, insieme; le due
  tabelle restano, inerti.

- **«Sviluppo prodotti, fetta 1c: i valori dei campi personalizzati sulle task» (15 dic 2026)**:
  PR #217. Design §B di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`, regole
  `docs/invariants/custom-fields.md` (sezione «I valori sulle task (1c)»).
  Tabella `custom_field_values` (una riga per task e campo, il confermato e
  la bozza accanto); `PATCH /api/tasks/:ticketId/fields`, `POST …/fields/confirm`
  e `…/fields/discard` con `tickets.edit`; `GET …/fields/drafts` (contenuto
  non fidato, letto come la task); `customFields` e il segnale `draft` nella
  vista della task; sezione dei campi nel dettaglio della task. Le bozze le
  scrive solo il servizio (nessuna rotta): arriveranno dalla 4b.

  **Migrazione 0267**: additiva per la tabella e i suoi tre trigger per
  istruzione (`task.updated` con `changes: ["customFields"]`, solo quando
  cambia il confermato, uno per task e transazione); aggiunge
  `custom_field_changed` a `ticket_event_kind` (statement a sé, non usato
  nel batch) e **riscrive `tickets_data_event`**: col tipo cambiato,
  `changes` porta anche `customFields` se la task ha valori confermati.
  Nessuna env, nessun changeset (l'MCP usa le azioni del catalogo servito
  dal server: `tasks.fields.*`).

  **Ordine**: backup del DB, poi **`server`** (healthy e 0267 applicata:
  la tabella `custom_field_values` e i trigger
  `custom_field_values_data_event_*`), poi **`caddy`**. Il worker non cambia.

  **Rollback**: discesa d'immagine di server e caddy, insieme. Tabella e
  trigger restano, inerti per il server vecchio (che non scrive valori).
  Limiti accettati: il server vecchio mostra nella storia le voci
  `custom_field_changed` col nome grezzo del kind (il campo `field` è una
  stringa libera, nessun 500), e la `tickets_data_event` nuova resta nel DB
  (aggiunge `customFields` ai `changes` solo per le task con valori, che il
  server vecchio non crea).

- **«Sviluppo prodotti, fetta 1d: i valori dei campi personalizzati sui traguardi» (15 dic 2026)**:
  PR #218. Design §B di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-14-sviluppo-prodotti-1d-traguardi-plan.md`, regole
  `docs/invariants/custom-fields.md`. I valori dei gruppi «traguardi» nella
  stessa `custom_field_values` (un bersaglio: task o traguardo); rotte
  `…/api/milestones/:id/fields` (scrittura con `tickets.edit`),
  `…/fields/drafts` (non fidato) e `…/activity` (la storia dei soli campi,
  tabella `milestone_events`); `customFields` nelle risposte dei traguardi;
  la pagina del traguardo nel desktop (`/p/<codice>/milestones/<id>`).
  Nessun webhook per i traguardi (arriva con la fetta delle API).
  L'«Annulla» di un traguardo creato da Claude rifiuta se ha valori o storia.

  **Migrazione 0268**: aggiunge `milestone_id` a `custom_field_values`,
  **toglie il NOT NULL da `ticket_id`** (CHECK: esattamente un bersaglio),
  un UNIQUE `(id, project_id)` su `milestones` per la FK composta, l'enum
  `milestone_event_kind` (nasce col suo valore, niente `ADD VALUE`) e la
  tabella `milestone_events`; ridefinisce la funzione dei trigger della 0267
  perché pubblichi solo le righe con `ticket_id`. Nessuna DML, nessuna env,
  nessun changeset. Lock brevi su `milestones` e `custom_field_values`,
  entrambe piccole; `tickets` non è toccata.

  **Ordine**: backup del DB, poi **`server`** (healthy e 0268 applicata:
  colonna `milestone_id`, tabella `milestone_events`), poi **`caddy`**. Il
  worker non cambia.

  **Rollback**: discesa d'immagine di server e caddy, insieme, alla 1c
  (`pre-218`): sicura. Il server della 1c legge i valori solo per
  `ticket_id`, quindi le righe dei traguardi restano nel DB, invisibili
  finché non si risale; la colonna resta nullable e la funzione dei trigger
  della 0268 è innocua anche per lui. Limite: sul server della 1c l'«Annulla»
  di un traguardo creato da Claude non guarda i valori, e la cascata li
  cancella.

- **«Sviluppo prodotti, fetta 1e: i campi persona e tabella» (15 dic 2026)**:
  PR #219. Design §B di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`, regole
  `docs/invariants/custom-fields.md` (sezione 1e). Due tipi nuovi, su task e
  traguardi: `person` (una persona attiva con accesso al progetto, niente
  Claude né chiavi API, 400 `person_not_allowed`; mascherata a chi guarda
  coi segnaposto `hidden-<n>`) e `table` (colonne in `config.columns`, le
  righe sul filo nella proprietà NUOVA `rows` accanto a `value`, così il
  contratto pubblico resta additivo). Scrittura con la PATCH `…/fields` che
  c'è già, tabella intera: vince l'ultima. Webhook invariato.

  **Migrazione 0269**: solo il CHECK dei tipi su `custom_fields` (drop e
  add con `person` e `table`). Nessuna DML, nessuna env, nessun changeset
  (l'MCP passa dal catalogo). Lock breve su `custom_fields`, piccola.

  **Ordine**: backup del DB, poi **`server`** (healthy e 0269 applicata: il
  CHECK nomina `person`), poi **`caddy`**. Il worker non cambia. Il Mac non
  ha bisogno del pacchetto nuovo per leggere (il server vecchio e i client
  vecchi vedono `value: null` per una tabella), ma i tipi nuovi li mostra
  solo il pacchetto nuovo.

  **Rollback**: discesa d'immagine di server e caddy, insieme, alla 1d
  (`pre-219`). ⚠️ **NON sicura finché esiste un campo `person` o `table`**:
  lo schema stretto delle definizioni del server della 1d fallisce sui campi
  di tutto il progetto. Prima si contano:
  `select type, count(*) from custom_fields where type in ('person','table') group by type;`
  Se non è vuota, la pulizia (perde quei campi e i loro valori, in
  cascata; backup prima) è:
  `delete from custom_fields where type in ('person','table');`
  poi il CHECK di prima:
  `alter table custom_fields drop constraint custom_fields_type_chk, add constraint custom_fields_type_chk check (type in ('text','long_text','number','currency','date','boolean','choice','multi_choice','link'));`
  Senza campi di quei tipi la discesa è sicura anche col CHECK nuovo.
- **«Sviluppo prodotti, fetta 2: la data di inizio e il blocco vero» (15 dic 2026)**:
  PR #220. Design di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`, regole
  `docs/invariants/task-blocks.md`. Le task hanno una data di inizio
  (`start_date`, mai dopo la scadenza: 400 `start_after_due`) e il blocco
  diventa vero: una task con un bloccante aperto (diretto o via padre) non
  si chiude né si avvia, 409 `blocked_by_open`; un legame che chiuderebbe
  un ciclo è 400 `link_cycle`, un secondo padre 409 `second_parent`. La
  vista porta `startDate` e `blockedBy`. Un lavoro che diventa bloccato
  resta `held` col motivo `blocked` e riparte da solo alla chiusura (anche
  «scartata») del bloccante. Il controllo si spegne (GUC
  `stubwise.block_check`, solo per la transazione) unicamente per le porte
  dell'elenco chiuso dell'invariante: webhook delle PR, worker a lavoro
  avviato, rimappatura alla cancellazione di uno stato verso la stessa
  famiglia, «Riapri» di una chiusura.

  **Migrazione 0270**: colonna `tickets.start_date` col CHECK
  `tickets_start_before_due_chk`, indice unico parziale
  `ticket_links_one_parent`, `ADD VALUE 'blocked'` a `held_reason` (statement
  a sé, non usato nel batch), funzione `stubwise_open_blocker_of`, trigger
  AFTER UPDATE `tickets_open_blocker` (alza `SW409`), `tickets_data_event`
  con `startDate`. Prima del deploy, in produzione `ticket_links` era vuota
  (verificato il 15 dic): l'indice unico non può fallire. Nessuna env,
  nessun changeset (l'MCP passa dal catalogo).

  **Ordine**: backup del DB; controllo che non ci siano fix in corso (job
  `running` e generazioni Docs vive: vedi «Worker fail-on-restart»), poi
  **`server`** (healthy e 0270 applicata: il trigger esiste), poi **SUBITO
  `worker`**, poi **`caddy`**. Il worker vecchio non spegne il controllo a
  lavoro avviato: se una task diventa bloccata mentre lavora, il suo
  passaggio a `in_progress`/`in_review` alza `SW409` e fa fallire la chiusura
  del fix con la PR già aperta. La finestra fra server e worker va tenuta
  corta e senza lavoro dell'agente in volo. Il Mac non ha bisogno del
  pacchetto nuovo per funzionare (un 409 gli arriva come errore generico),
  ma data di inizio e «Blocked by» li mostra solo quello nuovo.

  **Rollback**: discesa d'immagine di server, worker e caddy (`pre-220`),
  in quest'ordine di preparazione:
  1. si contano i lavori fermi per il blocco (il server e il worker vecchi
     non conoscono il motivo `blocked`):
     `select count(*) from ai_jobs where status='held' and held_reason='blocked';`
     se non è zero si chiudono:
     `update ai_jobs set status='skipped', held_reason=null where status='held' and held_reason='blocked';`
  2. si toglie il trigger, altrimenti il server vecchio risponde 500 dove
     il nuovo dava 409:
     `drop trigger tickets_open_blocker on tickets;`
  3. si scende col worker, poi server e caddy insieme.
  Colonna, CHECK, indice, funzione e valore dell'enum possono restare: il
  codice vecchio non li nomina. Le date di inizio restano nel DB, invisibili,
  e tornano con la risalita (che ricrea il trigger solo rilanciando la
  0270 a mano: `create trigger tickets_open_blocker after update on tickets
  for each row execute function tickets_open_blocker();`, lo stesso
  della 0270).
- **«Sviluppo prodotti, fetta 3: le aziende del progetto coi ruoli e il campo azienda» (16 dic 2026)**:
  PR #221. Design §G di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`, regole
  `docs/invariants/project-clients.md` e `docs/invariants/custom-fields.md`
  (sezioni «Sviluppo prodotti, fetta 3» e «Azienda»). I clienti di progetto diventano le
  **aziende** del progetto, con i ruoli `client`, `supplier`, `partner`
  (almeno uno, senza doppioni, in ordine canonico; PATCH con l'insieme
  intero, 400 `invalid_roles`). La cartella nel Drive nasce sotto la radice
  del primo ruolo («Clienti», «Fornitori», «Partner») e non si sposta se i
  ruoli cambiano. Le task accettano un'azienda con qualunque ruolo (nomi di
  rotte e campi invariati: `clients`, `clientId`). Arrivano il filtro
  `clientRoles` su `GET /api/tasks`, `/stalled` e nei filtri salvati (non
  come restrizione) e il tipo di campo `company`, anche come colonna di
  tabella, con `config.role` facoltativo. Le aziende nuove di un valore si
  verificano cella per cella (400 `invalid_value`). La storia dei campi
  mostra il nome dell'azienda. Changeset dell'MCP e del plugin:
  `list_task_fields` e `list_tasks` con i ruoli e il filtro `companyRoles`.
  Dopo il merge, quando Release ha finito, controllare che
  `npm view @stubwise/mcp version` dia la versione nuova.

  **Migrazione 0271** (additiva):
  - funzione IMMUTABLE `stubwise_company_roles_valid(text[])`;
  - colonna `project_clients.roles text[] NOT NULL DEFAULT '{client}'`: le
    righe di oggi diventano «cliente» dal default, senza UPDATE;
  - CHECK `project_clients_roles_chk`;
  - CHECK `custom_fields_type_chk` con `company`.
  Nessuna env. Lock brevi su `project_clients` e `custom_fields`, tabelle
  piccole.

  **Ordine**: backup del DB, poi **`server`** (healthy, con la 0271
  applicata: `select count(*) from information_schema.columns where
  table_name='project_clients' and column_name='roles';` deve dare 1), poi
  **`caddy`**. Il worker non cambia: non legge aziende né campi
  personalizzati.

  **Rollback**: discesa d'immagine di server e caddy insieme, alle immagini
  `pre-221`. ⚠️ **Non è sicura finché esiste un campo `company` o una
  colonna `company` di una tabella**: il server di prima non conosce il tipo
  e la lettura dei campi fallisce. Prima si contano:
  ```sql
  select count(*) as company_fields from custom_fields where type = 'company';
  select count(*) as tables_with_company_columns from custom_fields
   where type = 'table' and exists (select 1 from jsonb_array_elements(config->'columns') c where c->>'type' = 'company');
  ```
  Se non sono a zero, si fa la pulizia. Perde quei campi e quelle colonne
  coi loro valori, quindi serve un backup prima:
  ```sql
  delete from custom_fields where type = 'company';
  delete from custom_fields where type = 'table'
     and jsonb_array_length(config->'columns') > 0
     and not exists (select 1 from jsonb_array_elements(config->'columns') c where c->>'type' <> 'company');
  update custom_fields set config = jsonb_set(config, '{columns}',
         (select jsonb_agg(c) from jsonb_array_elements(config->'columns') c where c->>'type' <> 'company'))
   where type = 'table' and exists (select 1 from jsonb_array_elements(config->'columns') c where c->>'type' = 'company');
  ```
  Solo DOPO la pulizia si rimettono i CHECK della 0269:
  ```sql
  alter table custom_fields drop constraint custom_fields_type_chk;
  alter table custom_fields add constraint custom_fields_type_chk
    check (type in ('text','long_text','number','currency','date','boolean','choice','multi_choice','link','person','table'));
  ```
  La colonna `roles` e il suo CHECK possono restare, perché il server di
  prima li ignora (inserisce col default `{client}`). Toglierli perde
  fornitori e partner. Se si toglie la colonna, vanno tolti anche
  `project_clients_roles_chk`, la funzione `stubwise_company_roles_valid`
  e la riga della 0271 in `__drizzle_migrations`, così la risalita la
  riapplica.

  Cosa si vede sul server di prima:
  - fornitori e partner compaiono come clienti, sotto la loro cartella che
    resta dov'è;
  - un filtro salvato con `clientRoles` perde quel criterio in silenzio
    (`parseCriteria` lo scarta) e si allarga: avvisare chi ne ha salvati.
    Si contano con
    `select count(*) from task_filters where criteria ? 'clientRoles';`.
- **«Sviluppo prodotti, fetta 4.1: «traguardo creato» e il «crea task» ricco» (16 dic 2026)**:
  PR #222. Design §E di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md` (parte 4.1; la 4.2,
  decisioni e «aggiorna task», è una PR a sé), regole
  `docs/invariants/automations.md`, `custom-fields.md`, `api-webhooks.md`.
  Cosa cambia:
  - Inizio nuovo **«traguardo creato»** (`milestone_created`), coi dati del
    traguardo e i valori dei suoi campi.
  - **«Crea task» ricco**, tutto in UNA transazione:
    - tipo, padre e bloccanti (con lo scrittore unico `insertTicketLink`),
      traguardo dell'evento, azienda;
    - inizio e scadenza relativi a una data, in giorni di calendario, sul
      giorno a Roma;
    - valori iniziali dei campi;
    - un nome (`as`) con cui i passi dopo citano la task creata.
    Il proprietario deve avere `tickets.edit` quando ci sono valori o legami.
    Un dato tinto che sceglie padre, bloccanti, traguardo, azienda o persone
    chiede l'approvazione.
  - **`POST /api/milestones` accetta `customFields`**, nella stessa
    transazione della creazione (decisione del maintainer).
  - I dati dell'inizio portano tipo, traguardo, azienda coi ruoli, date e
    campi confermati, senza le celle delle colonne archiviate.
  - **Due comportamenti nuovi da sapere:**
    - creare un traguardo APERTO, da qualunque porta (app, API, MCP, «Già
      fatta»), ora pubblica l'evento `milestone_created`; uno nato chiuso no;
    - una task creata coi valori nella stessa transazione dà un solo
      webhook `task.created`, senza un `task.updated` in più. Un webhook
      iscritto solo a `task.updated` non riceve i valori iniziali.
  - Il golden `chat-s1-automation` è passato 3/3 sul ramo, col CLI 2.1.322.

  **Migrazione 0272** (additiva):
  - `ADD VALUE 'milestone_created'` ad `automation_event_kind`, in uno
    statement a sé;
  - trigger AFTER INSERT `milestones_automation_created`, con `WHEN status
    <> 'closed'`;
  - `custom_field_values_publish` ridefinita: tace se nella stessa
    transazione c'è già un `task.created` della task.

  ⚠️ Una migrazione futura che inserisce traguardi aperti nello stesso batch
  della 0272 fallirebbe: va in un rilascio successivo, oppure apre con la
  GUC `stubwise.automation_events` spenta.

  Nessuna env e nessun changeset: l'MCP passa dal catalogo.

  **Ordine**:
  1. backup del DB;
  2. **`server`**, healthy e con la 0272 applicata. Il controllo:
     `select count(*) from pg_trigger where tgname='milestones_automation_created';`
     deve dare 1;
  3. **SUBITO il `worker`**. Un worker vecchio darebbe `not_available` sul
     nuovo inizio e ignorerebbe i campi nuovi di «crea task». Prima del
     riavvio, il controllo d'inattività della voce «Worker fail-on-restart»;
  4. **`caddy`**.

  Nessuno pubblica automazioni coi pezzi nuovi prima che il worker sia nuovo.

  **Rollback**: worker, server e caddy insieme, alle immagini `pre-222`.

  Sul server di prima le letture reggono: flow, registro, evento e variabili
  sono opachi negli schemi di risposta. Fa eccezione la pagina della prova
  (`GET /api/automations/{code}/examples`), che va in 500 per le automazioni
  con «traguardo creato».

  ⚠️ **Il pericolo vero è il worker di prima.** Eseguirebbe «crea task»
  ignorando tipo, padre, bloccanti, date relative, valori e `as`: creerebbe
  task incomplete e lascerebbe vuoti i dati che i passi dopo citano. Quindi
  PRIMA di scendere, col worker nuovo ancora su:
  1. contare (a);
  2. mettere in pausa (b): meglio dall'app, altrimenti con l'SQL;
  3. annullare le loro esecuzioni aperte: meglio «Annulla» dall'app, che
     scrive il registro;
  4. aspettare che (c) vada a 0, oppure scartare gli eventi.

  Il valore dell'enum resta. La funzione dei webhook ridefinita è
  compatibile col server vecchio.

  Il server di prima lascerebbe pubblicare una bozza col «crea task» ricco,
  perché ne ignora i campi: si ferma solo su «traguardo creato». Chi
  gestisce le automazioni della query (a) non le pubblica né le riaccende
  finché non si risale.


  Il criterio dei «pezzi nuovi» (`v` è una riga di `automation_versions`): l'inizio `milestone_created`, oppure un `createTask`, a qualunque profondità (rami, giri), con uno dei campi nuovi valorizzato. Campi `null` o elenchi vuoti non contano, e l'`as` di un «per ogni» nemmeno.

  (a) Le automazioni la cui versione pubblicata attiva usa i pezzi nuovi, con codice e stato:

  ```sql
  select a.code, a.status
  from automations a
  join automation_versions v on v.automation_id = a.id
  where v.published_at is not null
    and v.n = (select max(v2.n) from automation_versions v2 where v2.automation_id = a.id and v2.published_at is not null)
    and (v.flow->'trigger'->>'event' = 'milestone_created'
       or jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "createTask" && (@.as != null || @.taskTypeId != null || @.fields.size() > 0 || @.startDate != null || @.dueDate != null || @.blockedByKeys.size() > 0 || @.parentKey != null || @.milestoneKey != null || @.clientId != null || @.clientKey != null))'))
  order by a.code;
  ```

  Le loro esecuzioni aperte (anche di versioni precedenti):

  ```sql
  select a.code, r.n, r.status
  from automation_runs r
  join automations a on a.id = r.automation_id
  join automation_versions v on v.automation_id = r.automation_id and v.n = r.version
  where r.status in ('running', 'waiting_approval', 'waiting_event', 'waiting_project', 'suspended')
    and (v.flow->'trigger'->>'event' = 'milestone_created'
       or jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "createTask" && (@.as != null || @.taskTypeId != null || @.fields.size() > 0 || @.startDate != null || @.dueDate != null || @.blockedByKeys.size() > 0 || @.parentKey != null || @.milestoneKey != null || @.clientId != null || @.clientKey != null))'))
  order by a.code, r.n;
  ```

  (b) La pausa (`paused_reason = 'manual'`, come una pausa a mano), poi l'annullamento delle esecuzioni aperte. Meglio da «Annulla» nell'app, che scrive la riga del registro; questo è il fallback SQL:

  ```sql
  update automations a
  set status = 'paused', paused_reason = 'manual', paused_at = now(), paused_by = null, active_since = null
  where a.status = 'active'
    and exists (
      select 1 from automation_versions v
      where v.automation_id = a.id and v.published_at is not null
        and v.n = (select max(v2.n) from automation_versions v2 where v2.automation_id = a.id and v2.published_at is not null)
        and (v.flow->'trigger'->>'event' = 'milestone_created'
       or jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "createTask" && (@.as != null || @.taskTypeId != null || @.fields.size() > 0 || @.startDate != null || @.dueDate != null || @.blockedByKeys.size() > 0 || @.parentKey != null || @.milestoneKey != null || @.clientId != null || @.clientKey != null))')))
  returning a.code;

  update automation_runs r
  set status = 'cancelled', error = 'rollback', ended_at = now(), pending = null, due_at = null
  from automation_versions v
  where v.automation_id = r.automation_id and v.n = r.version
    and r.status in ('running', 'waiting_approval', 'waiting_event', 'waiting_project', 'suspended')
    and (v.flow->'trigger'->>'event' = 'milestone_created'
       or jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "createTask" && (@.as != null || @.taskTypeId != null || @.fields.size() > 0 || @.startDate != null || @.dueDate != null || @.blockedByKeys.size() > 0 || @.parentKey != null || @.milestoneKey != null || @.clientId != null || @.clientKey != null))'))
  returning r.id;
  ```

  (c) Gli eventi `milestone_created` ancora da consumare. Col worker NUOVO ancora su e le automazioni in pausa, il consumatore li consuma da solo senza far partire niente: si aspetta che il conteggio vada a 0. Altrimenti si scartano a mano:

  ```sql
  select count(*) from automation_events where kind = 'milestone_created' and consumed_at is null;

  update automation_events set consumed_at = now() where kind = 'milestone_created' and consumed_at is null;
  ```

- **«Sviluppo prodotti, fetta 4.2: trova task, decisioni e aggiorna task nelle automazioni» (17 dic 2026)**:
  PR #225. Design §E di
  `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md` (parte 4.2,
  scelte D9–D15), regole `docs/invariants/automations.md` (sezione 4.2).
  Cosa cambia:
  - Quattro passi nuovi nelle automazioni DI PROGETTO (`project_only`):
    - **«trova task»**: la prima task che risponde ai criteri, più il conteggio;
    - **«chiedi una decisione»**: una richiesta di decisione su una task, a una
      persona. L'esecuzione aspetta la risposta SENZA scadenza; il ritiro o la
      task eliminata la svegliano come «non arrivata»;
    - **«registra decisione»**: una voce del registro decisioni con
      `source = 'automation'`, da un modello scritto da chi pubblica. Un dato
      di Claude non ci entra mai (`claude_in_decision`), un dato non fidato
      chiede l'approvazione;
    - **«aggiorna task»**: stato, incaricato, date e campi personalizzati. Un
      campo assente resta com'è.
  - L'origine («chiesta / registrata dall'automazione CODE #n») si deriva a
    lettura su card, richiesta e registro, anche per le righe di prima.
  - A fine esecuzione (fine, «Annulla», fallimento) le decisioni aperte
    dell'esecuzione si ritirano.
  - Il testo FISSO di «registra decisione» scritto da Claude in una bozza è
    ammesso, perché lo pubblica una persona (decisione del maintainer del 17
    dic 2026).
  - Golden `chat-s1-automation` 3/3 sul main del 17 dic (CLI 2.1.322).

  **Migrazione 0273** (`0273_automation_decisions`, `when` 1808006400000):
  - quattro `ADD VALUE` ad `automation_effect_kind` (`find`, `decision`,
    `decision_record`, `task_update`), ognuno in uno statement a sé;
  - `decision_requests.automation_run_id` e
    `automation_runs.waiting_decision_id`, nullable, `ON DELETE SET NULL`, più
    un indice parziale;
  - il CHECK `project_decisions_source_chk` allargato ad `automation`;
  - la funzione `decision_requests_wake_run` coi trigger
    `decision_requests_wake_run_upd` (risposta o ritiro) e `_del` (task
    eliminata). Mettono l'input `event` nella coda dell'esecuzione, solo se
    l'esecuzione esiste ed è viva.

  Nessuna env e nessun changeset: l'MCP passa dal catalogo.

  **Ordine**:
  1. backup del DB;
  2. **`server`**, healthy e con la 0273 applicata. Controllo:
     `select count(*) from pg_trigger where tgname like 'decision_requests_wake_run_%';`
     deve dare 2;
  3. **SUBITO il `worker`**, dopo il controllo d'inattività della voce «Worker
     fail-on-restart». Un worker vecchio rifiuta i passi nuovi con
     `not_available`, senza scrivere niente;
  4. **`caddy`**.

  Nessuno pubblica automazioni coi passi nuovi prima che il worker sia nuovo.

  **Rollback**: worker, server e caddy insieme, alle immagini `pre-225`, e
  SOLO dopo la pulizia qui sotto, fatta col worker NUOVO ancora su.

  ⚠️ **Il registro decisioni del server vecchio.** Ha `source` in uno `z.enum`
  CHIUSO nello schema di risposta: basta UNA voce `automation` in un progetto
  perché tutto il registro di quel progetto vada in 500 (pagina, MCP
  `list_decisions`, azione `decisions.log`).

  ⚠️ **Le esecuzioni ferme su una decisione col worker vecchio.** Un worker
  vecchio che riprende un'esecuzione in `waiting_event` senza scadenza lancia
  in `restoreState` e la fa fallire `internal_error`.

  Il criterio dei «passi nuovi»: un passo `findTask`, `askDecision`,
  `recordDecision` o `updateTask` a qualunque profondità del `flow`.

  (a) Le automazioni attive coi passi nuovi e le loro esecuzioni aperte:

  ```sql
  select a.code, a.status
  from automations a
  join automation_versions v on v.automation_id = a.id
  where v.published_at is not null
    and v.n = (select max(v2.n) from automation_versions v2 where v2.automation_id = a.id and v2.published_at is not null)
    and jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "findTask" || @.kind == "askDecision" || @.kind == "recordDecision" || @.kind == "updateTask")')
  order by a.code;

  select a.code, r.n, r.status, r.waiting_decision_id is not null as aspetta_decisione
  from automation_runs r
  join automations a on a.id = r.automation_id
  join automation_versions v on v.automation_id = r.automation_id and v.n = r.version
  where r.status in ('running', 'waiting_approval', 'waiting_event', 'waiting_project', 'suspended')
    and jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "findTask" || @.kind == "askDecision" || @.kind == "recordDecision" || @.kind == "updateTask")')
  order by a.code, r.n;
  ```

  (b) Pausa delle automazioni e annullamento delle esecuzioni aperte. Meglio
  dall'app («Metti in pausa» e «Annulla»): l'esecutore nuovo ritira da sé le
  decisioni aperte e scrive il registro. Il fallback SQL ritira a mano le
  decisioni PRIMA di annullare: la sveglia tace su un'esecuzione già finita,
  quindi l'ordine non lascia input in coda.

  ```sql
  update automations a
  set status = 'paused', paused_reason = 'manual', paused_at = now(), paused_by = null, active_since = null
  where a.status = 'active'
    and exists (
      select 1 from automation_versions v
      where v.automation_id = a.id and v.published_at is not null
        and v.n = (select max(v2.n) from automation_versions v2 where v2.automation_id = a.id and v2.published_at is not null)
        and jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "findTask" || @.kind == "askDecision" || @.kind == "recordDecision" || @.kind == "updateTask")'))
  returning a.code;

  update decision_requests set withdrawn_at = now()
  where automation_run_id is not null and answered_at is null and withdrawn_at is null
  returning id;

  update automation_runs r
  set status = 'cancelled', error = 'rollback', ended_at = now(), pending = null, due_at = null
  from automation_versions v
  where v.automation_id = r.automation_id and v.n = r.version
    and r.status in ('running', 'waiting_approval', 'waiting_event', 'waiting_project', 'suspended')
    and jsonb_path_exists(v.flow, 'lax $.** ? (@.kind == "findTask" || @.kind == "askDecision" || @.kind == "recordDecision" || @.kind == "updateTask")')
  returning r.id;
  ```

  (c) Le voci `automation` del registro. Si riscrivono come `manual` per la
  durata del rollback: il testo resta, e `source_ref.automationRunId` le
  ritrova alla risalita.

  ```sql
  select p.code, count(*) as voci
  from project_decisions d join projects p on p.id = d.project_id
  where d.source = 'automation'
  group by p.code order by p.code;

  update project_decisions set source = 'manual'
  where source = 'automation' returning id;
  ```

  Gli input svegliati dalla sveglia e rimasti in coda si consumano da soli:
  l'esecutore li scarta su un'esecuzione finita.

  **Alla risalita**, dopo il deploy del server nuovo:

  ```sql
  update project_decisions set source = 'automation'
  where source = 'manual' and source_ref ? 'automationRunId' returning id;
  ```

  Le colonne nuove e i valori dell'enum restano: il server e il worker di
  prima li ignorano. I trigger della sveglia restano e, senza righe con
  `automation_run_id`, non scattano.

- **«Sviluppo prodotti, fetta 6: Accedi con Stubwise» (17 dic 2026)**:
  design §H di `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`, regole
  `docs/invariants/oauth.md` (e le righe nuove di `second-factor.md`,
  `api-keys.md`, `permissions.md`). OAuth 2.0 authorization code + PKCE per le
  app esterne CONFIDENZIALI: un admin con `oauth_apps.manage` registra l'app
  (Amministrazione → OAuth apps), la persona acconsente una volta
  (`/#/oauth/authorize`), il token agisce come lei solo nei progetti dell'app che
  ha consentito, senza permessi d'istanza. «via <app>» nella storia, nel
  registro delle modifiche e nel registro decisioni. Preferenze → Connected
  apps. Guida «Sign in with Stubwise» in `/guide`.

  **Migrazione 0274** (additiva): tabelle `oauth_apps`, `oauth_app_projects`,
  `oauth_grants`, `oauth_codes`, `oauth_tokens`; colonna
  `via_oauth_app_id uuid` (DEFAULT dalla variabile di transazione, nessuna FK)
  su `comments`, `ticket_events`, `decision_requests`, `project_decisions`,
  `change_log`, `milestone_events`; `change_log_append_only` ridefinita con la
  colonna nella tupla. Il `when` della 0274 è maggiore di quello della 0273
  della fetta 4.2: se la 4.2 entra dopo, ricontrollarlo al merge. Nessuna env
  (il bucket per IP dell'endpoint dei token, 120 al minuto, è un default di
  codice). Nessun preset cambia: `oauth_apps.manage` l'ha il full admin, in
  modo implicito.

  **Ordine**: backup del DB, poi **`server`** (healthy, con la 0274 applicata:
  `select count(*) from information_schema.tables where table_name =
  'oauth_tokens';` deve dare 1), poi **`worker`** (rende le push dei due
  avvisi nuovi, `oauth_app_connected` e `oauth_refresh_reuse`), poi
  **`caddy`** (la pagina del consenso, le app collegate, l'amministrazione, la
  guida, e il `Caddyfile`, che dentro l'immagine aggiunge `/oauth/authorize`
  a `@backend`). Il token endpoint sta sotto `/api`, il consenso sotto `/#/`.
  Verifica dopo il deploy: `curl -s -o /dev/null -w '%{http_code}'
  "$PUBLIC_URL/oauth/authorize?client_id=x"` deve dare 302.

  **Dopo**: l'admin registra l'app esterna e consegna `client_id` e segreto a
  chi la gestisce; per il ponte, il PAT incollato resta possibile (senza
  «via <app>»).

  **Rollback**: discesa d'immagine di **server e caddy insieme**, alle immagini
  `pre-226`; il worker può restare. Le app esterne smettono di entrare (un
  `Bearer stw_oat_…` è 401 sul server di prima), le colonne
  `via_oauth_app_id` e le tabelle nuove il server di prima le ignora, le voci
  `oauth_app.*` del registro le filtra (legge solo i tipi che conosce), un
  `security.alert` con un soggetto ignoto degrada al suo tipo. ⚠️ **Prima della
  discesa, il registro di sicurezza**: il server di prima legge
  `security_events.kind` con un enum chiuso, e i tipi nuovi mandano in 500
  Preferenze → Security e la scheda di sicurezza di una persona. Si contano e
  si tolgono (è un registro di sicurezza: annotarlo qui con la data):
  ```sql
  select kind, count(*) from security_events where kind in ('oauth_consent','oauth_revoked','oauth_refresh_reuse') group by kind;
  delete from security_events where kind in ('oauth_consent','oauth_revoked','oauth_refresh_reuse');
  ```
  Se scende anche il worker, prima si aspetta che non ci siano push in coda
  per i due avvisi nuovi (`select count(*) from notifications where kind =
  'security.alert' and event->>'subject' in ('oauth_app_connected',
  'oauth_refresh_reuse') and created_at > now() - interval '10 minutes';`).
  ⚠️ **PRIMA della risalita sull'immagine nuova**: sul server di prima le
  revoche (cambio e reset della password, azzeramento del secondo fattore,
  disattivazione) non toccano i token OAuth, quindi si revocano tutti:
  ```sql
  update oauth_tokens set revoked_at = now() where revoked_at is null;
  ```
  Le persone rientrano nelle app senza rivedere il consenso, che resta (review
  della #226, rilievo 5).

- **«Sviluppo prodotti, fetta 4.2: i ritocchi della review» (18 dic 2026)**:
  PR #227, regole `docs/invariants/automations.md` (sezione 4.2). Cosa
  cambia, tutto nella validazione delle automazioni (`packages/shared`), che
  il server applica alla pubblicazione e il costruttore mostra:
  - «di Claude» (`claude_in_decision`, il flusso non si pubblica) sono solo i
    TESTI che Claude scrive: titolo, descrizione, date e valori di «crea
    task», domanda e opzioni di «chiedi una decisione». Una sua SCELTA (chi
    decide, task, incaricato, padre, bloccanti, traguardo, azienda) rende i
    dati non fidati: chi li cita nel registro o in una domanda chiede
    l'approvazione (`untrusted_target`);
  - il controllo guarda tutto ciò che può girare prima del passo (rami e
    corpi dei giri interi), e per `decisione.*` citata direttamente l'ultimo
    «chiedi»;
  - le uscite di «trova task» sono SEMPRE non fidate: un testo letto dal
    database (anche scritto da un'altra esecuzione o automazione) entra nel
    registro o in una domanda solo con l'approvazione;
  - «aggiorna task» mostra e fa togliere i valori dei campi che il tipo
    della task non ha.

  Nessuna migrazione, nessuna env, nessun changeset. Le automazioni GIÀ
  pubblicate non si rivalidano: le regole nuove valgono alla prossima
  pubblicazione.

  **Ordine**: `server`, poi `caddy`. Il worker non cambia comportamento
  (esegue il flusso pubblicato; l'approvazione è un'impostazione del passo),
  ma si ribuilda alla prima occasione per tenere allineato `@stubwise/shared`.

  **Rollback**: server e caddy alle immagini `pre-227`, insieme; nessuna
  pulizia.

- **«Sviluppo prodotti, fetta 5: Drive per traguardo e cartelle del service account» (18 dic 2026)**:
  Design §F di `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-18-sviluppo-prodotti-5-drive-plan.md`, regole
  `docs/invariants/drive.md`, `automations.md`, `change-log.md`,
  `mail-calendar.md`.
  Cosa cambia:
  - Un **service account Google dell'istanza** (Admin → Integrazioni →
    Google, `integrations.manage`, con la riconferma): la chiave JSON cifrata
    su `instance_settings`, mai restituita. Crea e legge le cartelle dei
    traguardi in un Drive condiviso di cui è «Gestore contenuti»; nessuna
    delega a livello di dominio. Nessuna casella delle persone cambia scope:
    niente riconsenso.
  - **Impostazioni del progetto → Drive**: la cartella madre (un link di un
    Drive condiviso, verificato col service account) e il modello delle
    sottocartelle (un livello, al più 20).
  - **La cartella del traguardo**: creata dal bottone, dall'API pubblica
    (anche chiavi e app OAuth: rotta di progetto) o dal passo d'automazione
    «Crea cartella Google» (senza approvazione); una cartella collegata a mano
    si lega, si sposta, si slega. Il traguardo porta `driveFolder`.
  - La sincronizzazione delle cartelle del service account le legge con
    l'account dell'istanza e scende di UN livello (i file delle sottocartelle,
    «Analisi / nome file»).
  - API: rotte nuove sotto `/api/projects/:projectId/drive/settings` e
    `/api/projects/:projectId/milestones/:milestoneId/drive-folder`, campi
    additivi `driveFolder` del traguardo e `folder.subfolder` dei file
    (`docs/api/changes.json`). Nessun changeset: l'MCP passa dal catalogo.

  **Migrazione 0275** (additiva): `ADD VALUE 'drive_folder_create'` ad
  `automation_effect_kind` in uno statement a sé; colonne del service account
  su `instance_settings` (CHECK tutte o nessuna); madre e modello su
  `projects`; `drive_folder_links.milestone_id` (FK composta su
  `milestones (id, project_id)`, `SET NULL`, unica) e `via_service_account`
  (CHECK senza casella); `drive_files.google_subfolder_name`; tabella
  `drive_folder_creations`.

  Nessuna env nuova: il worker passa all'esecutore delle automazioni la
  `ENCRYPTION_KEY` che ha già (senza, il passo risponde `not_available`).

  **Ordine**:
  1. backup del DB;
  2. **`server`**, healthy e con la 0275 applicata:
     `select count(*) from information_schema.columns where table_name='drive_folder_links' and column_name='via_service_account';`
     deve dare 1;
  3. **`worker`** (la sincronizzazione col service account e il passo), senza
     job né generazioni Docs in corso;
  4. **`caddy`** (il desktop col service account, la sezione Drive e la
     scheda del traguardo).

  **Dopo il deploy, a mano** (il maintainer, con un account vero):
  1. creare il service account nella Google Cloud Console (nessuna delega a
     livello di dominio), scaricare la chiave JSON e incollarla in Admin →
     Integrazioni → Google;
  2. aggiungere l'email del service account al Drive condiviso come «Gestore
     contenuti»;
  3. le tre prove del piano: (a) con lo scope `drive.file` il service account
     NON crea dentro una madre creata da una persona (se invece ci riesce,
     scendere a `drive.file` in `SERVICE_ACCOUNT_DRIVE_SCOPE`); (b) con
     `drive` crea e legge, e NON vede un Drive condiviso in cui non è membro;
     (c) «Gestore contenuti» basta per le sottocartelle e la lettura;
  4. in un progetto: incollare la madre e creare la cartella di un traguardo
     di prova; controllare le sottocartelle su Google e la voce del registro.

  **Rollback**:
  - caddy da solo: sicuro;
  - **worker vecchio NON sicuro** con automazioni che hanno il passo nuovo
    (l'esecutore vecchio non lo conosce): prima metterle in pausa. Si
    trovano con
    `select a.code from automations a join automation_versions v on v.automation_id = a.id where a.status='active' and v.flow::text like '%"createDriveFolder"%';`;
  - server vecchio (col caddy insieme): le cartelle del service account
    (`account_id` null) risultano scadute e i loro file «accesso perso»,
    senza perdere righe; `milestone_id`, le colonne nuove e la chiave cifrata
    restano e sono ignorate;
  - le cartelle create su Google restano: Stubwise non cancella mai su Google.

- **«Sviluppo prodotti, fetta 7: API e webhook per l'app esterna» (18 dic 2026)**:
  Design §I di `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-18-sviluppo-prodotti-7-api-plan.md`, regole
  `docs/invariants/api-webhooks.md`, `public-api.md`, `oauth.md`.
  Cosa cambia:
  - **Eventi nuovi per i webhook delle chiavi**: `milestone.created/updated/deleted`
    (anche valori dei campi e cartella del traguardo), `task.updated` con
    `changes: ["links"]` (legami fra task), `decision_request.created/answered/withdrawn`,
    `decision.recorded/updated`, `company.created/updated/archived`. Un evento
    per oggetto e transazione. Nessun evento per i contatti delle aziende né
    per il `blockedBy` derivato.
  - **Rotte nuove**: `GET /api/projects/:projectId/bulk` (la lettura in blocco),
    `GET /api/decisions/:id`, `GET /api/projects/:projectId/decisions/:decisionId`,
    `GET /api/projects/:projectId/clients/:clientId`; `?projectId=` su
    `GET /api/decisions`, `?before=<id>` sul registro decisioni. Tutto additivo
    (`docs/api/changes.json`). Nessun changeset: l'MCP le trova dal catalogo.
  - Il desktop: i tre gruppi di eventi nuovi nella pagina dei webhook di una
    chiave.

  **Migrazione 0278** (additiva): il CHECK `data_events_type_chk` allargato,
  la funzione `data_publish_coalesced`, i trigger su `milestones`,
  `ticket_links` (per istruzione), `decision_requests`, `project_decisions`,
  `project_clients`, `drive_folder_links` e il ramo dei traguardi di
  `custom_field_values_data_event`; l'indice `data_events_pending_object_idx`.
  I trigger non scrivono nulla finché nessun webhook acceso vuole i tipi nuovi.
  Nessuna env nuova.

  **Ordine**:
  1. backup del DB;
  2. **`server`**, healthy e con la 0278 applicata:
     `select count(*) from pg_proc where proname = 'data_publish_coalesced';`
     deve dare 1;
  3. SUBITO il **`worker`**: uno vecchio non sa rendere i tipi nuovi (le loro
     consegne restano `pending` e si ritentano, senza perdite, ma finché il
     worker non è nuovo non partono);
  4. **`caddy`** (i gruppi nuovi nella pagina dei webhook).

  **Dopo il deploy**: per l'app esterna, l'admin crea una chiave di sola
  lettura (ruolo Viewer, solo il progetto dell'app) con un webhook sui tipi
  che servono; il giro è nella guida (`/guide/api/bulk/`).

  **Rollback**:
  - caddy da solo: sicuro;
  - **server vecchio NON sicuro finché un webhook ha un tipo nuovo in
    `events`**: il server vecchio non conosce quei valori e va in 500 sulle
    risposte dei webhook delle chiavi. Prima della discesa:
    ```sql
    select w.id, w.name, w.events from api_key_webhooks w
    where w.events && array['milestone.created','milestone.updated','milestone.deleted',
      'decision_request.created','decision_request.answered','decision_request.withdrawn',
      'decision.recorded','decision.updated','company.created','company.updated','company.archived']::text[];
    ```
    Pulizia, in quest'ordine: (1) togliere i tipi nuovi da `events`; un
    webhook che resterebbe senza eventi (`cardinality >= 1`) si spegne
    (`enabled = false`) invece; (2) cancellare le consegne mai inviate di quei
    tipi (`delete from api_key_webhook_deliveries where status = 'pending' and event_type in (…)`)
    e gli eventi non smistati (`delete from data_events where dispatched_at is null and type in (…)`);
    (3) scendere col worker; (4) server e caddy insieme.
  - La 0278 può restare: col server vecchio i trigger non scrivono nulla
    (nessun webhook vuole i tipi nuovi) e il CHECK più largo è innocuo. I
    `task.updated` `["links"]` restano: `links` è un valore nuovo di `changes`,
    non un tipo, e non blocca la discesa.
  - Per tornare al DB di prima (facoltativo, dopo la pulizia):
    `drop trigger milestones_data_event on milestones; drop trigger ticket_links_data_event_ins on ticket_links; drop trigger ticket_links_data_event_upd on ticket_links; drop trigger ticket_links_data_event_del on ticket_links; drop trigger decision_requests_data_event on decision_requests; drop trigger project_decisions_data_event on project_decisions; drop trigger project_clients_data_event on project_clients; drop trigger drive_folder_links_milestone_data_event on drive_folder_links;`
    poi la `custom_field_values_data_event` della 0268 e il CHECK della 0260.

- **«Sviluppo prodotti, fetta 4b: Claude su task senza codice» (18 dic 2026)**:
  Design §J di `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
  `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`, regole
  `docs/invariants/task-analysis.md` (nuovo), `automations.md`,
  `custom-fields.md`, `oauth.md`.
  Cosa cambia:
  - Un **tipo di task** ha la strada del lavoro di Claude (`claudeWork`:
    codice, il default, o analisi), le istruzioni per Claude e chi rivede
    (una persona o un ruolo). Assegnare Claude a una task di un tipo
    «analisi» fa partire un lavoro SENZA repository: Claude cerca sul web
    pubblico (WebSearch e WebFetch, una guardia che nega ogni indirizzo non
    pubblico), il worker scrive come BOZZE i campi del tipo con la fonte o la
    stima, porta la task in revisione e la assegna a chi rivede. Una persona
    conferma. Nessun gate del piano; restano `runs.start`, budget e blocco.
  - Un job finito senza PR è `completed` (stato nuovo, terminale e riuscito).
  - Le automazioni: «crea task» e «aggiorna task» possono avere Claude come
    incaricato, solo su un tipo «analisi», col `runs.start` del proprietario.
  - Il desktop: Claude sul tipo (Impostazioni → Tipi di task), il dominio come
    testo del link di una fonte, l'avviso alla chiusura con bozze da
    confermare, Claude fra gli incaricati del costruttore.
  - Operazione AI nuova `task_analysis` (modello di default `sonnet`, pagina
    Modelli), fase `analysis` dei consumi.
  - API: campi additivi del tipo di task (`claudeWork`, `claudeInstructions`,
    `reviewer`), `workKind` dei run della task, `meta.provider` delle bozze,
    lo stato `completed` dei job (`docs/api/changes.json`). Nessun changeset:
    l'MCP passa dal catalogo.

  **Migrazioni 0279 e 0280** (additive): colonne `claude_work`,
  `claude_instructions`, `reviewer_user_id`, `reviewer_role` di
  `project_task_types` coi loro CHECK; `ai_jobs.work_kind` col CHECK; i CHECK
  delle operazioni di `agent_runs` e `ai_model_settings` con
  `task_analysis`; poi, a sé, `ADD VALUE 'analysis'` ad `agent_run_phase` e
  `ADD VALUE 'completed'` ad `ai_job_status` (nessun default né seed li usa
  nel batch). Rinumerate dopo la 0278 della fetta 7 (idx uguali al numero,
  `when` maggiori della 0278).

  **Ordine**: backup del DB; **server** (healthy, migrazioni applicate) →
  **SUBITO il worker** (un worker vecchio prenderebbe un job `analysis` come
  un fix: senza repository fallirebbe) → **caddy** (il desktop nuovo).
  Nessuna env nuova. Prima di accendere un tipo «analisi» su un progetto,
  il golden `task-analysis` sul CLI pinnato (anche `analysis-tools` con la
  chiave API del worker).

  **Rollback**:
  - prima di scendere col **worker**, nessun job di analisi vivo:
    ```sql
    update ai_jobs set status = 'skipped', error = 'rollback 4b'
     where work_kind = 'analysis' and status in ('queued','held','triaging','fixing');
    ```
  - prima di scendere col **server**, niente job `completed` (il server vecchio
    non conosce lo stato; la vista del lavoro andrebbe in errore):
    ```sql
    select count(*) from ai_jobs where status = 'completed';
    update ai_jobs set status = 'skipped' where status = 'completed';
    ```
    e le righe dei consumi con la fase nuova si leggono come sconosciute
    (`select count(*) from agent_runs where phase = 'analysis';`, nessuna
    azione); la pagina Modelli vecchia ignora `task_analysis`.
  - le automazioni con Claude incaricato (`{ claude: true }`) su un worker
    vecchio falliscono il passo («Claude non ancora possibile»): metterle in
    pausa prima della discesa:
    ```sql
    select a.code from automations a join automation_versions v on v.automation_id = a.id
     where v.flow::text like '%"claude":true%' and a.status = 'active';
    ```
  - caddy scende col server. Le bozze scritte da Claude restano bozze (il
    server vecchio le mostra; `provider` è ignorato).

- **«Le bozze di Gmail non sono posta» (23 dic 2026)**: ramo
  `fix/posta-bozze-fuori`. Il poller trattava una BOZZA (etichetta `DRAFT`,
  senza `SENT`) come posta RICEVUTA: un client IMAP che salva ogni versione
  della bozza nella cartella Bozze di Gmail faceva classificare una richiesta
  scritta DALLA casella a un fornitore come una richiesta fatta ALLA casella,
  e nasceva una proposta col verso sbagliato. Ora `isDraft`
  (`apps/worker/src/google/sync.ts`) la tiene fuori prima di tutto
  (automazioni comprese) e non entra nemmeno come contesto di un thread; la
  versione spedita arriva da sola con `SENT`. Nessuna migrazione, nessuna env,
  nessun changeset, API invariata.

  **Ordine**: solo `worker` (senza lavoro vivo, «Worker fail-on-restart»).

  **Dopo il deploy**: le proposte aperte nate da bozze si ignorano (dall'app o
  dalla rotta `…/ignore`, come la persona); le righe delle bozze già salvate
  si contano con
  ```sql
  select count(*) from email_messages where 'DRAFT' = any(labels);
  ```
  e la loro pulizia la decide il maintainer.

  **Rollback**: scendere d'immagine su `worker` è sicuro; le bozze tornano a
  entrare come prima.

- **«Il team solo in copia non è lavoro» (23 dic 2026)**: ramo
  `fix/posta-solo-in-copia`. Il prompt della classificazione di una mail
  ricevuta vedeva solo mittente, oggetto e testo: una domanda del cliente al
  suo fornitore del gestionale, con le caselle del team in copia, diventava
  una task per il team. Ora il prompt mostra `To` e `Cc` con le persone di
  Stubwise segnate `(team)` (`resolveTeamAddresses` in
  `packages/notifications/src/mail-recipients.ts`, la stessa regola di
  `resolveRecipientUserIds`), e quando il `To` è tutto esterno e il team è
  solo in `Cc` (`teamOnlyInCc`) aggiunge `CC_ONLY_RULE`: nessuna proposta,
  salvo che la mail chieda esplicitamente qualcosa anche a una persona del
  team. Golden `mail-classify-v2` con due casi nuovi (`cc-fornitore`,
  `cc-anche-noi`): 3/3 con CLI 2.1.322 e haiku; senza la regola
  `cc-fornitore` torna a proporre una task. Nessuna migrazione, nessuna env,
  nessun changeset, API invariata.

  **Ordine**: solo `worker` (senza lavoro vivo, «Worker fail-on-restart»).

  **Dopo il deploy**: le proposte aperte nate da mail col team solo in copia
  si decidono a mano (la classificazione non si rifà).

  **Rollback**: scendere d'immagine su `worker` è sicuro; il prompt torna
  quello di prima.
