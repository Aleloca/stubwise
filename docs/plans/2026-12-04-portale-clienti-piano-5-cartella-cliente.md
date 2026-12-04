# Fetta 5 — La cartella del cliente nel portale: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** nel portale il cliente vede la sua cartella e le
sottocartelle, scarica tutto, carica file, crea sottocartelle, e rinomina,
sposta e cancella solo ciò che ha creato il cliente. Nel Drive interno il
team vede chi del cliente ha caricato e, con `drive.manage`, ripristina ciò
che un cliente ha cancellato.

**Architettura:** un autore «cliente» su `drive_files` e `drive_folders`
(accanto all'utente, mai insieme); le rotte `/portal-api/…` della cartella,
che riusano il servizio del Drive (fetta 1) passando un AUTORE invece di un
viewer, e confinano ogni id nel sottoalbero della cartella del cliente con
404; la UI nel bundle del portale (fetta 4).

**Spec:** design §1 «Autore di file e cartelle», §2 ultimo punto, §4 «Cosa
vede e fa il cliente», «Contenuto dei file», «Vincoli» (404, anteprima
inline). Indice: `docs/plans/2026-12-04-portale-clienti-piano.md`.

## Vincoli di questa fetta

- Ogni id ricevuto da una rotta del portale (cartella, file, destinazione)
  deve stare in `folderSubtreeIds(rootFolderId)` del cliente della sessione,
  altrimenti 404 `not_found` — anche se esiste, anche se è dello stesso
  progetto. Un file alla radice del Drive (`folder_id` null) non è mai nel
  sottoalbero.
- I riferimenti Google non compaiono mai (sono fuori dall'albero per
  costruzione, fetta 1); le righe `hidden` neppure.
- Il cliente può: caricare (100 MB, tipi della Chat, 30 al minuto per
  sessione), creare sottocartelle, scaricare e vedere in anteprima ogni file
  del suo albero. Rinominare, spostare (solo dentro il suo albero),
  cancellare: SOLO elementi con autore cliente dello STESSO cliente
  (qualunque persona di quel cliente). La cartella radice del cliente non si
  rinomina, sposta né cancella dal portale. Una cartella con elementi vivi
  non si cancella (409 `folder_not_empty`, stessa regola interna).
- Autore mostrato: per il team il NOME (`users.display_name`, o la parte
  locale dell'email se manca il nome — mai l'email intera), per il cliente
  l'email. Un utente eliminato: «Team».
- Anteprima inline dal portale solo se l'origine dello storage è diversa da
  `https://<host del portale>` e per i tipi di `inlineContentTypeFor`;
  altrimenti `attachment` (`docs/invariants/drive.md`). Le aperture del
  cliente NON si contano: `drive_opens` ha un utente come persona, e il
  cliente non entra nei «Più usati» (scelta del piano).
- Cancellare dal portale = lapide con `deleted_by_portal_client_id` /
  `deleted_by_portal_email`. L'oggetto nello storage di un file cancellato da
  un cliente resta 30 giorni (`CLIENT_TRASH_RETENTION_DAYS = 30`):
  `purgeDeletedDriveObjects` salta quelle lapidi finché non sono più vecchie.
  Il team con `drive.manage` le vede nel «Cestino dei clienti» e le
  ripristina: il file torna nella sua cartella se viva, altrimenti nella
  radice del cliente; un nome occupato diventa «(2)»; il contenuto si
  riestrae (`content_status = 'pending'`, la lapide l'aveva tolto). Una
  cartella ripristinata torna vuota (i suoi elementi si ripristinano uno per
  uno).
- Il team con `drive.manage` può spostare ed eliminare gli elementi del
  cliente dal Drive interno (design §2); senza `drive.manage` no, anche se
  ha `drive.upload`.
- Il testo estratto, il riassunto e i passaggi non escono mai dalle rotte del
  portale (gli schemi del portale non hanno quei campi).

## Review Focus

1. Un id di file o cartella di UN ALTRO cliente dello stesso progetto, su
   ogni rotta del portale (contenuto, download, anteprima, rinomina, sposta,
   cancella, destinazione di upload o di spostamento): 404, nulla cambia.
   Test in Task 3.
2. Spostare un elemento del cliente fuori dal suo albero (`parentId` della
   radice del Drive, null, o una cartella del team fuori): 404. Test in
   Task 3.
3. Il cliente prova a rinominare o cancellare un file del TEAM dentro la sua
   cartella: 403 `forbidden` (lo vede, quindi non è 404) e `permissions`
   tutte false su quella riga. Test in Task 3.
4. Un file cancellato dal cliente e ripristinato dopo che la pulizia oraria
   è passata: l'oggetto c'è ancora (entro 30 giorni) e il download funziona.
   Test in Task 2.
5. L'accesso revocato mentre un caricamento è in corso: la richiesta
   successiva è 401; il file già entrato resta del cliente. Test in Task 3.

---

### Task 1: Contratto

**Chi:** S. **Aspetta:** fetta 4 in `main`. **Sblocca:** R (Task 5, 6).

**Files:** Modify `packages/shared/src/schemas/portal.ts`, `packages/shared/src/schemas/portal.test.ts`, `packages/shared/src/schemas/drive.ts`, `packages/shared/src/schemas/drive-folders.ts`, `packages/api-client/src/portal.ts`, `packages/api-client/src/portal.test.ts`, `packages/api-client/src/endpoints/drive.ts`, `packages/api-client/src/endpoints/drive.test.ts`.

**Interfaces — Produces:**
- `portalAuthorSchema` = `{ kind: "team", name: string } | { kind: "client", email: string }`.
- `portalItemPermissionsSchema` = `{ rename, move, delete }`.
- `portalFolderSchema` = `{ id, name, parentId: uuid|null, author, createdAt, permissions }`; `portalFileSchema` = `{ id, name, mime, type, sizeBytes, addedAt, author, permissions }`.
- `portalContentsSchema` = `{ folder: { id, name, isRoot: boolean }, path: { id, name }[], folders: portalFolderSchema[], files: portalFileSchema[] }`; `portalFolderTreeSchema` = `{ items: { id, name, parentId }[] }`.
- Corpi: `portalCreateFolderBodySchema` = `{ parentId, name }`; `portalUpdateFolderBodySchema` = `{ name?, parentId? }`; `portalUpdateFileBodySchema` = `{ name?, folderId? }`; `portalUploadResultSchema` = `{ file: portalFileSchema, keptBoth }`.
- Lato interno, additivi: `driveFileRowSchema.addedByClient` e `driveFolderSchema.createdByClient` = `{ clientId, clientName, email } | null` `.default(null)`; `driveClientTrashSchema` = `{ items: { kind: "file"|"folder", file: driveFileRowSchema|null, folder: driveFolderSchema|null, deletedAt, deletedByEmail, clientName }[] }` (esattamente uno fra `file` e `folder`).
- `createPortalClient` guadagna `contents(folderId?)`, `tree()`, `createFolder(body)`, `updateFolder(id, body)`, `deleteFolder(id)`, `upload(file: Blob, filename, { folderId, onProgress?, signal? })` (XHR per l'avanzamento), `updateFile(id, body)`, `deleteFile(id)`, `downloadPath(id)`, `previewPath(id)`.
- `createDriveEndpoints` guadagna `clientTrash(projectId)`, `restoreFile(id)`, `restoreFolder(id)`.

- [ ] **Step 1: test:** un `portalFileSchema` NON ha `contentText`, `summary`, `code` (test che le chiavi siano esattamente quelle elencate); una riga del Drive senza `addedByClient` si legge con null; i metodi nuovi chiamano le rotte del Task 3 e 4.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/schemas/portal.test.ts` → FAIL.
- [ ] **Step 3:** implementa. **Step 4:** build di shared; i test sopra, `src/schemas/drive-folders.test.ts`, `src/schemas/load-isolated.test.ts`; nell'api-client `src/portal.test.ts src/endpoints/drive.test.ts src/reader.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto della cartella del cliente`.

### Task 2: Migrazione 0261, autore cliente, cestino dei clienti

**Chi:** S. **Aspetta:** Task 1.

**Files:**
- Create: `packages/db/drizzle/0261_drive_portal_authors.sql`, `packages/db/src/migration-0261.test.ts`, `apps/server/src/routes/drive-client-trash.test.ts`
- Modify: `packages/db/src/schema.ts`, `packages/db/drizzle/meta/_journal.json`, `apps/server/src/drive/service.ts` (`DriveAuthor`, `insertDriveFile`, `toRow` con `addedByClient`, `purgeDeletedDriveObjects`, `deleteDriveFile` del team che cancella un file del cliente), `apps/server/src/drive/folders.ts` (`createdByClient`, permessi interni sugli elementi del cliente: solo `drive.manage`), `apps/server/src/routes/drive-folders.ts` (rotte del cestino)

**Interfaces — Produces:**
- Colonne su `drive_files` e `drive_folders`: `portal_client_id` → project_clients set null, `portal_email`, `deleted_by_portal_client_id` → project_clients set null, `deleted_by_portal_email`. CHECK `…_author_chk`: `NOT (added_by IS NOT NULL AND portal_client_id IS NOT NULL)` (per le cartelle `created_by`); CHECK `…_portal_email_chk`: `portal_client_id IS NULL OR portal_email IS NOT NULL`. Indice `(project_id, deleted_at) where deleted_by_portal_client_id is not null`.
- `type DriveAuthor = { kind: "user"; viewer: Viewer } | { kind: "portal"; clientId: string; email: string }`; `uploadDriveFile(db, storage, author: DriveAuthor, projectId, file, { folderId })` (i chiamanti di oggi passano `{ kind: "user", viewer }`).
- `CLIENT_TRASH_RETENTION_DAYS = 30` (in `service.ts`).
- Rotte interne (`{ kind: "user" }`, controllo `drive.manage` nel servizio, nota «Contenuto non fidato…»): `GET /api/projects/:projectId/drive/client-trash` → `drive.clientTrash`; `POST /api/drive/files/:id/restore` → `drive.restoreFile`; `POST /api/drive/folders/:id/restore` → `drive.restoreFolder`.

- [ ] **Step 1: test** `migration-0261.test.ts`: utente e cliente insieme → CHECK; eliminare l'utente autore lascia la riga (autore null); cliente senza email → CHECK. `drive-client-trash.test.ts`: un file con lapide del cliente da 29 giorni NON viene purgato da `purgeDeletedDriveObjects` (storage finto: nessun `deleteObject` per quella chiave), uno da 31 sì; ripristino: la riga torna viva, nome «(2)» se occupato, `content_status = 'pending'`, nella radice del cliente se la cartella è con lapide; un Developer → 403; un file cancellato dal TEAM non compare nel cestino dei clienti; il Project Lead sposta un file del cliente, il Developer no (403).
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/drive-client-trash.test.ts` → FAIL.
- [ ] **Step 3:** implementa.
- [ ] **Step 4:** stesso comando, `pnpm --filter @stubwise/db exec vitest run src/migration-0261.test.ts`, e `src/routes/drive.test.ts src/routes/drive-folders.test.ts src/mcp-parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): autore cliente e cestino dei clienti nel Drive`.

### Task 3: Le rotte della cartella nel portale

**Chi:** S. **Aspetta:** Task 2.

**Files:** Create `apps/server/src/portal/folder.ts`, `apps/server/src/routes/portal-folder.ts`, `apps/server/src/routes/portal-folder.test.ts`; Modify `apps/server/src/app.ts` (prefisso `/portal-api`), `apps/server/src/auth/route-access.test.ts` (elenco chiuso delle rotte `portal`), `apps/server/src/mcp-parity.test.ts` (`MULTIPART_ROUTES`: la rotta di upload del portale è contata, ed è esentata dal `tool` curato perché esclusa dall'MCP).

**Interfaces — Produces:** in `portal/folder.ts`: `assertInClientTree(tx, portal, id, kind: "file"|"folder"): Promise<Row>` (404 fuori), `portalContents(db, portal, folderId?)`, `portalTree(db, portal)`, `portalCreateFolder`, `portalUpdateFolder`, `portalDeleteFolder`, `portalUpload`, `portalUpdateFile`, `portalDeleteFile`, `portalOpen(db, storage, portal, id, via, host)`; `portalPermissions(portal, row)` = tutte vere solo se `row.portal_client_id === portal.clientId` e non è la radice.

Rotte (`access: { kind: "portal", session: "required" }`; con `clientId` null → 409 `client_choice_required`):

| Rotta | Note |
|---|---|
| `GET /portal-api/folders/contents?folderId=` | senza `folderId` = radice del cliente |
| `GET /portal-api/folders` | albero per il selettore |
| `POST /portal-api/folders` | `parentId` nel suo albero |
| `PATCH /portal-api/folders/:id` | solo cartelle del cliente |
| `DELETE /portal-api/folders/:id` | solo vuote e del cliente |
| `POST /portal-api/files?folderId=` | multipart, un file, 100 MB, `rateLimit` 30/min per `sessionId` |
| `PATCH /portal-api/files/:id` | nome e/o cartella |
| `DELETE /portal-api/files/:id` | lapide col cliente |
| `GET /portal-api/files/:id/download` | 302 a URL firmato `attachment` |
| `GET /portal-api/files/:id/preview` | inline solo da origine diversa da `https://<host>` |

- [ ] **Step 1: test** in `portal-folder.test.ts` (due clienti, Acme e Borsa, nello stesso progetto; storage finto): i cinque casi del Review Focus; «il contenuto mostra il file del team con l'autore `{ kind: "team", name: "Giulia" }` e mai un'email del team» (cerca `@` nel JSON tranne le email del cliente); «carica in una sottocartella: autore cliente, `permissions` vere, il file compare nel Drive interno con `addedByClient`»; «un cliente di Acme rinomina un file caricato da un'altra persona di Acme»; «la radice ha `permissions` false»; «anteprima di un PDF con lo storage su un'altra origine → inline; sulla stessa origine del portale → attachment»; «un file `hidden` o Google non compare»; «nessuna risposta contiene `contentText`/`summary`».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/portal-folder.test.ts` → FAIL.
- [ ] **Step 3:** implementa riusando il servizio del Drive con `DriveAuthor` `portal` e lo stesso lock del progetto.
- [ ] **Step 4:** `src/routes/portal-folder.test.ts src/routes/portal-auth.test.ts src/auth/route-access.test.ts src/mcp-parity.test.ts src/routes/drive.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(server): la cartella del cliente nel portale`.

### Task 4: Drive interno — autore cliente e cestino (renderer)

**Chi:** R. **Aspetta:** Task 1.

**Files:**
- Modify: `apps/desktop/src/renderer/data/model.ts` (`DriveFile.addedByClient`, `DriveFolder.createdByClient`, `DriveClientTrashItem`), `data/drive/reads.ts` (`listClientTrash`), `data/drive/writes.ts` (`restoreDriveFile`, `restoreDriveFolder`; `drivePermissions` per i file del cliente: `delete` solo con `drive.manage`), `data/drive/folders.ts` (idem per le cartelle), `data/seed/drive/aud.ts` (due file e una cartella caricati da «Acme Srl», uno nel cestino), `data/store.ts`, `data/backend/real/drive.ts` (`addedByClient ?? null`), `data/queries.ts` (`useClientTrash`, `useRestoreDriveFile`, `useRestoreDriveFolder`), `pages/drive/DriveRow.tsx` e `DriveFolderRow.tsx` (autore «Acme · mario@acme.example»), `pages/drive/DriveDetail.tsx`, locali `drive.clientTrash.*`
- Create: `pages/drive/ClientTrash.tsx` (pannello aperto da `?dir=<radice del cliente>&trash=1`, solo con `drive.manage`), `pages/drive/ClientTrash.test.tsx`, `data/drive/clientTrash.test.ts`
- Test: `src/renderer/data/backend/real/drive.test.ts`, `src/renderer/data/seed.test.ts`

- [ ] **Step 1: test:** `clientTrash.test.ts` — un Developer non vede il cestino (`forbidden` nel finto: la riga è visibile, il cestino no), un Project Lead ripristina con «(2)»; `ClientTrash.test.tsx` — l'elenco mostra chi ha cancellato e quando, «Ripristina» toglie la riga; il vero legge una riga senza `addedByClient` come null (fixture SENZA il campo).
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/drive/clientTrash.test.ts` → FAIL.
- [ ] **Step 3:** implementa. **Step 4:** i test sopra più `src/renderer/pages/drive/DriveFolders.test.tsx`, `src/renderer/data/drive/drive.test.ts`, `src/renderer/data/architecture.test.ts`, `src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): file dei clienti e cestino nel Drive`.

### Task 5: La cartella nel portale (UI)

**Chi:** R. **Aspetta:** Task 1.

**Files:**
- Create: `apps/desktop/src/renderer/portalPage/FolderPage.tsx` (sostituisce `HomePage.tsx`; route `#/f/<id>` e `#/home` = radice), `portalPage/Breadcrumbs.tsx`, `portalPage/ItemRow.tsx`, `portalPage/UploadArea.tsx` (bottone e trascinamento, al più 3 caricamenti insieme, avanzamento, annullamento), `portalPage/ItemDialogs.tsx` (nuova cartella, rinomina, sposta con l'albero di `tree()`, conferma di cancellazione), `portalPage/FolderPage.test.tsx`, `portalPage/UploadArea.test.tsx`
- Modify: `portalPage/App.tsx`, `portalPage/architecture.test.ts` (nuovi file nell'elenco), locali `portal.folder.*`, `apps/desktop/.impeccable/shape/portal.md`

**Comportamento:** elenco cartelle poi file, con nome, dimensione, data e autore («Giulia» per il team, l'email per il cliente); clic su un file = scarica; «Anteprima» per i tipi che il server segnala; le azioni Rinomina/Sposta/Elimina SOLO dove `permissions` lo dice; file oltre 100 MB rifiutato prima dell'invio con un messaggio; un 401 riporta all'accesso; un 409 `client_choice_required` porta a `#/choose`.

- [ ] **Step 1: test:** `FolderPage.test.tsx` — «un file del team non ha azioni», «un file del cliente ha Rinomina/Sposta/Elimina», «entrare in una sottocartella aggiorna le briciole», «401 → `#/`»; `UploadArea.test.tsx` — «un file da 101 MB non parte», «un caricamento riuscito ricarica l'elenco», «annulla interrompe la richiesta».
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/portalPage/FolderPage.test.tsx` → FAIL.
- [ ] **Step 3:** implementa. **Step 4:** i due file, `src/renderer/portalPage/architecture.test.ts`, `src/renderer/i18n/parity.test.ts`, e `pnpm --filter @stubwise/desktop check:portal` → PASS.
- [ ] **Step 5: commit** `feat(portal): la cartella del cliente`.

### Task 6: Invarianti, rimandi e deploy-log

**Chi:** S. **Aspetta:** Task 3, 4, 5.

**Files:** Modify `docs/invariants/portal.md` (sezione «La cartella del cliente»: i Vincoli di questa fetta), `docs/invariants/drive.md` (l'autore cliente, la ritenzione di 30 giorni come eccezione alla pulizia, il ripristino), `docs/plans/integrazione-registro-rimandi.md` (rimandati: aperture del cliente non contate; ripristino ricorsivo di una cartella; branding; quote per cliente — già non obiettivo), `docs/operations/deploy-log.md`, `CLAUDE.md` (indice).

- [ ] **Step 1:** voce **«La cartella del cliente» (fetta 5)**: migrazione 0261. Nessuna env. **Ordine**: backup; `server`; `caddy`. Il worker non cambia (l'estrazione legge i file del cliente come gli altri). **Controllo**: entrare in un portale con un'email di prova, caricare un file, vederlo nel Drive interno con l'autore cliente; cancellarlo e ripristinarlo dal cestino. **Rollback**: `caddy` e `server` insieme. Il server di prima mostra i file del cliente senza autore e li tratta come senza proprietario (solo `drive.manage` li elimina); le lapidi dei clienti perdono i 30 giorni: la pulizia oraria del server di prima toglie i loro oggetti alla prima passata, e quei file non si ripristinano più. Se il cestino dei clienti contiene qualcosa da salvare, si ripristina PRIMA della discesa (`select count(*) from drive_files where deleted_by_portal_client_id is not null and not storage_purged;`).
- [ ] **Step 2: commit** `docs: cartella del cliente (invarianti, rimandi, deploy-log)`.

## Test della fetta

- `pnpm --filter @stubwise/shared exec vitest run src/schemas/portal.test.ts src/schemas/drive-folders.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/portal.test.ts src/endpoints/drive.test.ts src/reader.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0261.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/portal-folder.test.ts src/routes/drive-client-trash.test.ts src/routes/portal-auth.test.ts src/routes/drive.test.ts src/routes/drive-folders.test.ts src/auth/route-access.test.ts src/mcp-parity.test.ts`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/drive/clientTrash.test.ts src/renderer/pages/drive/ClientTrash.test.tsx src/renderer/data/backend/real/drive.test.ts src/renderer/pages/drive/DriveFolders.test.tsx src/renderer/portalPage/FolderPage.test.tsx src/renderer/portalPage/UploadArea.test.tsx src/renderer/portalPage/architecture.test.ts src/renderer/data/seed.test.ts src/renderer/i18n/parity.test.ts`
- `pnpm --filter @stubwise/desktop check:portal`
- `pnpm lint`
