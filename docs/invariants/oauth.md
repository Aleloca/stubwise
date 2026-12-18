# «Accedi con Stubwise»: le app esterne OAuth (17 dic 2026)

Sviluppo prodotti, fetta 6 (design §H di
`docs/plans/2026-12-14-sviluppo-prodotti-design.md`, piano
`docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`). Migrazione
`packages/db/drizzle/0274_oauth_apps.sql`, scope `packages/db/src/oauth-scope.ts`
e `member-permissions.ts`, autenticazione `findOAuthUser` in
`apps/server/src/auth/session.ts`, fail-closed e superficie in
`apps/server/src/auth/access.ts`, flusso `apps/server/src/services/oauth.ts` e
`apps/server/src/routes/oauth.ts`, guida `apps/docs/src/content/docs/api/sign-in.md`.

Il modello: un'app esterna CONFIDENZIALE (segreto + PKCE S256), registrata da
chi ha `oauth_apps.manage`, fa entrare una persona e chiama l'API COME LEI. Il
token d'accesso (`stw_oat_…`, 1 ora) e il refresh (`stw_ort_…`, a rotazione, 30
giorni senza uso) nascono da un codice monouso (`stw_occ_…`, 2 minuti) che si
emette solo da una sessione completa del browser.

## Il token non può più della persona, e solo nei progetti dello scope

- **Lo scope è `progetti dell'app ∩ progetti consentiti`**, calcolato a OGNI
  richiesta in `findOAuthUser`: togliere un progetto all'app vale subito,
  aggiungerne uno chiede un nuovo consenso (la pagina lo mostra evidenziato).
- **Si applica alla FONTE**, nei quattro helper di
  `packages/db/src/member-permissions.ts` (`projectAccessSql`,
  `projectAccessPermissionsSql`, `projectAccessRowCounts`, `userIsFullAdmin`),
  più `inOAuthScopeSql` per chi legge a mano le righe di chi guarda. Restringe
  SOLO le righe della persona che agisce: destinatari, assegnabili, chi vede un
  progetto restano quelli di sempre.
- **Lo scope si legge pigramente** (un `SQLWrapper`: `getSQL()` gira quando
  Drizzle costruisce la query), quindi vale anche per un pezzo di SQL scritto
  fuori dalla richiesta, come la costante `projectAccessRowCounts`. Nessuna
  query preparata (`.prepare()`) usa gli helper.
- **Lo store si apre con `run`, mai con `enterWith`** (hook `onRequest`,
  `auth/oauth-scope-store.ts`); `requireAuth` lo RIEMPIE. Un test sul
  sorgente vieta `enterWith` nel server e in `packages/db`; un test prova lo
  scope dopo più `await`, in un `setImmediate`, dentro `db.transaction`, in una
  risposta in streaming e con richieste concorrenti di app diverse.
- **Fail-closed in UN punto**: `assertOAuthScope` (access.ts). Un `SessionUser`
  con `oauthAppId` senza il SUO scope nel contesto lancia
  `OAuthScopeLostError` (500 `oauth_scope_missing`), mai i permessi pieni della
  persona. La chiamano l'hook d'accesso e `projectPermissionsFor`,
  `visibleProjectIds`, `projectIdsWithPermission`, `projectPermissionsMap`.
- **Nessun permesso d'istanza**, nemmeno per un full admin: `instancePermissions`
  è vuoto e `role` è `member` (un `role === "admin"` vecchio non apre nulla). Il
  full admin è membro implicito con tutti i permessi di progetto SOLO dentro lo
  scope; fuori, `userIsFullAdmin(sé)` è falso.
- **Superficie pubblica**: il token chiama solo `isPublicRoute` (come una
  chiave), altrimenti 403 `oauth_not_allowed`, prima della riconferma. Non ha
  `sessionId` né `patId`: la riconferma non è mai soddisfatta,
  `requireBrowserOrConfirmedDesktop` dà `session_required`, la cassaforte resta
  chiusa, nessun token conia altri token.
