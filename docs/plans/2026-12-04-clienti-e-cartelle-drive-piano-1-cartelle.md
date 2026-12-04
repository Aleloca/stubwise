# Fetta 1 — Le cartelle nel Drive interno: piano

> **Per chi esegue:** SOTTO-SKILL OBBLIGATORIA: superpowers:subagent-driven-development
> (consigliata) o superpowers:executing-plans. Caselle `- [ ]`.

**Obiettivo:** il Drive di progetto diventa navigabile per cartelle e
sottocartelle; si caricano file nella cartella corrente e si spostano fra
cartelle.

**Architettura:** tabella `drive_folders` con lapide; `drive_files.folder_id`
nullable (null = radice, nessun backfill); il nome dei file diventa unico per
cartella. Rotte `{ kind: "user" }` con le regole nel servizio, come il Drive
di oggi. I riferimenti Google restano fuori dall'albero, in un nodo speciale
alla radice.

**Spec:** `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md` §1
(`drive_folders`, `drive_files.folder_id`), §2. Indice e vincoli globali:
`docs/plans/2026-12-04-clienti-e-cartelle-drive-piano.md`.

## Vincoli di questa fetta

- Le cartelle native NON si chiamano `folder` nel codice nuovo: `folder`,
  `FolderLink`, `folderLinkId` sono già le cartelle **Google**. Si usa
  `driveFolder` (server, shared, renderer) e il parametro d'URL `dir`.
- Permessi (design §2, scelta approvata): creare una cartella, caricarci e
  spostarci un file vogliono `drive.upload`; rinominare, spostare o
  eliminare una cartella vuole `drive.upload` se è PROPRIA e il suo albero
  non contiene elementi altrui, altrimenti `drive.manage`. Spostare un file:
  il proprio con `drive.upload`, quello altrui con `drive.manage`.
- Eliminare una cartella non vuota (una sottocartella o un file vivi): 409
  `folder_not_empty`. Niente eliminazioni ricorsive.
- Nome di cartella: 1–255 caratteri dopo `displayFileName`
  (`storage/filenames.ts`), unico fra le sorelle vive senza maiuscole: 409
  `name_taken` (niente «(2)» per le cartelle: le crea una persona che sceglie
  il nome).
- Nome di file: unico fra i file caricati VIVI della stessa cartella (prima:
  del progetto; decisione del maintainer del 4 dic 2026). Il doppione resta
  «Nome (2).ext» con `keptBoth`.
- Ogni scrittura di cartelle e ogni spostamento prende lo STESSO advisory
  lock del progetto dei caricamenti (`stubwise-drive:<projectId>`).

## Review Focus

1. Due spostamenti concorrenti A→dentro B e B→dentro A: con il lock del
   progetto il secondo vede il primo e risponde 400 `invalid_move`, mai un
   ciclo. Test in Task 3.
2. Un id di cartella di UN ALTRO progetto passato come `parentId`,
   `folderId` di upload o destinazione di spostamento: 404 `not_found`, e
   niente scritto. Test in Task 3.
3. Una cartella eliminata (lapide) usata come destinazione: 404. Test in
   Task 3.
4. Un file con lo stesso nome in due cartelle diverse: entrambi tengono il
   nome; spostare l'uno nella cartella dell'altro diventa «(2)» e la
   risposta lo dice. Test in Task 3.
5. Un client vecchio (app desktop non aggiornata) che legge l'elenco senza
   `driveFolderId`: il parse passa (default null). Test in Task 1.

---

### Task 1: Contratto (schemi e client)

**Chi:** S. **Aspetta:** niente. **Sblocca:** R (Task 4–5).

**Files:**
- Create: `packages/shared/src/schemas/drive-folders.ts`
- Modify: `packages/shared/src/schemas/drive.ts` (`driveFileRowSchema`, `driveListQuerySchema`), `packages/shared/src/index.ts`
- Modify: `packages/api-client/src/endpoints/drive.ts`
- Test: `packages/shared/src/schemas/drive-folders.test.ts`, `packages/api-client/src/endpoints/drive.test.ts`

