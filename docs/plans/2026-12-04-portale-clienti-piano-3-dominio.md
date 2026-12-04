# Fetta 3 — Il dominio del portale e il TLS on-demand: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** ogni progetto può avere un dominio del portale
(`drive.calvizie.net`) e una lingua del portale; le impostazioni dicono se il
DNS punta qui e se il certificato è attivo; Caddy ottiene il certificato solo
per i domini che il server approva.

**Architettura:** `projects.portal_domain` (unico, minuscolo) e
`projects.portal_language`; un endpoint interno `GET
/internal/portal/tls-ask?domain=` che Caddy interroga prima di chiedere un
certificato; un blocco di sito catch-all `https://` con `tls { on_demand }`
in `caddy.d/portal.caddy.example`, che in questa fetta proxa solo
`/portal-api/*` e risponde 404 al resto (le pagine arrivano con la fetta 4).

**Spec:** design §1 (`projects.portal_domain`), §3 «Dominio del portale»,
§4 «Indirizzo e routing», «Lasciato a chi costruisce» (struttura Caddy).
Indice: `docs/plans/2026-12-04-portale-clienti-piano.md`.

## Vincoli di questa fetta

- Il dominio si normalizza in UN posto, `normalizePortalDomain` in
  `packages/shared/src/portal-domain.ts`: trim, minuscolo, punto finale tolto,
  IDN in punycode (`new URL("https://" + x).hostname`); rifiutati: schema,
  porta, percorso, query, `@`, un IP (v4 o v6), un nome senza punto,
  `localhost` e `*.localhost`, oltre 253 caratteri. Errore `invalid_domain`.
- Il dominio del portale non può essere l'host dell'istanza (`PUBLIC_URL`):
  400 `portal_domain_is_instance`. Un sottodominio dell'istanza è ammesso: il
  cookie di sessione dell'app è host-only (`SESSION_COOKIE_OPTIONS` non ha
  `domain`) e non arriva al portale, né il contrario.
- Unico fra i progetti (anche archiviati): 409 `portal_domain_taken`.
- L'`ask` risponde 200 SOLO se il dominio è il `portal_domain` di un progetto
  NON archiviato con almeno un cliente vivo; 404 altrimenti (anche per un
  dominio malformato). Non è esposto: Caddy non proxa `/internal/*` né dal
  sito principale né da quello del portale, e il server non pubblica porte.
- La lingua del portale: `portal_language` (enum `language` esistente,
  default `en`), scelta del design («lingua del progetto, default inglese»):
  il progetto oggi non ha una lingua, quindi la colonna è propria del portale.
- Lo stato DNS e certificato è una LETTURA diagnostica: mai un errore che
  blocca il salvataggio del dominio. Resolver e sonda TLS sono iniettati
  (opzioni di `buildApp`), perché nei test una chiamata di rete vera fa
  fallire il test (`network-guard.ts`).
- Il blocco Caddy del portale vive in `caddy.d/` (glob già importato), MAI
  nel Caddyfile principale: un `https://` catch-all aggiungerebbe un listener
  `:443` a ogni istanza self-hosted (stesso ragionamento del relay,
  `caddy.d/README.md`). Nel Caddyfile principale va solo l'opzione globale
  `on_demand_tls`, inerte senza siti `on_demand`.

## Review Focus

1. `ask` con un dominio di un progetto archiviato, o senza clienti vivi, o
   con maiuscole e punto finale (`Drive.Calvizie.NET.`): 404 nei primi due,
   200 nel terzo (normalizzato). Test in Task 2.
2. `ask` col dominio dell'istanza o con un dominio qualunque: 404 (nessun
   certificato a un dominio puntato a caso). Test in Task 2.
3. Un progetto che toglie il dominio (`portalDomain: null`): `ask` risponde
   404 subito. Test in Task 2.