- **Il worker non apre mai lo scope**, ed è voluto (lavora per persone e
  automazioni): un test sul sorgente lo tiene.
- **Due reti**: il registro delle rotte pubbliche
  (`auth/oauth-scope-registry.test.ts`: token ammesso solo su A, B invisibile in
  ogni rotta `project`, `instance` e `user`, elenchi, conteggi e persone
  comprese, per un membro e per un full admin; col PAT la stessa persona vede
  B) e l'elenco chiuso di chi legge `project_access` direttamente
  (`auth/project-access-readers.test.ts`, ognuno col motivo). Chi aggiunge una
  rotta pubblica la vede entrare da sola nel registro; chi legge la vista a
  mano finisce nell'elenco, e se legge le righe di chi guarda usa
  `inOAuthScopeSql`.

## D10 e D11: niente contenuto personale, le automazioni solo in lettura

Decisioni dell'orchestratrice (review di sicurezza della #226):

- **D10. Il token non raggiunge MAI il contenuto personale della persona**:
  posta, calendario, Google (casella, Drive personale, i suoi collegamenti),
  sessioni degli agenti senza progetto, conversazioni private, filtri salvati.
  «Solo nei progetti ammessi» vuol dire anche questo: ciò che non sta in un
  progetto è fuori.
- **D11. Col token le automazioni si leggono**, ma non si creano, modificano,
  pubblicano, accendono né eseguono a mano (403
  `oauth_automation_not_allowed`): il worker le esegue coi permessi pieni del
  proprietario e oltre la revoca, quindi sarebbero un'uscita dallo scope.