**Interfaces — Produces:**
- `driveFolderPermissionsSchema` = `{ rename, move, delete }`, booleani `.default(false)`.
- `driveFolderSchema` = `{ id, projectId, parentId: uuid|null, name, clientId: uuid|null .default(null), createdById: uuid|null, createdAt, permissions }`.
- `driveFolderPathSchema` = `z.array({ id, name })` dalla radice alla cartella (esclusa la radice del Drive).
- `driveFolderContentsSchema` = `{ folder: driveFolderSchema|null, path, folders: driveFolderSchema[], files: driveFileRowSchema[] }` (null = radice).
- `driveFolderListSchema` = `{ items: driveFolderSchema[] }` (tutto l'albero vivo, per il selettore dello spostamento).
- `createDriveFolderBodySchema` = `{ parentId: uuid|null, name }`; `updateDriveFolderBodySchema` = `{ name?, parentId?: uuid|null }` (almeno uno); `moveDriveFileBodySchema` = `{ folderId: uuid|null }`.
- In `driveFileRowSchema`: `driveFolderId: uuid|null .default(null)`, `driveFolderPath: string|null .default(null)` (es. `"Clienti/Acme"`, null alla radice).
- `createDriveEndpoints` guadagna: `folderContents(projectId, folderId|null)`, `folders(projectId)`, `createFolder(projectId, body)`, `updateFolder(id, body)`, `deleteFolder(id)`, `moveFile(id, folderId|null)`; `upload(projectId, file, filename, opts?: { folderId?: string })` aggiunge `?folderId=` alla query.

- [ ] **Step 1: test che falliscono.** In `drive-folders.test.ts`: «una riga del Drive senza `driveFolderId` né `driveFolderPath` si legge con null» (`driveFileRowSchema.parse` di una fixture di oggi); «`updateDriveFolderBodySchema` rifiuta un corpo vuoto»; «il nome di una cartella vuoto dopo il trim è rifiutato». In `drive.test.ts` dell'api-client: `upload(…, { folderId })` chiama `POST /api/projects/<p>/drive/files?folderId=<f>` con il SOLO campo `file`; `folderContents(p, null)` chiama `GET /api/projects/<p>/drive/folders/contents` senza query.
- [ ] **Step 2:** `pnpm --filter @stubwise/shared exec vitest run src/schemas/drive-folders.test.ts` → FAIL (modulo assente).
- [ ] **Step 3:** schemi e metodi come sopra; lo schema nuovo importa da `drive.ts`, mai il contrario (`load-isolated.test.ts`).
- [ ] **Step 4:** `pnpm --filter "@stubwise/shared..." build`, poi i due file di test e `packages/shared/src/schemas/load-isolated.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(shared): contratto delle cartelle del Drive`.

### Task 2: Migrazione 0257

**Chi:** S. **Aspetta:** niente.

**Files:**
- Create: `packages/db/drizzle/0257_drive_folders.sql`, `packages/db/src/migration-0257.test.ts`
- Modify: `packages/db/src/schema.ts` (`driveFolders`, `driveFiles.folderId`), `packages/db/drizzle/meta/_journal.json`

**Interfaces — Produces:** tabella `drive_folders` (`id`, `project_id` → projects cascade, `parent_id` → drive_folders, `name`, `client_id` uuid NULL **senza FK** (la FK la aggiunge la fetta 2), `created_by` → users set null, `created_at`, `updated_at`, `deleted_at`, `deleted_by` → users set null); `drive_files.folder_id` → drive_folders (nessun `ON DELETE`: le cartelle non si cancellano, hanno la lapide).

- [ ] **Step 1: test.** `migration-0257.test.ts`: due cartelle sorelle vive con nomi «Contratti»/«contratti» → violazione d'unicità; dopo la lapide della prima, la seconda entra; due file caricati `a.pdf` in due cartelle diverse dello stesso progetto entrano; due `a.pdf` nella stessa cartella no; due `a.pdf` alla radice no (l'indice tratta null come una cartella sola); un riferimento Google con `folder_id` non nullo è rifiutato dal CHECK.
- [ ] **Step 2:** `pnpm --filter @stubwise/db exec vitest run src/migration-0257.test.ts` → FAIL.
- [ ] **Step 3:** la migrazione: tabella, indice unico `drive_folders_live_name_idx` su `(project_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'), lower(name)) where deleted_at is null`; indice `(project_id, parent_id) where deleted_at is null`; colonna `drive_files.folder_id` + indice; DROP di `drive_files_live_name_idx` e ricreazione su `(project_id, coalesce(folder_id, '0000…'), lower(name)) where deleted_at is null and source = 'upload'`; CHECK `drive_files_folder_upload_chk`: `folder_id is null or source = 'upload'`. Ogni statement a sé.
- [ ] **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(db): cartelle del Drive (0257)`.

### Task 3: Servizio e rotte delle cartelle

**Chi:** S. **Aspetta:** Task 1, 2.

**Files:**
- Create: `apps/server/src/drive/folders.ts`, `apps/server/src/routes/drive-folders.ts`, `apps/server/src/routes/drive-folders.test.ts`
- Modify: `apps/server/src/drive/service.ts` (`insertDriveFile`, `uploadDriveFile`, `toRow`, `listDriveFiles`), `apps/server/src/routes/drive.ts` (query `folderId` dell'upload), `apps/server/src/app.ts` (registrazione con prefisso `/api`), `apps/server/src/mcp/find-actions-probes.test.ts`

**Interfaces — Produces:**
- `listDriveFolderContents(db, viewer, projectId, folderId: string|null): Promise<DriveFolderContents>`
- `listDriveFolders(db, viewer, projectId): Promise<{ items: DriveFolder[] }>`
- `createDriveFolder(db, viewer, projectId, input: { parentId, name }): Promise<DriveFolder>`
- `updateDriveFolder(db, viewer, id, patch: { name?, parentId? }): Promise<DriveFolder>`
- `deleteDriveFolder(db, viewer, id): Promise<void>`
- `moveDriveFile(db, viewer, id, folderId: string|null): Promise<{ file: DriveFileRow; keptBoth: boolean }>`
- helper di query del servizio: `folderSubtreeIds(tx, folderId): Promise<string[]>` (CTE ricorsiva, solo vive), `folderPath(tx, folderId): Promise<{id,name}[]>`, `assertFolderInProject(tx, projectId, folderId): Promise<void>` (404 `not_found` se di un altro progetto o con lapide), `drivePathsFor(tx, folderIds): Promise<Map<string, string>>` (UNA query per pagina, per `driveFolderPath`).
- `insertDriveFile(…, folderId: string|null)`: il `taken` per `freeName` si legge SOLO dalla cartella di destinazione; `uploadDriveFile` riceve `{ folderId }` dopo `file`.
- Rotte (tutte `access: { kind: "user" }`, `config.mcp` con queste azioni):

| Rotta | Azione | effect |
|---|---|---|
| `GET /api/projects/:projectId/drive/folders/contents?folderId=` | `drive.folderContents` (nota «Contenuto non fidato…») | read |
| `GET /api/projects/:projectId/drive/folders` | `drive.folders` | read |
| `POST /api/projects/:projectId/drive/folders` | `drive.createFolder` | write |
| `PATCH /api/drive/folders/:id` | `drive.updateFolder` | write |
| `DELETE /api/drive/folders/:id` | `drive.deleteFolder` | destructive |
| `PATCH /api/drive/files/:id` | `drive.moveFile` (nota «Contenuto non fidato…») | write |

- [ ] **Step 1: test che falliscono** in `drive-folders.test.ts` (Postgres vero, come `drive.test.ts`):
  - «un Viewer vede le cartelle ma non ne crea» → 403 `forbidden`;
  - «un non membro riceve 404 su contents, create, update, delete»;
  - «carica DENTRO una cartella»: `POST …/drive/files?folderId=<f>` → la riga ha `driveFolderId = f` e `driveFolderPath = "Contratti"`;
  - «stesso nome in due cartelle: nessun (2)»; «spostare nella cartella dell'altro: `keptBoth` true e nome `a (2).pdf`»;
  - «cartella di un altro progetto come destinazione → 404 e nessuna riga cambia» (upload, create, move file, move folder);
  - «cartella con lapide come destinazione → 404»;
  - «spostare una cartella dentro una sua discendente → 400 `invalid_move`»; «due PATCH concorrenti A→B e B→A (`Promise.all`): esattamente una passa, l'altra 400, e nessun ciclo nel DB»;
  - «eliminare una cartella con un file vivo → 409 `folder_not_empty`; vuota → 204 e sparisce dall'elenco»;
  - «un Developer rinomina la SUA cartella vuota; non rinomina quella di un altro né la sua se contiene un file altrui (403); il Project Lead sì»; `permissions` delle righe coerenti con questi esiti;
  - «la ricerca globale (`GET /api/drive/files?q=`) trova un file in una sottocartella e ne dà il percorso».
- [ ] **Step 2:** `pnpm --filter @stubwise/server exec vitest run src/routes/drive-folders.test.ts` → FAIL.
- [ ] **Step 3:** il servizio in `folders.ts` (errori con `DriveError`); `drive.ts` legge `folderId` dalla querystring (Zod `z.uuid().optional()`) e lo passa all'upload DOPO `assertCanUploadDrive` e PRIMA di leggere il file (un 404 non costa la lettura). Il controllo dei cicli: sotto il lock, la destinazione non deve stare in `folderSubtreeIds(id)`.
- [ ] **Step 4:** stesso comando, più `src/routes/drive.test.ts`, `src/mcp-parity.test.ts`, `src/auth/route-access.test.ts` → PASS. Aggiungi a `find-actions-probes.test.ts` la frase «crea una cartella nel drive» → `drive.createFolder` e lancia quel file.
- [ ] **Step 5: commit** `feat(server): cartelle del Drive`.

### Task 4: Livello finto e seme (renderer)

**Chi:** R. **Aspetta:** Task 1 (solo i tipi).

**Files:**
- Modify: `apps/desktop/src/renderer/data/model.ts` (`DriveFolder`, `DriveFolderContents`; `DriveFile.driveFolderId`; `DriveFileRow.driveFolderPath`; `DriveUploadOptions.driveFolderId?`), `data/store.ts` (`state.driveFolders`, nomi in `ApiFnName`), `data/drive/reads.ts`, `data/drive/writes.ts`, `data/drive/content.ts` (`uniqueName` per cartella), `data/drive/index.ts`, `data/seed/drive/aud.ts` e `data/seed/drive/index.ts` (`DRIVE_FOLDERS`)
- Create: `apps/desktop/src/renderer/data/drive/folders.ts`, `apps/desktop/src/renderer/data/drive/folders.test.ts`
- Test: `apps/desktop/src/renderer/data/seed.test.ts` (nel `describe("seed: Drive (area 5)")`)

**Interfaces — Produces:** `api.drive.listDriveFolderContents(projectId, folderId|null)`, `api.drive.listDriveFolders(projectId)`, `api.drive.createDriveFolder(projectId, { parentId, name })`, `api.drive.updateDriveFolder(id, patch)`, `api.drive.deleteDriveFolder(id)`, `api.drive.moveDriveFile(id, folderId|null)`, con gli stessi rifiuti del server (`not_found`, `forbidden`, `invalid: name_taken|folder_not_empty|invalid_move`) e `permissions` calcolati con la regola dei Vincoli; `driveFolderPermissions(me, folder)` esportata per i test.

- [ ] **Step 1: test** in `folders.test.ts`, gli stessi casi del Task 3 sul finto (Viewer, non membro, stesso nome in due cartelle, ciclo, non vuota, permessi di Developer e Project Lead); nel seme: «ogni cartella ha un progetto esistente e un padre dello stesso progetto», «nessun ciclo», «un file con `driveFolderId` è caricato (non Google)».
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/drive/folders.test.ts` → FAIL.
- [ ] **Step 3:** il seme di AUD: «Contratti», «Contratti/2026», «Clienti» con tre file spostati dentro. Le funzioni nuove in `folders.ts`, ri-esportate da `drive/index.ts`.
- [ ] **Step 4:** stesso comando, più `src/renderer/data/drive/drive.test.ts`, `src/renderer/data/seed.test.ts`, `src/renderer/data/architecture.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): cartelle del Drive nel finto`.