4. Due progetti che salvano lo stesso dominio insieme: uno 409, l'altro
   salva (indice unico, non un controllo prima dell'UPDATE). Test in Task 2.
5. Un risultato del resolver lento o in errore: lo stato dice `unresolved`
   entro il timeout (3 s), mai un 500. Test in Task 2.

---

### Task 1: Contratto

**Chi:** S. **Aspetta:** fetta 2 in `main`. **Sblocca:** R (Task 4).

**Files:** Create `packages/shared/src/portal-domain.ts`, `packages/shared/src/portal-domain.test.ts`; Modify `packages/shared/src/schemas/project.ts`, `packages/shared/src/change-log.ts`, `packages/shared/src/index.ts`, `packages/api-client/src/endpoints/projects.ts`, `packages/api-client/src/endpoints/projects.test.ts`.

**Interfaces — Produces:**
- `normalizePortalDomain(raw: string): { ok: true; value: string } | { ok: false; error: "invalid_domain" }`.
- `projectSchema.portalDomain: string|null .default(null)`, `projectSchema.portalLanguage: languageSchema.default("en")`; `updateProjectSchema.portalDomain?: string|null`, `portalLanguage?`.
- `portalStatusSchema` = `{ domain: string|null, target: string (l'host dell'istanza, per il CNAME), dns: "not_set"|"points_here"|"elsewhere"|"unresolved", certificate: "active"|"pending"|"unknown", smtpConfigured: boolean, liveClients: number }`.
- Change-log: `project.portal_domain_changed` (prima/dopo il dominio: è un nome pubblico, entra nel registro).
- api-client `projects.portalStatus(projectId)` → `GET /api/projects/:projectId/portal-status`.

- [ ] **Step 1: test** `portal-domain.test.ts`: `"Drive.Calvizie.NET."` → `drive.calvizie.net`; `"https://x.it"`, `"x.it:8443"`, `"x.it/a"`, `"10.0.0.1"`, `"[::1]"`, `"intranet"`, `"a.localhost"` → `invalid_domain`; `"bücher.example"` → `xn--bcher-kva.example`. Un `projectSchema` SENZA i due campi si legge con `null` e `"en"`.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/portal-domain.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** build di shared; `src/portal-domain.test.ts`, `src/change-log.test.ts`, `src/schemas/load-isolated.test.ts`, e nell'api-client `src/endpoints/projects.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto del dominio del portale`.

### Task 2: Migrazione 0259, dominio nel progetto, stato e `ask`

**Chi:** S. **Aspetta:** Task 1.

**Files:**
- Create: `packages/db/drizzle/0259_portal_domain.sql`, `packages/db/src/migration-0259.test.ts`, `apps/server/src/portal/host.ts`, `apps/server/src/portal/status.ts`, `apps/server/src/routes/portal-tls.ts`, `apps/server/src/routes/portal-tls.test.ts`, `apps/server/src/routes/portal-status.test.ts`
- Modify: `packages/db/src/schema.ts`, `packages/db/drizzle/meta/_journal.json`, `apps/server/src/routes/projects.ts` (PATCH e lettura del progetto; rotta `portal-status` registrata PRIMA di `GET /:projectId` come le altre letterali), `apps/server/src/services/project-clients.ts` (`portalUrl` = `https://<portal_domain>/` quando c'è), `apps/server/src/app.ts` (registrazione di `portalTlsRoutes` senza prefisso; opzioni `portalDnsResolver`, `portalCertificateProbe`)

**Interfaces — Produces:**
- Colonne `projects.portal_domain` text NULL con indice unico, CHECK `portal_domain = lower(portal_domain)`; `projects.portal_language` `language` NOT NULL default `'en'`.
- `portalProjectForHost(db, host: string): Promise<{ projectId: string; language: "en"|"it" } | null>` in `apps/server/src/portal/host.ts`: normalizza l'host (toglie la porta), e risponde solo per progetto non archiviato con ≥1 cliente vivo. I chiamanti gli passano `request.hostname` (con `TRUST_PROXY=true` viene dall'`X-Forwarded-Host` che scrive Caddy), MAI un parametro, una query o un corpo della richiesta. UNICA regola di «questo host è un portale attivo», usata da `ask` (qui) e dal middleware (fetta 4).
- `portalStatus(db, deps, projectId): Promise<PortalStatus>` in `status.ts`; `deps = { resolve: (host) => Promise<string[]>, probeCertificate: (host) => Promise<"active"|"pending">, instanceHost, smtpConfigured }`. `points_here` se gli indirizzi del dominio intersecano quelli dell'host dell'istanza; timeout 3 s per ciascuna sonda.
- Rotte: `GET /internal/portal/tls-ask?domain=` (`access: { kind: "public" }`, `mcp: { exclude: "infra" }`); `GET /api/projects/:projectId/portal-status` (`project.settings.manage`, azione `projects.portalStatus`). Il PATCH esistente (`projects.update`) accetta `portalDomain` e `portalLanguage`.

- [ ] **Step 1: test** `migration-0259.test.ts` (unicità, CHECK minuscolo, default `en`); `portal-tls.test.ts`: i casi del Review Focus 1–3; `portal-status.test.ts`: con resolver finto `points_here`/`elsewhere`/`unresolved` (resolver che non risponde entro 3 s), sonda finta `active`/`pending`, `smtpConfigured` dal `mailTransport`, un Developer → 403; PATCH: dominio doppio in `Promise.all` → uno 200 e uno 409 `portal_domain_taken`; dominio dell'istanza → 400 `portal_domain_is_instance`; `"x.it:80"` → 400 `invalid_domain`; la voce del registro `project.portal_domain_changed`.
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0259.test.ts` e `pnpm --filter @stubwise/server exec vitest run src/routes/portal-tls.test.ts src/routes/portal-status.test.ts` → FAIL.
- [ ] **Step 3:** implementa; il resolver di produzione è `dns.promises.resolve4/resolve6` + `resolveCname` seguito; la sonda è `tls.connect({ host, servername: host, port: 443 })` con `rejectUnauthorized: true` (handshake riuscito = `active`).
- [ ] **Step 4:** gli stessi file, più `src/routes/projects.test.ts`, `src/mcp-parity.test.ts`, `src/auth/route-access.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): dominio del portale e ask del TLS`.

### Task 3: Caddy

**Chi:** S. **Aspetta:** Task 2.

**Files:** Modify `Caddyfile` (blocco di opzioni globali in testa), `caddy.d/README.md` (sezione «Attivare i portali clienti»), `docker-compose.yml` (commento sul volume `caddy.d`); Create `caddy.d/portal.caddy.example`, `scripts/caddy-portal.test.mjs`.

**Forma del blocco** (`portal.caddy.example`, attivato copiandolo in `caddy.d/portal.caddy`):

```
https:// {
	tls {
		on_demand
	}
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Referrer-Policy "no-referrer"
		-Server
	}
	handle /portal-api/* {
		reverse_proxy {$SERVER_UPSTREAM:server:3000}
	}
	handle {
		respond 404
	}
}
```

Opzione globale nel `Caddyfile`: `on_demand_tls { ask http://{$SERVER_UPSTREAM:server:3000}/internal/portal/tls-ask }`.

- [ ] **Step 1: test** `scripts/caddy-portal.test.mjs` (`node --test`): nel `Caddyfile` e in `portal.caddy.example` nessun matcher o `reverse_proxy` copre `/internal`; il blocco del portale proxa SOLO `/portal-api/*`; l'opzione globale `ask` punta a `/internal/portal/tls-ask`; `portal.caddy.example` non matcha il glob `*.caddy`.
- [ ] **Step 2:** `node --test scripts/caddy-portal.test.mjs` → FAIL.
- [ ] **Step 3:** scrivi i file; poi verifica la sintassi: `docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$PWD/caddy.d:/etc/caddy/conf.d:ro" -e DOMAIN=:80 caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile` sia senza sia con una copia `portal.caddy` (in una dir temporanea) → exit 0 in entrambi. Se la versione di Caddy segnala `ask` come deprecato, usa la forma `permission http { endpoint … }` e aggiorna il test. Ferma i container e chiudi Docker se l'hai aperto tu.
- [ ] **Step 4:** `node --test scripts/caddy-portal.test.mjs scripts/caddy-csp.test.mjs` → PASS.
- [ ] **Step 5: commit** `feat(caddy): blocco on-demand dei portali clienti`.

### Task 4: Renderer — dominio, lingua e stato nella sezione Clienti

**Chi:** R. **Aspetta:** Task 1.

**Files:**
- Create: `apps/desktop/src/renderer/pages/settings/PortalDomainCard.tsx`, `pages/settings/PortalDomainCard.test.tsx`, `apps/desktop/src/renderer/data/projectSettings/portal.ts`, `data/projectSettings/portal.test.ts`
- Modify: `data/model.ts` (`Project.portalDomain`, `Project.portalLanguage`, `PortalStatus`), `data/projectSettings/index.ts`, `data/projectSettings/seed.ts` (AUD con `drive.acme-audit.example`, stato finto `points_here`/`active`), `data/backend/real/projectGeneral.ts` (o un nuovo `projectPortal.ts` collegato in `backend/real/index.ts`: `getPortalStatus`, `setPortalDomain`, `setPortalLanguage`, lettura con `?? null`/`?? "en"`), `data/queries/projectSettings.ts`, `pages/settings/ClientsSettings.tsx` (card in testa; «Copia link» per cliente da `portalUrl`), `data/projectSettings/changeTypes.ts`, locali `en.json`/`it.json` (`clients.portal.*`, `changelog.kinds.project.portal_domain_changed`)

**Comportamento:** campo dominio con normalizzazione in anteprima (`normalizePortalDomain`), scelta della lingua (inglese/italiano), istruzioni DNS («crea un record CNAME da `<dominio>` a `<target>`»), tre stati («DNS non punta qui», «Certificato in attesa», «Certificato attivo»), avviso bloccante se `smtpConfigured` è falso («Il portale manda i link via email: configura SMTP sull'istanza») o se non ci sono clienti vivi. «Ricontrolla» rilegge lo stato.

- [ ] **Step 1: test:** i quattro stati mostrano il testo giusto; `x.it:80` mostra l'errore di formato prima dell'invio; il 409 dice «dominio già usato da un altro progetto»; senza SMTP compare l'avviso; il vero legge una risposta SENZA `portalDomain` come null (fixture senza il campo, apposta).
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/settings/PortalDomainCard.test.tsx` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** i test sopra più `src/renderer/data/projectSettings/portal.test.ts`, `src/renderer/pages/settings/ClientsSettings.test.tsx`, `src/renderer/i18n/parity.test.ts`, `src/renderer/data/seed.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): dominio del portale nelle impostazioni`.

### Task 5: Invariante e deploy-log

**Chi:** S. **Aspetta:** Task 3, 4.

**Files:** Modify `docs/invariants/portal.md` (sezione «Il dominio e il TLS»: `normalizePortalDomain` unico; `ask` vuole progetto vivo e cliente vivo; il blocco solo in `caddy.d`; `/internal/*` mai proxato), `docs/operations/deploy-log.md`, `CLAUDE.md` («Architettura runtime»: il blocco opzionale del portale; indice del deploy-log).

- [ ] **Step 1:** voce **«Dominio del portale» (fetta 3)**: migrazione 0259. Nessuna env nuova (usa `SERVER_UPSTREAM`). **Ordine**: backup; `server` (healthy); `caddy` (porta l'opzione globale `on_demand_tls`). **Attivazione sul nostro VPS**: `cp caddy.d/portal.caddy.example caddy.d/portal.caddy` e `docker compose up -d caddy`. **DNS**: per ogni portale un CNAME `<dominio> → <host dell'istanza>` (o A/AAAA agli stessi indirizzi) presso il registrar del cliente; poi nella sezione Clienti «Ricontrolla» deve dire «Certificato attivo» al primo accesso https (il certificato si chiede alla prima connessione). Controllo: `curl -sI https://<dominio>/portal-api/x` → 404 dal server (non un errore TLS); `curl -sI https://<dominio>/api/auth/me` → 404 di Caddy. **Rollback**: `caddy` e `server` insieme, togliendo PRIMA `caddy.d/portal.caddy` (senza il server nuovo l'`ask` risponderebbe 404 a tutto, quindi nessun certificato nuovo; quelli già emessi restano nel volume `caddy-data` e sono innocui). Le colonne restano.
- [ ] **Step 2: commit** `docs: dominio del portale (invariante, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/portal-domain.test.ts src/change-log.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/projects.test.ts src/reader.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0259.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/portal-tls.test.ts src/routes/portal-status.test.ts src/routes/projects.test.ts src/mcp-parity.test.ts src/auth/route-access.test.ts`
- `node --test scripts/caddy-portal.test.mjs scripts/caddy-csp.test.mjs`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/settings/PortalDomainCard.test.tsx src/renderer/data/projectSettings/portal.test.ts src/renderer/pages/settings/ClientsSettings.test.tsx src/renderer/data/seed.test.ts src/renderer/i18n/parity.test.ts`
- `pnpm lint`
