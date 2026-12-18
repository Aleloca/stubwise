# Chiavi API (7 dic 2026)

Fetta 1 di «API pubbliche» (design
`docs/plans/2026-12-07-api-pubbliche-design.md`, piano
`docs/plans/2026-12-07-api-pubbliche-piano-1-chiavi.md`). Migrazione
`packages/db/drizzle/0259_api_keys.sql`, servizio
`apps/server/src/services/api-keys.ts`, rotte
`apps/server/src/routes/api-keys.ts`, superficie
`apps/server/src/api/public-surface.ts`.

## Una chiave è un utente di servizio, mai una persona

- Ogni chiave (`api_keys`) ha dietro un UTENTE DI SERVIZIO
  (`users.is_api_key`, NON `is_agent`): le colonne d'autore esistenti
  funzionano senza toccare ogni tabella, e la storia dice «chiave <nome>»
  (`change_log.actor_kind = 'api_key'`, il nome è `users.display_name`,
  riscritto a ogni rinomina). `recordChange` ricava `api_key` dall'utente
  (`is_api_key`), non da chi lo chiama: molti servizi passano un attore
  ridotto.
- L'utente di servizio non fa login (né sessione, né PAT, né token della
  chat, né reset della password), non riceve notifiche (`agentUserIds` in
  `packages/notifications/src/publish.ts`), non si assegna
  (`assigneeState` → `missing`), non segue, non è membro, gestore
  (`last_manager`) né full admin nei conteggi, e le rotte di gestione degli
  utenti non lo trovano (404). Non si aggiunge come membro di un progetto o
  di una workspace, né a un reparto (lo stesso rifiuto di Claude): il
  perimetro si cambia solo dalla chiave. Non entra nel reparto di ripiego (trigger
  `users_default_department`), e l'unione dei permessi di reparto lo
  esclude: un reparto non gli aggiunge niente oltre il ruolo della chiave.
- Compare in `GET /api/people` con `isApiKey: true`, solo a chi può
  nominarlo (`visibleApiKeyUserIds`), perché storia e registro ne dicano il
  nome. Nel registro il suo nome non si nasconde mai: non è una persona da
  proteggere.
- `apps/server/src/api-key-person-registry.test.ts` lo tiene sul sorgente:
  chi esclude Claude dalle persone esclude anche le chiavi, e chi legge la
  vista `project_access` decide sulle righe `api_key`. Elenchi chiusi, col
  motivo.

## Il perimetro è una fonte della vista `project_access`

- Una chiave ha un perimetro (alcuni progetti in `api_key_projects`, oppure
  `all_projects`, che comprende anche i progetti creati dopo) e un ruolo di
  progetto. Entra nella vista `project_access` come terza fonte, `api_key`,
  una riga per progetto, solo per le chiavi non revocate: visibilità e
  permessi (`projectAccessPermissionsSql`, `projectAccessSql`, le funzioni
  di `access.ts`, la copia del worker) la vedono senza un ramo parallelo.
- Chi legge PERSONE dalla vista usa `projectAccessRowCounts`, che esclude
  le righe `api_key`. Un ruolo usato da una chiave è «in uso» e i progetti
  del suo perimetro contano per l'anti-escalation di chi lo modifica.

## Il ruolo d'istanza sta sull'utente di servizio, e non è mai full admin