### Task 5: Livello vero (renderer)

**Chi:** R. **Aspetta:** Task 1 su branch (non le rotte).

**Files:**
- Modify: `apps/desktop/src/renderer/data/backend/real/drive.ts` (`rowOf` legge `driveFolderId ?? null` e `driveFolderPath ?? null`; funzioni nuove in `driveFunctions`; `uploadFiles` passa `folderId` nella query sia in `sendFromMain` sia in `sendFromBrowser`)
- Test: `apps/desktop/src/renderer/data/backend/real/drive.test.ts`

- [ ] **Step 1: test** con `installFakeServer`: le sei funzioni chiamano le rotte del Task 3; 404 → `not_found`, 409 `folder_not_empty` → `invalid: folder_not_empty`; «una riga del server senza `driveFolderPath` dà null» (fixture SENZA il campo, apposta); l'upload con `driveFolderId` mette `?folderId=` nell'URL.
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/backend/real/drive.test.ts` → FAIL.
- [ ] **Step 3:** implementa con `write()` e `orNone()` come le funzioni vicine.
- [ ] **Step 4:** stesso comando → PASS.
- [ ] **Step 5: commit** `feat(desktop): cartelle del Drive contro il server`.

### Task 6: La pagina Drive a cartelle

**Chi:** R. **Aspetta:** Task 4.

**Files:**
- Create: `apps/desktop/src/renderer/pages/drive/DriveBreadcrumbs.tsx`, `pages/drive/DriveFolderRow.tsx`, `pages/drive/DriveFolderDialog.tsx` (crea e rinomina), `pages/drive/MoveToFolderDialog.tsx`, `pages/drive/DriveFolders.test.tsx`
- Modify: `pages/drive/DrivePage.tsx`, `pages/drive/DriveList.tsx`, `pages/drive/DriveRow.tsx` (azione «Sposta»), `pages/drive/DriveSearch.tsx` (percorso sul risultato), `pages/drive/UploadZone.tsx` (cartella corrente), `pages/drive/driveFilters.ts` (`dir` in `DRIVE_SEARCH_KEYS`), `data/routes.ts` (`isValidSearchParam`), `router.tsx` (tipo della ricerca), `data/queries.ts` (`useDriveFolderContents`, `useDriveFolders`, `useCreateDriveFolder`, `useUpdateDriveFolder`, `useDeleteDriveFolder`, `useMoveDriveFile`, aree `DRIVE_FILE_AREAS`), `i18n/locales/en.json` e `it.json` (ramo `drive.folders`), `apps/desktop/.impeccable/shape/drive.md`

**Comportamento:** `#/p/:code/drive?dir=<id>`. **Decisione del maintainer del 4 dic 2026 (scelta B):** senza `dir` la radice mostra, in quest'ordine, le cartelle native in testa, i gruppi delle cartelle Google di oggi (chiudibili, coi primi 5 e «Show N more») e i caricati sciolti della radice; niente nodo «Google Drive» né `?dir=google`. Dentro una cartella nativa: solo le sue sottocartelle e i suoi caricati. Con filtri o ricerca attivi la vista resta globale sul progetto, e ogni riga mostra `driveFolderPath`. «Nuova cartella», «Rinomina», «Sposta», «Elimina» compaiono solo se la riga lo permette (`permissions`). Caricare (bottone o trascinamento) va nella cartella aperta.