- **Fail-closed per costruzione** (`apps/server/src/auth/oauth-routes.ts`):
  le rotte `project` passano (decide lo scope), le `instance` passano al gate
  (il token non ha permessi d'istanza), e delle `user` solo quelle
  nell'elenco CHIUSO `OAUTH_USER_ROUTES` con `allow: true`. Una rotta `user`
  pubblica nuova è negata finché non la si classifica col motivo, e
  `oauth-routes.test.ts` fallisce finché non è nell'elenco. Codici:
  `oauth_not_allowed`, `oauth_personal_content`,
  `oauth_automation_not_allowed`.
- **Le chiusure sono contenuto personale** (seconda verifica della review):
  portano mittente, oggetto e testo della mail fonte e agiscono sulle proposte
  della casella, quindi lettura e scrittura sono `oauth_personal_content`.
- **Il titolo di un'esecuzione** può ripetere l'oggetto di una mail
  (`{{email.oggetto}}`): ovunque esca fuori da `runRowOf` — la ricerca, le
  esecuzioni aperte in `GET /api/projects/:projectId/automations` — si
  applica la stessa maschera (`runTitleReadableSql`, `runTitlesFor` in
  `automations/runs.ts`): lo legge solo il proprietario della casella, mai
  col token; gli altri leggono il nome dell'automazione. E sul titolo grezzo
  si CERCA solo dove lo si legge, o l'oggetto si indovinerebbe per tentativi.
  Vale anche col cookie (il buco c'era già prima di questa fetta).
- **I riferimenti a Google Drive già nel Drive di un progetto sono contenuto
  del PROGETTO** (decisione dell'orchestratrice): toglierli o nasconderli
  (`DELETE /api/drive/files/:id`, `PUT /api/drive/files/:id/hidden`) resta
  permesso. «I collegamenti» di D10 sono quelli PERSONALI: `myLinks`
  (`/api/drive/google/links`), `outside`, `addFile` da un Drive personale e
  ogni rotta `/drive/google`.
- **Rischio accettato, legato a D11** (decisione dell'orchestratrice):
  creando o modificando task e traguardi il token può far scattare
  automazioni GIÀ accese da una persona, che il worker esegue coi permessi
  del proprietario. È lo stesso effetto di una modifica fatta dalla persona;
  l'app non può crearle né accenderle.
- **La posta che una PERSONA ha già messo nel progetto non è coperta da D10**
  (decisione dell'orchestratrice, terza verifica): è contenuto del progetto,
  che i membri vedono col cookie. Rientrano le voci del registro decisioni
  nate da una mail e le task e richieste create da proposte o automazioni.
  Resta personale, e fuori dal token, la casella stessa: le fonti `email` e
  `meeting` della doc di prodotto (prima versione, aggiornamenti, marks,
  revisioni: `productSourceViews` non le apre col token, 422 `invalid_source`
  a chi prova a usarle), la posta e le riunioni della persona.
- **La difesa strutturale: l'elenco CHIUSO dei lettori delle tabelle
  personali** (`apps/server/src/auth/personal-readers.test.ts`). Ogni modulo
  del server e di `@stubwise/notifications` che legge posta, caselle Google,
  calendario, riunioni, bozze e invii, collegamenti a Google Drive, sessioni
  degli agenti o esecuzioni delle automazioni sta lì, marcato `scope`
  (raggiungibile dal token, e il sorgente controlla lo scope o la maschera dei
  titoli), `progetto` (contenuto del progetto, col perché) o `fuori` (non
  raggiungibile dal token, col perché). Un modulo nuovo fa fallire il test
  finché non lo si classifica.
  L'elenco delle tabelle comprende anche esecuzioni ed eventi delle
  automazioni, eventi e input delle sessioni, conversazioni, proposte e
  citazioni di Claude, la Chat, le card dell'inbox, i filtri salvati e la
  cronologia della ricerca, e la scansione copre anche `packages/db/src`.
  Col token un filtro salvato non si applica (`savedFilterId` →
  `invalid`), e «chi si conosce» non passa dai canali della Chat.
  `latestAppliedClosures` (raggiungibile) restituisce solo id, fonte, auto e
  data: `closures-latest.test.ts` ne fissa le chiavi.
- **Le rotte miste tolgono la parte personale, dal CONTESTO** (`currentOAuthScope()`,
  non un campo dell'attore, che i servizi a volte ricostruiscono ridotto): la
  ricerca senza la posta, le sessioni degli agenti senza quelle senza
  progetto, le esecuzioni delle automazioni (nel dettaglio di
  un'automazione) senza la posta, nemmeno per il proprietario.
- Il test di registro semina il contenuto personale (posta, sessione senza
  progetto, cartella Google collegata in B, filtro salvato su B, server
  condiviso fra A e B), esercita ogni rotta `user` permessa con input VALIDI
  (un 400 di validazione fa fallire) e chiama ogni negata, che non deve mai
  rispondere né lasciar uscire tracce.

## Il lavoro di Claude dal token (sviluppo prodotti, fetta 4b)

Nessuna porta nuova. Il token assegna Claude a una task (anche di un tipo
«analisi») e rilancia il lavoro coi `runs.start` della persona, dalle stesse
rotte di prima; scrivere le impostazioni di Claude di un tipo (strada,
istruzioni, chi rivede) chiede `project.settings.manage`, come oggi il tipo.
Le istruzioni del tipo entrano nel prompt come DATI delimitati, mai come
regole (`docs/invariants/task-analysis.md`).

## Il consenso, i codici e i token

- **L'endpoint d'autorizzazione è `GET /oauth/authorize`** (Caddy lo inoltra
  al server, `@backend`): un 302 a `/#/oauth/authorize?<la stessa query>`, byte
  per byte. La pagina legge la query GREZZA (la `history` del router, o quella
  prima del frammento), mai il `parseSearch` che altera `state`. La rotta del
  consenso c'è solo nel browser e nel prototipo, mai nel desktop impacchettato.
- **Il codice nasce solo da una sessione COMPLETA del browser** (né un PAT, né
  una chiave, né il token di un'app, né una sessione parziale), al clic su
  «Allow»; il PRIMO consenso, o uno con progetti nuovi, chiede la riconferma
  (`partialReauth`). Un consenso già dato salta la schermata e la riconferma
  (decisione del maintainer). La pagina mostra SOLO i progetti che la persona
  vede; non c'è una scelta per progetto (v1).
- **Nessun rimando a un indirizzo non registrato**: `client_id` ignoto,
  `redirect_uri` diverso (confronto ESATTO) o app disattivata → l'errore sulla
  pagina. «Annulla» torna con `access_denied` e lo `state`.
- **Il codice si brucia PRIMA dei controlli** (client, URI, verifier), con un
  UPDATE guardato: un tentativo sbagliato non se ne concede un secondo.
- **Rotazione e revoca SERIALIZZATE sul consenso**: rinnovo e revoche
  bloccano prima il consenso (`FOR UPDATE`), poi i token; il rinnovo
  ricontrolla il consenso prima di emettere. Una revoca a metà non lascia un
  token nuovo vivo.
- **Rotazione del refresh**: ogni uso emette accesso e refresh nuovi e spegne
  l'accesso vecchio della famiglia. Il **riuso** di un refresh già usato (o due
  rinnovi in parallelo: uno solo vince l'UPDATE guardato) revoca la FAMIGLIA,
  scrive `oauth_refresh_reuse` nel registro di sicurezza e avvisa la persona
  (`security.alert`).
- **Solo hash nel DB** (`hashServerKey`) di segreto, codici e token; il segreto
  esce una volta (creazione, rigenerazione, con la riconferma). Prefissi
  distinti: `requireAuth` sceglie la via dal prefisso, e ogni `Bearer stw_o…`
  che non è un accesso valido è 401, MAI il cookie.
- **Revoche**: la persona scollega (Preferenze → Connected apps); l'admin
  disattiva (i token sono rifiutati finché è disattivata), rigenera il segreto
  (il vecchio smette subito) o fa uscire tutti (consensi e token). Cambio e
  reset della password, azzeramento del secondo fattore e disattivazione
  revocano i token e cancellano i codici aperti (`revokeUserOAuthTokens`, da
  `revokeMobilePats`, `resetSecondFactor`, `deactivateUser`); il CONSENSO resta.
- **Le app non si eliminano**: la storia deve poterne dire il nome.
- **L'endpoint dei token è una PORTA** (`credentialDoor`, elenco chiuso di
  `route-access.test.ts`), con un bucket per IP SUO (120 al minuto,
  `oauthTokenRateLimit`): il backend di un'app rinnova i token di molte persone
  dallo stesso IP. Il tetto delle richieste API è per app (default 600 al
  minuto, in memoria per processo, come le chiavi).
- **Gli errori dell'endpoint dei token** portano la coppia RFC
  (`error`, `error_description`) e quella di Stubwise (`code`, `message`), con
  `Cache-Control: no-store`.

## «via <app>»

- Una colonna NUOVA, `via_oauth_app_id`, sulle sei tabelle di `via_client`
  (`comments`, `ticket_events`, `decision_requests`, `project_decisions`,
  `change_log`, `milestone_events`), di DEFAULT dalla variabile di transazione
  `stubwise.via_oauth_app_id` che imposta SOLO il server
  (`withViaClientTransactions`), più `recordChange` e la correzione di una
  decisione esplicite. `via_client` resta `claude_code`: un valore nuovo lì
  manderebbe in 500 un server vecchio sulla storia, e il registro è
  append-only.
- Il nome si DERIVA a lettura (`viaApp: { id, name } | null`, una sottoquery
  correlata in `services/via-oauth-app.ts`): una rinomina vale anche per le
  righe vecchie. Solo sulle righe di una PERSONA.
- Limite noto (lo stesso di `via_client`): una scrittura su quelle tabelle
  fuori da una transazione, e non dal registro, non porta il segno.