- `api_keys.instance_role_id` è la SCELTA (null = nessun permesso
  d'istanza); quello che vale sta su `users.instance_role_id` dell'utente
  di servizio (`setServiceUserRole`, stessa transazione). Per «nessuno»
  punta al ruolo di sistema vuoto `api_key_base`: non si elenca, non si
  assegna a una persona (404), non si modifica né si elimina (409
  `role_required_by_system`).
- Un ruolo d'istanza con `instance.full_admin` non si dà mai a una chiave
  (400 `full_admin_not_allowed`): con lui il perimetro non conterebbe più.
  Né ci si arriva DOPO: un ruolo d'istanza usato da una chiave viva non
  riceve `instance.full_admin` (409 `full_admin_not_allowed` in
  `updateRole`), e `findApiKeyUser` lo toglie comunque dai permessi di un
  utente chiave (difesa in profondità, review della #194).
  «Admin su tutti i progetti» è `all_projects` col ruolo di progetto più ampio.

## Non-escalation a creazione e modifica; gestire chiede tutto il perimetro

- Creare: in OGNI progetto del perimetro (archiviati compresi; «tutti» =
  ogni progetto esistente) `project.settings.manage` e i permessi del ruolo
  di progetto (`assertNoEscalation`). Con «tutti», un ruolo d'istanza o un
  perimetro vuoto serve anche `api_keys.manage` e la non-escalation
  d'istanza. Un full admin passa.
- Vedere da gestore, modificare, rigenerare, revocare (e, con la fetta 3,
  gestirne i webhook) chiede la STESSA regola su tutto il perimetro
  (`canManageApiKey`): chi gestisce uno solo dei suoi progetti la vede in
  sola lettura (`canManage: false`). Una modifica la controlla sul
  perimetro vecchio e su quello nuovo.
- La regola vale a creazione e modifica: se chi l'ha creata perde permessi,
  la chiave continua a funzionare.

## Il segreto esce una volta, solo dall'app, con la riconferma

- `stw_key_…`: in DB solo `hashServerKey(token)`. Esce nella risposta di
  creazione e di rigenerazione, mai in un elenco, in un log o nel registro
  (le voci portano il perimetro, mai il segreto né l'hash).
- Creare e rigenerare dichiarano `config.reauth`: un PAT e una chiave non
  la soddisfano mai, quindi l'MCP le esclude per costruzione (come
  `POST /api/pats`).

## La superficie pubblica: azioni MCP meno `config.api.internal`

- Una chiave chiama solo le rotte con `config.mcp.action` che non dichiarano
  `config.api = { internal: "<motivo>" }` (`isPublicRoute`); altrimenti 403
  `api_key_not_allowed`, prima della riconferma. I PAT e le sessioni non ne
  risentono.
- I motivi sono un elenco chiuso (`API_INTERNAL_REASONS`). Un plugin
  interamente interno si marca dove si registra (`apiInternal` in
  `app.ts`), una rotta sparsa nel suo `config`; le rotte con
  `mcp.owner: "mcp"` sono interne da sole. La regola attesa sta in UN posto,
  `expectedInternal` di `apps/server/src/api/public-surface.test.ts`: una
  rotta della persona nuova la dichiara lì e sulla rotta. `GET /api/auth/me`
  resta pubblica: è l'unico modo per una chiave di leggere i propri permessi.

## La revoca vale alla richiesta dopo; il tetto è per chiave

- Revocare scrive `revoked_at` e disattiva l'utente di servizio nella
  stessa transazione; nessuna cache, quindi la richiesta successiva è 401.
  Le righe restano: la storia resta attribuita. Una chiave revocata non
  tiene in ostaggio i suoi ruoli: l'utente di servizio torna ad `api_key_base`,
  e eliminare il ruolo di progetto la lascia senza (`ON DELETE SET NULL`;
  una chiave viva ha sempre il suo, CHECK `api_keys_live_role_chk`).
  Rigenerare tiene id e utente, cambia solo l'hash.
- Tetto per chiave (`rate_limit_per_minute`, default 600): finestra fissa
  di 60 secondi, 429 `rate_limited` con `Retry-After`. **Limite accettato**:
  il conteggio è in memoria, per processo (registro dei rimandi).

## Il token delle app esterne usa la stessa superficie (17 dic 2026)

- Il token d'accesso di un'app OAuth («Accedi con Stubwise», sviluppo
  prodotti, fetta 6; `docs/invariants/oauth.md`) chiama la stessa superficie
  pubblica di una chiave (`isPublicRoute`), con il suo codice: 403
  `oauth_not_allowed`. Il tetto per app riusa `api-key-rate-limit.ts`, con la
  stessa chiave di finestra prefissata (`oauth:<app>`) e lo stesso limite
  accettato (in memoria, per processo). Le rotte delle app (`/api/oauth-apps`)
  sono interne `credentials`, come quelle delle chiavi.