- [ ] **Step 1: test** in `DriveFolders.test.tsx`: «entrare in una cartella aggiorna le briciole e l'URL (`dir`)»; «caricare dentro “Contratti” mette lì il file»; «un Viewer non vede “Nuova cartella”»; «eliminare una cartella non vuota mostra il messaggio di `folder_not_empty`»; «un risultato di ricerca in sottocartella mostra “Contratti/2026”»; «alla radice le cartelle native in testa, poi i gruppi Google, poi i caricati sciolti» (al posto di `?dir=google`, decisione del 4 dic 2026).
- [ ] **Step 2:** `pnpm --filter @stubwise/desktop exec vitest run src/renderer/pages/drive/DriveFolders.test.tsx` → FAIL.
- [ ] **Step 3:** implementa; testi in `drive.folders.*` (en, it).
- [ ] **Step 4:** stesso comando, più `src/renderer/pages/drive/Drive.test.tsx`, `src/renderer/pages/drive/DriveSearch.test.tsx`, `src/renderer/pages/drive/DriveGoogle.test.tsx`, `src/renderer/pages/drive/driveFilters.test.ts`, `src/renderer/i18n/parity.test.ts` → PASS.
- [ ] **Step 5: commit** `feat(desktop): la pagina Drive a cartelle`.

