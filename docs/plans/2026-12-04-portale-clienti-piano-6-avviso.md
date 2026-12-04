# Fetta 6 — L'avviso dei caricamenti del cliente: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** quando un cliente carica file nel portale, chi segue il
progetto e il responsabile del cliente ricevono UN avviso («Acme ha caricato
3 file in Clienti/Acme») in inbox e push, raggruppando i caricamenti
ravvicinati.

**Architettura:** ogni caricamento del portale apre o allunga una riga di
`drive_client_upload_batches` nella transazione dell'upload; un poller del
worker pubblica le righe ferme da 10 minuti come `drive.client_upload`
(`notification_kind` nuovo, in una migrazione sua).

**Spec:** design §4 «Avvisi al team»; «Vincoli» (notifiche e rollback).
Indice: `docs/plans/2026-12-04-portale-clienti-piano.md`.

## Vincoli di questa fetta

- `ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'drive.client_upload'`
  da solo nella 0263; la tabella nella 0262. Nessuna migrazione dello stesso
  batch usa il valore.
- Finestra: `CLIENT_UPLOAD_QUIET_MS = 10 * 60 * 1000` dall'ULTIMO caricamento.
  Tetto di sicurezza: un lotto aperto da più di 60 minuti si pubblica anche
  se i caricamenti continuano (chi carica per un'ora non tiene muto il team).
- Un lotto è per cliente (non per persona né per sottocartella); il testo
  nomina il percorso della cartella RADICE del cliente
  (`driveFolderPath`, es. «Clienti/Acme») e il numero di file; il link apre
  `#/p/<code>/drive?dir=<radice del cliente>`.
- Destinatari: chi SEGUE il progetto (`project_follows`) ed è ancora membro,
  più il responsabile del cliente se è membro; senza doppioni. Nessuna email
  al team.
- Il testo viene da template i18n (`packages/i18n`), mai da un modello.
- I campi che il client legge sulla card si DERIVANO a lettura dove possibile
  (CLAUDE.md, «I campi … si DERIVANO A LETTURA»): nel payload solo ciò che è
  vero solo al momento (numero di file del lotto, nome del cliente di
  allora, id della cartella radice); il codice del progetto per il link si
  legge dal progetto.
- Un file caricato e poi cancellato dal cliente prima della pubblicazione
  conta comunque (è un fatto: è stato caricato). Accettato.

## Review Focus

1. Tre caricamenti a 4 minuti l'uno dall'altro: un solo avviso, 10 minuti
   dopo l'ultimo, con «3 file». Test in Task 2.
2. Il responsabile che segue anche il progetto: una sola card. Test in
   Task 2.
3. Il responsabile che non è più membro del progetto: nessuna card per lui.
   Test in Task 2.
4. Due worker o due giri del poller insieme: il lotto si pubblica una volta
   (`FOR UPDATE SKIP LOCKED` + `published_at` nello stesso UPDATE). Test in
   Task 2.
5. Un client vecchio dell'app (desktop non aggiornato) che riceve una card
   `drive.client_upload`: `readerSchema` la porta come `UNKNOWN` senza far
   fallire l'inbox. Test in Task 1.

---

### Task 1: Contratto, enum e catalogo

**Chi:** S. **Aspetta:** fetta 5 in `main`. **Sblocca:** R (Task 4).

**Files:**
- Create: `packages/db/drizzle/0262_drive_client_upload_batches.sql`, `packages/db/drizzle/0263_drive_client_upload_kind.sql`, `packages/db/src/migration-0262.test.ts`, `packages/db/src/migration-0263.test.ts`
- Modify: `packages/db/src/schema.ts` (`notificationKind` + valore; `driveClientUploadBatches`), `packages/db/drizzle/meta/_journal.json`, `packages/shared/src/schemas/notification.ts` (kind ed evento), `packages/shared/src/alerts/catalog.ts` (`AlertGroup` + `drive`; riga `row("drive.client_upload", "drive", "member", "off", true, ["project_follower", "client_responsible"], { mandatoryOnly: true })` con le due `MandatoryReason` nuove; il kind nell'elenco dei kind del catalogo), `packages/shared/src/alerts/catalog.test.ts`, `packages/notifications/src/actions.ts`, `format.ts`, `routing.ts`, `dispatch.ts`, `publish.ts`, `push/payload.ts`, `alert-recipients.ts`, `packages/i18n/src/catalog.ts` (`drive.clientUpload.title`/`body`, en e it, con plurale)
- Test: `packages/notifications/src/format.test.ts`, `packages/notifications/src/alert-recipients.test.ts`, `packages/notifications/src/publish-catalog.test.ts`

**Interfaces — Produces:**
- `drive_client_upload_batches`: `id`, `project_id` → projects cascade, `client_id` → project_clients cascade, `file_count` int, `first_at`, `last_at`, `published_at` NULL; indice unico parziale `(client_id) where published_at is null` (un lotto aperto per cliente); indice `(last_at) where published_at is null`.
- Evento `{ kind: "drive.client_upload", projectId, clientId, clientName, rootFolderId, fileCount }`. Il modello è il commit `9df59ed10` (`member.added`): stessi file, stesso ordine.

- [ ] **Step 1: test:** le due migrazioni (unicità del lotto aperto; il valore d'enum esiste); `format.test.ts`: «Acme ha caricato 1 file in Clienti/Acme» e «… 3 file …» in en e it; `alert-recipients.test.ts`: follower e responsabile, senza doppioni, il non membro escluso; `catalog.test.ts`: la riga c'è e il gruppo `drive` è in `ALERT_GROUPS`; `packages/shared/src/schemas/notification.ts`: una lista d'inbox con un kind sconosciuto si legge con `readerSchema` (già coperto: aggiungi il caso con `drive.client_upload` letto da uno schema di PRIMA, cioè senza il valore).
- [ ] **Step 2:** `pnpm --filter @stubwise/notifications exec vitest run src/format.test.ts` → FAIL.
- [ ] **Step 3:** implementa. **Step 4:** build di `db`, `shared`, `i18n`, `notifications`; i test sopra e `pnpm --filter @stubwise/db exec vitest run src/migration-0262.test.ts src/migration-0263.test.ts` → PASS.
- [ ] **Step 5: commit** `feat: kind drive.client_upload e lotti dei caricamenti`.

### Task 2: Il lotto all'upload e il poller del worker

**Chi:** S. **Aspetta:** Task 1.

**Files:**
- Create: `packages/db/src/client-upload-batches.ts` (`recordClientUpload(tx, { projectId, clientId, at })`: UPSERT sull'indice parziale, `file_count + 1`, `last_at = at`), `apps/worker/src/drive/client-upload-notify.ts`, `apps/worker/src/drive/client-upload-notify.test.ts`
- Modify: `apps/server/src/portal/folder.ts` (`portalUpload` chiama `recordClientUpload` nella transazione che inserisce la riga), `apps/worker/src/index.ts` (`startClientUploadNotifyPoller`, ogni 60 s), `apps/worker/src/config.ts` (nessuna env: costanti nel modulo)
- Test: `apps/server/src/routes/portal-folder.test.ts` (un upload crea o allunga il lotto)

**Interfaces — Produces:** `startClientUploadNotifyPoller(deps): { stop(): Promise<void> }`; `publishDueClientUploads(db, publish, now): Promise<number>` (esportata per i test): prende con `FOR UPDATE SKIP LOCKED` i lotti con `last_at <= now - 10 min` o `first_at <= now - 60 min`, scrive `published_at` e pubblica nella stessa transazione, ai destinatari dei Vincoli.

- [ ] **Step 1: test** in `client-upload-notify.test.ts` (Postgres vero, `now` iniettato): i quattro casi del Review Focus 1–4; «un lotto aperto da 61 minuti con caricamenti ogni 5 si pubblica»; «dopo la pubblicazione, un caricamento nuovo apre un lotto nuovo»; «un cliente archiviato prima della pubblicazione: l'avviso parte lo stesso (il fatto è avvenuto)».
- [ ] **Step 2:** `pnpm --filter @stubwise/worker exec vitest run src/drive/client-upload-notify.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando e `pnpm --filter @stubwise/server exec vitest run src/routes/portal-folder.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(worker): avviso raggruppato dei caricamenti del cliente`.

### Task 3: MCP

**Chi:** S. **Aspetta:** Task 1.

Nessuna rotta nuova: la card arriva dall'inbox già nel catalogo. Verifica solo che il formato testuale dell'inbox lato MCP (se `packages/mcp` formatta i kind) non fallisca su un kind nuovo.

- [ ] **Step 1:** `grep -rn "closure.applied" packages/mcp/src`: se c'è un elenco di kind, aggiungi `drive.client_upload` con un test in quel file e un changeset; se non c'è, nessuna modifica e lo scrivi nella PR.

### Task 4: Renderer — la card

**Chi:** R. **Aspetta:** Task 1 (contratto).

**Files:**
- Modify: `apps/desktop/src/renderer/notifications/NotificationItem.tsx` (o il registro dei kind accanto), `src/renderer/pages/home/blocks/registry.ts`, `src/renderer/data/seed/notifications.ts` (una card «Acme Srl ha caricato 3 file in Clienti/Acme Srl» per il responsabile del seme), `src/renderer/data/backend/real/` (la lettura della card: campi con `?? null`), le pagine delle preferenze degli avvisi (gruppo `drive`), locali (`notifications.driveClientUpload.*`, `alerts.groups.drive`)
- Create: `src/renderer/notifications/NotificationItem.driveClientUpload.test.tsx`

- [ ] **Step 1: test:** la card mostra cliente, numero e percorso; il clic apre `#/p/AUD/drive?dir=<id>`; nelle preferenze il gruppo «Drive» ha la riga, accesa per il telefono.
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/notifications/NotificationItem.driveClientUpload.test.tsx` → FAIL.
- [ ] **Step 3:** implementa. **Step 4:** il test sopra, `src/renderer/notifications/NotificationItem.closure.test.tsx`, `src/renderer/data/seed.test.ts`, `src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): card dei caricamenti del cliente`.

### Task 5: Invariante e deploy-log

**Chi:** S. **Aspetta:** Task 2, 4.

**Files:** Modify `docs/invariants/portal.md` (sezione «L'avviso»: i Vincoli di questa fetta), `docs/operations/deploy-log.md`, `CLAUDE.md` (indice).

- [ ] **Step 1:** voce **«Avviso dei caricamenti del cliente» (fetta 6)**: migrazioni 0262 (tabella) e 0263 (SOLO `ADD VALUE 'drive.client_upload'`). **`notification_kind` nuovo**: vedi il rollback. Nessuna env. **Ordine**: backup; `server` (applica le due migrazioni, healthy); `worker` senza lavoro dell'agente in corso né giro notturno («Worker fail-on-restart»); `caddy`. **Controllo**: un caricamento di prova dal portale; dopo 10 minuti una card nell'inbox del responsabile; `select count(*) from drive_client_upload_batches where published_at is null and last_at < now() - interval '15 minutes';` → 0. **Rollback**: `server`, `worker` e `caddy` scendono INSIEME. ⚠️ Prima della discesa del server, perché `drive.client_upload` è un `notification_kind` nuovo (500 su `/api/inbox` per il server di prima finché ne esistono righe): `delete from notifications where kind = 'drive.client_upload';`. Si perde solo l'avviso; il valore dell'enum resta ed è innocuo; i lotti aperti restano nella tabella senza consumatori.
- [ ] **Step 2: commit** `docs: avviso dei caricamenti del cliente (invariante, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/db exec vitest run src/migration-0262.test.ts src/migration-0263.test.ts`
- `pnpm --filter @stubwise/shared exec vitest run src/alerts/catalog.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/notifications exec vitest run src/format.test.ts src/alert-recipients.test.ts src/publish-catalog.test.ts src/actions.test.ts`
- `pnpm --filter @stubwise/worker exec vitest run src/drive/client-upload-notify.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/portal-folder.test.ts src/routes/inbox.test.ts`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/notifications/NotificationItem.driveClientUpload.test.tsx src/renderer/notifications/NotificationItem.closure.test.tsx src/renderer/data/seed.test.ts src/renderer/i18n/parity.test.ts`
- `pnpm lint`
