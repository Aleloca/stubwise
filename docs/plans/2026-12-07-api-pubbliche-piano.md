# API pubbliche — piano generale

> **Per chi esegue:** questo file fissa ordine, confini e NOMI condivisi fra
> le tre fette. Ogni fetta ha il suo piano a task:
> `2026-12-07-api-pubbliche-piano-1-chiavi.md`,
> `…-piano-2-compatibilita.md`, `…-piano-3-webhook.md`. Si legge prima il
> design (`2026-12-07-api-pubbliche-design.md`), poi questo, poi il piano
> della propria fetta.

**Obiettivo:** chiavi API granulari, tutta l'API di progetto/istanza resa
pubblica con una regola di compatibilità verificata in CI e documentata
nella guida, webhook sui dati legati alle chiavi.

## Ordine e rilasci

1. **Fetta 1 — chiavi** (server + app + MCP). PR propria, deploy proprio.
2. **Fetta 2 — compatibilità e documentazione** (server, CI, guida). Parte
   dopo il merge della 1 (usa la classificazione delle rotte).
3. **Fetta 3 — webhook** (db, server, worker, app, MCP). Parte dopo il
   merge della 1; può correre in parallelo alla 2.

Ogni fetta va in produzione da sola (backup, server prima di worker e
caddy). **Nessun annuncio** ai colleghi prima del deploy della terza: la UI
delle chiavi esiste già dalla prima, ma la guida «API» si pubblica con la 2
e il messaggio si manda dopo la 3.

## Nomi condivisi (non si rinominano nei piani di fetta)

**Credenziale e identità** (fetta 1, li usano 2 e 3):
- Prefisso del segreto: `stw_key_`. In DB solo l'hash (stessa funzione dei
  PAT, `hashServerKey`).
- Tabella `api_keys`: `id`, `name`, `service_user_id` (FK `users`, unique),
  `token_hash` (unique), `all_projects` (bool), `project_role_id` (FK
  `roles`, scope `project`), `instance_role_id` (FK `roles`, scope
  `instance`, nullable = nessun permesso d'istanza),
  `rate_limit_per_minute` (int, default 600), `expires_at`, `last_used_at`,
  `revoked_at`, `created_by_user_id`, `created_at`, `updated_at`.
- Tabella `api_key_projects` (`api_key_id`, `project_id`), vuota quando
  `all_projects`.
- `users.is_api_key` (bool, default false): l'utente di servizio. NON è
  `is_agent`.
- `change_log.actor_kind` ammette `api_key` (CHECK allargato).
- `SessionUser.apiKeyId?: string` (presente solo con una chiave), accanto a
  `patId`.
- Servizio `apps/server/src/services/api-keys.ts`, che esporta fra l'altro
  `canManageApiKey(db: Db, actor: SessionUser, keyId: string):
  Promise<boolean>` — la regola «stessi permessi della creazione su TUTTO il
  perimetro» del design. La fetta 3 la usa per i webhook.
- Permesso d'istanza `api_keys.manage` (chiavi su «tutti» o con ruolo
  d'istanza). Il permesso di progetto lo sceglie il piano 1 e lo scrive nel
  suo blocco Interfaces.

**Superficie pubblica** (fetta 1 la introduce, la 2 la documenta e la
congela):
- Ogni rotta ha già `config.mcp` (`apps/server/src/mcp/route-mcp.ts`). La
  superficie pubblica è: **le rotte con `config.mcp.action`, meno quelle
  che dichiarano `config.api = { internal: "<motivo>" }`** (le rotte della
  persona del design: `/api/me/*`, posta e calendario personali, inbox e
  notifiche, preferenze, follow, conversazioni con Claude e chat).
- `isPublicRoute(config): boolean` in
  `apps/server/src/api/public-surface.ts`. Una chiave che chiama una rotta
  non pubblica riceve `403 { code: "api_key_not_allowed" }`.
- Test del registro: ogni rotta con `mcp.action` decide (pubblica di default,
  `internal` con motivo da un elenco chiuso).

**Contratto** (fetta 2):
- Copia congelata della spec pubblica: `docs/api/openapi-public.json`.
- Invariante nuova: `docs/invariants/public-api.md`, citata in CLAUDE.md.
- Guida: sezione `apps/docs/src/content/docs/api/`.

**Eventi e webhook** (fetta 3):
- Outbox degli eventi sui dati: tabella `data_events` (o allargamento di
  `automation_events`: lo decide il piano 3 e lo scrive).
- Tabelle `api_key_webhooks` e `api_key_webhook_deliveries`.
- Consegna nel **worker**.

## Chi fa cosa (orchestrazione)

- Server, worker, MCP, CI e guida: la sessione server.
- UI delle chiavi e dei webhook nell'app (`apps/desktop`): la sessione
  renderer, dopo che il server ha pushato le rotte.
- Review indipendente di ogni PR prima del merge; giro completo dei test in
  CI.