### Task 7: Invariante, rimandi, deploy-log

**Chi:** S. **Aspetta:** Task 3 e 6.

**Files:** Modify `docs/invariants/drive.md` (sezione «Le cartelle (4 dic 2026)»: le regole dei Vincoli di questa fetta, il nome unico PER CARTELLA, il lock), `docs/plans/integrazione-registro-rimandi.md` (area 5: «cartelle in Stubwise» non è più fuori; nuovo limite accettato: citazione «#» per nome ambigua fra cartelle, vale il codice), `docs/operations/deploy-log.md`.

- [ ] **Step 1:** scrivi la voce di deploy-log:

  **«Cartelle nel Drive» (fetta 1 di clienti e cartelle del Drive)**: migrazione 0257
  (`drive_folders`, `drive_files.folder_id`, indice del nome dei file
  ricreato per cartella). Nessuna env. **Ordine**: backup; `server`
  (healthy, migrazione applicata); `caddy`. Il worker non cambia.
  **Rollback**: `caddy` e `server` scendono INSIEME. Il server di prima non
  conosce `folder_id`: i file restano dov'erano nel DB ma il vecchio li vede
  tutti alla radice. ⚠️ Prima della discesa, se due file caricati vivi dello
  stesso progetto hanno lo stesso nome in cartelle diverse, l'indice di
  prima non si può ricreare: la discesa del codice è sicura (l'indice nuovo
  resta e il vecchio codice non lo contraddice), NON si fa il DROP della
  colonna né dell'indice nuovo. Controllo: `select project_id, lower(name),
  count(*) from drive_files where deleted_at is null and source='upload'
  group by 1,2 having count(*)>1;`.
- [ ] **Step 2: commit** `docs: cartelle del Drive (invariante, rimandi, deploy-log)`.

## Test della fetta (prima del merge)

- `pnpm --filter @stubwise/shared exec vitest run src/schemas/drive-folders.test.ts src/schemas/load-isolated.test.ts`
- `pnpm --filter @stubwise/api-client exec vitest run src/endpoints/drive.test.ts src/reader.test.ts`
- `pnpm --filter @stubwise/db exec vitest run src/migration-0257.test.ts`
- `pnpm --filter @stubwise/server exec vitest run src/routes/drive-folders.test.ts src/routes/drive.test.ts src/routes/drive-chat.test.ts src/routes/me-mail-save-to-drive.test.ts src/mcp-parity.test.ts src/auth/route-access.test.ts src/mcp/find-actions-probes.test.ts`
- `pnpm --filter @stubwise/desktop exec vitest run src/renderer/data/drive/folders.test.ts src/renderer/data/drive/drive.test.ts src/renderer/data/backend/real/drive.test.ts src/renderer/pages/drive/DriveFolders.test.tsx src/renderer/pages/drive/Drive.test.tsx src/renderer/pages/drive/DriveSearch.test.tsx src/renderer/pages/drive/DriveGoogle.test.tsx src/renderer/data/seed.test.ts src/renderer/data/architecture.test.ts src/renderer/i18n/parity.test.ts`
- `pnpm lint`
