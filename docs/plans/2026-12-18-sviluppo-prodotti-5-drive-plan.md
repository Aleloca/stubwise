# Sviluppo prodotti, fetta 5: Drive per traguardo e cartelle create dal service account — piano

> **Per chi esegue:** un task alla volta, test prima (rosso, poi verde), commit
> coi percorsi espliciti. Sotto-skill: superpowers:executing-plans.

**Obiettivo:** un service account Google DELL'ISTANZA crea la cartella di un
traguardo (con le sottocartelle del modello del progetto) dentro una cartella
madre di un Drive condiviso, la collega al traguardo e la sincronizza; la
creazione parte dal bottone sul traguardo, da un passo d'automazione e dall'API
pubblica. Una cartella collegata a mano si lega, si slega e si sposta fra
traguardi.

**Design:** `docs/plans/2026-12-14-sviluppo-prodotti-design.md`, sezione F,
riscritta dalle decisioni del 18 dic 2026 (sotto, D1–D12).

**Tecnica:** Postgres (migrazione 0275), Fastify + Zod, worker delle
automazioni, `packages/google` (`fetch` iniettabile), renderer del desktop
(finto e vero).

## Cosa c'è oggi, letto nel codice

- **Segreti d'istanza**: colonne `*_encrypted` cifrate con `encrypt`/`decrypt`
  di `packages/db/src/secrets.ts` (AES-256-GCM, `ENCRYPTION_KEY`), sulla
  singola riga `instance_settings` (es. `s3SecretKeyEncrypted` +
  `s3SecretKeyLast4`). Il client secret delle Workspace sta in
  `google_workspaces.client_secret_encrypted`; le rotte con un segreto
  chiedono la riconferma (`requireReauth`, `instance-secrets-reauth.test.ts`).
- **`packages/google`**: solo letture del Drive (`getDriveFile`,
  `listFolderFiles` con `corpora=allDrives`, `openDriveFileStream`),
  `supportsAllDrives` già passato. Nessuna firma JWT: l'unico precedente è
  `createSign` in `apps/push-relay/src/apns.ts`.
- **Cartelle collegate**: `drive_folder_links` (progetto, cartella, `linked_by`,
  `account_id`, sincronizzazione con lease). La scadenza è UNA regola,
  `folderLinkExpiredSql` (`packages/notifications/src/drive-folder-link.ts`):
  una riga senza casella è SEMPRE scaduta. La sincronizzazione
  (`apps/worker/src/drive/folder-sync.ts`) e la sorgente del contenuto
  (`apps/worker/src/drive/google-source.ts`) prendono il token dalla casella
  (`loadGoogleAccountCredentials`) e danno `expired`/`access_lost` senza.
- **Traguardi**: `milestones` ha già `unique (id, project_id)` (0268), usato
  da FK composte; il «SET NULL (colonna)» si scrive a mano nell'SQL (0258,
  0265).
- **Automazioni**: nessuno schema zod dei passi (il flusso è `opaque`, lo
  valida `validate.ts`); effetti in `apps/worker/src/automations/effects.ts`
  (`effectKey = run:path:round`, riga in `automation_effects`),
  `EFFECT_KIND` in `engineLoop.ts`, `automation_effect_kind` è un enum del DB.
- **Registro modifiche**: `recordChange` (`apps/server/src/services/change-log.ts`),
  tipi dichiarati in `packages/shared/src/change-log.ts` (`CHANGE_LOG_TYPES`,
  `CHANGE_DATA_SCHEMAS`), etichette in
  `apps/desktop/src/renderer/data/instance/changeTypes.ts`.
- **Desktop**: pagina Google in `pages/admin/integrations/GooglePage.tsx`;
  impostazioni di progetto senza una sezione Drive
  (`pages/settings/ProjectSettingsPage.tsx`); traguardo in
  `pages/milestone/MilestonePage.tsx`.

## Scelte

Del maintainer (18 dic 2026), via l'orchestratrice:

- **D1. Service account dell'istanza in un Drive condiviso**, membro
  «Gestore contenuti». Niente `drive.file` sulle caselle, niente riconsenso,
  niente Picker. Le cartelle restano dell'azienda.
- **D2. La madre del progetto** si indica incollando il link di una cartella
  del Drive condiviso; Stubwise verifica che il service account ci arriva.
- **D3. Tre porte, nessuna casella**: bottone sul traguardo, passo
  d'automazione SENZA approvazione, API pubblica (chiavi e app OAuth: rotta
  `project`, non `oauth_personal_content`).
- **D4. La sincronizzazione** delle cartelle create così usa il service
  account.

Dell'orchestratrice (18 dic 2026):

- **D5.** Configurazione una volta per istanza: la chiave JSON cifrata; esce
  solo come email dell'account e «configurato il…». `integrations.manage`,
  nella pagina delle Google Workspace, con la spiegazione di come aggiungerlo
  al Drive condiviso.
- **D6.** Scope minimo per creare e leggere nel Drive condiviso; MAI la
  delega a livello di dominio.
- **D7.** Creare o collegare una cartella al traguardo: `drive.manage` nel
  progetto; madre e modello: `project.settings.manage`.
- **D8.** Il modello delle sottocartelle è per progetto, accanto alla madre.
- **D9.** Madre non raggiungibile, cancellata, service account assente:
  errore chiaro, nessuna creazione; in automazione il passo fallisce col
  motivo.
- **D10.** Una cartella collegata a mano si lega, si slega e si sposta fra
  traguardi. Una cartella per traguardo.
- **D11.** Creazione idempotente: la riga «in corso» scritta prima, e
  `appProperties` sulla cartella.
- **D12.** Il registro scrive chi ha chiesto la creazione e da dove
  (`button`, `automation`, `api`).

Mie, da confermare (ognuna col costo se sbagliata):

- **S1. Lo scope del service account è `drive`**, non `drive.file`. La madre
  l'ha creata una persona, non l'app, e con `drive.file` non si crea dentro
  una cartella che l'app non ha creato. Il confine vero è l'appartenenza: il
  service account vede solo i Drive condivisi in cui qualcuno lo aggiunge, e
  la pagina lo dice. Il task 2 lo prova con un account vero (vedi «Prove a
  mano»): se `drive.file` basta, si scende. *Costo se sbagliata:* uno scope
  più largo del necessario, limitato dall'appartenenza.
- **S2. Il nome della cartella** è il nome del traguardo; rinominare il
  traguardo NON rinomina la cartella (è una scrittura in più verso Google
  senza nessuno che l'abbia chiesta). *Costo:* nomi che divergono, si
  rinominano a mano su Google.
- **S3. Il modello**: un elenco di nomi, un livello solo, al più 20, ognuno
  1–100 caratteri, senza `/`, unici senza maiuscole. *Costo:* niente
  sottocartelle annidate finché non servono.
- **S4. Eliminare o archiviare un traguardo** non tocca Google: il legame va
  a `NULL` (FK) e la cartella resta collegata al progetto.
- **S5. Il passo d'automazione `createDriveFolder`** prende la chiave di un
  traguardo (`traguardo.id` dell'evento, o il traguardo di un «crea
  traguardo» con nome) e scrive `cartella.url` e `cartella.nome` per i passi
  dopo (deciso dall'orchestratrice: un'email successiva può mandare il link;
  come `decisione`, la radice è fissa e vale l'ultimo passo). Un traguardo che
  ha già una cartella: il passo riesce senza crearne un'altra ed espone
  quella. La regola F3-1 resta: un traguardo scelto da un dato di fuori
  (Claude che legge un'email) chiede l'approvazione come ogni scelta tinta.
  «Senza approvazione» vale per il passo in sé.
- **S6. I file delle cartelle del service account** hanno
  `drive_files.google_account_id = NULL` e si leggono col service account;
  il legame è `drive_folder_links.via_service_account = true`.
- **S7. La sincronizzazione delle cartelle del service account scende di UN
  livello** (deciso con l'orchestratrice): le sottocartelle del modello
  tengono i file. Stesso tetto di 500 file per cartella, contati su tutti i
  livelli insieme; un file in una sotto-sottocartella non entra; la
  sottocartella sta in `drive_files.google_subfolder_name` e la vista mostra
  «Analisi / nome file». Le cartelle collegate a mano restano come oggi
  (scendere vorrebbe dire leggere più file con la casella di una persona).

## Struttura dei file

**Migrazione `packages/db/drizzle/0275_drive_milestone_folders.sql`**
(journal: `when` > 1808092800000, la 0274):

- `instance_settings`: `google_sa_key_encrypted text`, `google_sa_email text`,
  `google_sa_configured_at timestamptz`, `google_sa_configured_by uuid`
  (users, SET NULL). CHECK: le tre prime tutte null o tutte valorizzate.
- `projects`: `drive_parent_folder_id text`, `drive_parent_folder_name text`,
  `drive_subfolder_template text[] not null default '{}'`.
- `drive_folder_links`: `milestone_id uuid` con FK composta
  `(milestone_id, project_id) → milestones(id, project_id) ON DELETE SET NULL
  (milestone_id)`; indice unico parziale su `milestone_id` dove non è null
  (D10); `via_service_account boolean not null default false`; CHECK
  `via_service_account = false OR account_id IS NULL`.
- `drive_folder_creations` (D11): `id`, `project_id`, `milestone_id` (FK
  composta, CASCADE), `requested_by` (users, SET NULL), `via` (`button`,
  `automation`, `api`, CHECK), `idempotency_key text unique`, `status`
  (`pending`, `done`, `failed`, CHECK), `google_folder_id`, `folder_link_id`
  (SET NULL), `error`, `created_at`, `finished_at`; indice unico parziale su
  `milestone_id` dove `status = 'pending'`.
- `drive_files.google_subfolder_name text` (S7).
- `ALTER TYPE automation_effect_kind ADD VALUE IF NOT EXISTS
  'drive_folder_create'` in uno statement a sé, mai usato nel batch.

**`packages/google`**

- `src/service-account.ts`: `parseServiceAccountKey(json): { clientEmail,
  privateKey, projectId } | { error }` (tipo `service_account`, PEM valida);
  `serviceAccountToken({ clientEmail, privateKey, scopes }, options)`: JWT
  RS256 (`createSign("RSA-SHA256")`), grant `jwt-bearer` su
  `GOOGLE_TOKEN_ENDPOINT`, mai la `sub` (D6). La chiave non entra mai in un
  log o in un errore.
- `src/drive.ts`: `createDriveFolder({ accessToken, name, parentId,
  appProperties })` (`supportsAllDrives`), `findFolderByAppProperty({
  accessToken, parentId, key, value })`, `getFolderForCreation` (id, nome,
  `driveId`, `trashed`, `capabilities.canAddChildren`). Sono gli unici
  scrittori verso il Drive.

**`packages/notifications/src/drive-folder-create.ts`** (server e worker,
un posto solo): `createMilestoneFolder(db, deps, { projectId, milestoneId,
requestedBy, via, idempotencyKey })` → `{ ok: true, link } | { ok: false,
error }`. In ordine: riga `pending` (o quella che c'è per la stessa chiave);
token del service account; madre (D9: `service_account_missing`,
`parent_missing`, `parent_unreachable`, `parent_not_shared_drive`); cerca la
cartella con `appProperties.stubwiseCreation = <id>` e se non c'è la crea,
poi le sottocartelle mancanti (stessa ricerca, per nome); poi UNA
transazione: link `via_service_account`, `milestone_id`, `sync_requested_at`,
riga `done`, `recordChange` (D12). `packages/notifications/src/google-service-account.ts`:
`loadServiceAccount(db, encryptionKey)` e il token, con una cache in memoria
per processo fino a 5 minuti prima della scadenza.

**`folderLinkExpiredSql`**: un ramo per `via_service_account`: scaduta se il
service account non è configurato; la casella e `drive.manage` di chi ha
collegato non contano (le cartelle sono dell'azienda, D1).

**Server**

- `apps/server/src/routes/google-service-account.ts`, prefisso
  `/api/settings/google-service-account`, `integrations.manage` d'istanza:
  `GET` (`{ configured, email, configuredAt, configuredBy }`, MCP
  `settings.googleServiceAccount`, read); `PUT` (la chiave JSON, prova il
  token prima di salvare, 400 `invalid_key`/`token_failed`, riconferma,
  fuori dal catalogo come le rotte con segreto); `DELETE` (riconferma).
- `apps/server/src/routes/drive-milestones.ts`, tutte `onProject(...)`:
  - `GET /api/projects/:projectId/drive/settings` (madre e modello,
    `drive.view`) e `PUT` (`project.settings.manage`; link incollato →
    id, verificato col service account, D2/D9), MCP `drive.settings`/
    `drive.updateSettings`;
  - `POST /api/projects/:projectId/milestones/:milestoneId/drive-folder`
    (`drive.manage`, crea, D3/D7, `via` = `api` se l'attore è una chiave o un
    token di un'app, se no `button`), MCP `drive.createMilestoneFolder`;
  - `PUT …/drive-folder` `{ folderLinkId }` (lega o sposta, D10) e `DELETE
    …/drive-folder` (slega, la cartella resta collegata al progetto), MCP
    `drive.setMilestoneFolder`/`drive.unsetMilestoneFolder`.
- Viste: `driveFolderLinkSchema` + `milestoneId` e `viaServiceAccount`
  (`.default`); il traguardo porta `driveFolder: { linkId, name, url } |
  null`, DERIVATO a lettura.
- Registro: `drive.folder_created`, `drive.folder_milestone_set`,
  `drive.folder_milestone_unset`, `drive.settings_changed` (progetto),
  `google_service_account.configured`, `.removed` (istanza, integrations).
- `pnpm api:snapshot` e `docs/api/changes.json` (rotte nuove, campi nuovi).

**Worker**

- `folder-sync.ts` e `google-source.ts`: token del service account per le
  cartelle `via_service_account` (S6).
- Automazioni: passo `createDriveFolder` (`types.ts`, `validate.ts` con
  `project_only` e la chiave del traguardo, `taint.ts` fra le scelte,
  `plans.ts`, `engineLoop.ts`, `availability.ts` in un'onda nuova,
  `preview.ts`, `restore.ts`, `claudeGuide.ts`), effetto in `effects.ts` con
  `idempotencyKey = effectKey(...)` e `drive.manage` del proprietario
  ricontrollato prima.

**Desktop** (finto e vero, il prototipo è la specifica): sezione «Service
account» nella pagina Google; sezione «Drive» nelle impostazioni del
progetto; scheda «Cartella» sul traguardo (crea, lega, sposta, slega, apri);
il passo nel costruttore (menu, form, `format.ts`, glifo, `LogEntryText`,
`simCore.ts`, `data/automations/effects.ts`); `data/backend/real/`; i18n
it/en.

**Documenti**: `docs/invariants/drive.md` (terzo tipo di riferimento),
`docs/invariants/mail-calendar.md` (la regola del gesto vale per le caselle
delle PERSONE; il service account è fuori per costruzione),
`docs/invariants/automations.md` (il passo), voce in
`docs/operations/deploy-log.md`. CLAUDE.md non si tocca: l'indice lo
aggiorna l'orchestratrice.

## Task

Ogni task: test prima, poi il codice, poi il file di test intero; commit coi
percorsi.

1. **Migrazione 0275 e schema Drizzle.** Test in
   `packages/db/src/migration-0275.test.ts`: colonne e default; FK composta
   (un traguardo di un altro progetto è rifiutato; eliminare il traguardo
   mette a null `milestone_id` e la cartella resta); unico per traguardo; il
   CHECK `via_service_account`; il CHECK a tre di `instance_settings`; la
   riga `pending` unica per traguardo; il valore nuovo dell'enum.
2. **Service account in `packages/google`.** `service-account.test.ts` con
   `fetchImpl` finto: la chiave valida e quelle sbagliate (tipo, PEM, campi
   mancanti); il JWT (header RS256, `iss`, `scope`, `aud`, `exp` a 1 h, MAI
   `sub`) verificato con la chiave pubblica di una coppia generata nel test;
   l'errore di Google non contiene la chiave. `drive.test.ts`: la creazione
   con `supportsAllDrives` e `appProperties`, la ricerca per proprietà.
3. **`loadServiceAccount` e la cache** (`packages/notifications`): decifra,
   cache per processo, una chiave cambiata invalida la cache (confronto su
   `configured_at`).
4. **Rotte del service account** (server). `google-service-account.test.ts`:
   403 senza `integrations.manage`; il PUT prova il token (doppio del client)
   e salva cifrato; il GET non contiene MAI la chiave, nemmeno in parte; la
   riconferma; il registro; con `STUBWISE_STRICT_RESPONSES=1`. Registri:
   `instance-secrets-reauth.test.ts`, `mcp-parity.test.ts`.
5. **Impostazioni Drive del progetto** (server). Test: il link del Drive in
   tutte le sue forme (`/drive/folders/<id>`, `?id=`, con `/u/0/`), un link
   non di cartella è 400; la verifica (doppio: madre fuori da un Drive
   condiviso, cestinata, senza `canAddChildren`); il modello (S3); i
   permessi (D7); il registro.
6. **`createMilestoneFolder`** (`packages/notifications`). Test con Postgres
   vero e il client finto: crea madre → cartella → sottocartelle → link e
   registro; RIPRESA: la riga `pending` e la cartella già su Google (trovata
   per proprietà) non ne creano una seconda, e le sottocartelle mancanti si
   completano; due richieste insieme per lo stesso traguardo → una sola
   cartella (indice parziale); i tre errori di D9 lasciano la riga `failed`
   col motivo e nessun link; un traguardo che ha già una cartella →
   `milestone_has_folder`.
7. **Rotte del traguardo** (server). Crea, lega, sposta, slega: permessi
   (D7), 404 per un traguardo o una cartella di un altro progetto, `via`
   (`button` col cookie, `api` con una chiave), il traguardo con
   `driveFolder` derivato; schema stretto. `pnpm api:snapshot`.
8. **Scadenza e sincronizzazione** (notifications, worker). Test di
   `folderLinkExpiredSql`: una cartella del service account non scade per la
   casella né per `drive.manage`, scade senza service account; `folder-sync`
   la sincronizza col token del service account e scrive
   `google_account_id = NULL`; `google-source` la legge; tolto il service
   account i file sono `access_lost` e tornano rimettendolo.
9. **Il passo d'automazione** (shared). Test: la validazione (`project_only`,
   chiave del traguardo mancante o non di un traguardo), la tinta (un
   traguardo da un dato di fuori chiede l'approvazione), il piano, la ripresa
   (`restore`), l'anteprima.
10. **L'effetto nel worker.** `executor-w5.test.ts`: crea la cartella col
    traguardo dell'evento; rifatto il passo, nessuna seconda cartella
    (`effectKey`); il proprietario senza `drive.manage` → il passo fallisce;
    D9 → il passo fallisce col motivo nel log; un traguardo con la cartella →
    riesce senza crearla.
11. **Desktop: service account e impostazioni del progetto** (finto e vero),
    con i test delle pagine; i18n.
12. **Desktop: la cartella sul traguardo e il passo nel costruttore**, con
    `simCore`, gli effetti finti, `issues.ts`/`short.*`, il test di ogni
    codice; `ComingSoon.test.tsx`, `integration.test.ts`, `seed.test`,
    `architecture*.test` e `src/renderer/i18n` nel giro.
13. **Invarianti, deploy-log, guida utente** (`apps/docs`: la pagina del
    Drive del progetto con la cartella del traguardo e la configurazione
    dell'admin).

**MCP**: le azioni nuove entrano dal catalogo del server, il pacchetto non
cambia e non serve un changeset. `find-actions-probes.test.ts` guadagna
«crea la cartella Google del traguardo» → `drive.createMilestoneFolder`.

**Golden**: nessun prompt toccato, salvo `claudeGuide.ts` (la descrizione del
passo per le bozze di Claude). Se la guida entra nel prompt delle bozze,
rilancio il golden della chat che le scrive; da verificare al task 9.

**Fetta 6 (token delle app)**: le rotte nuove del progetto sono `project`
(passano allo scope, D3); quelle del service account sono `instance`
(passano al gate: il token non ha permessi d'istanza). Nessuna rotta `user`
nuova. Se la #226 entra prima, `oauth-routes.test.ts` e i lettori personali
le chiederanno: si classificano lì.

## Prove a mano (con un account vero, prima del rilascio)

Non le posso fare io: le chiedo all'orchestratrice o al maintainer.

1. Service account con lo scope `drive.file`: crea una cartella dentro una
   madre del Drive condiviso creata da una persona? Se sì, S1 scende a
   `drive.file`.
2. Con `drive`: crea, legge, e NON vede un Drive condiviso in cui non è
   membro.
3. «Gestore contenuti» basta per creare sottocartelle e leggere.

## Rilascio e rollback

- **Ordine**: backup; server (migrazione 0275 additiva); poi worker (la
  sincronizzazione col service account e il passo); poi caddy. Nessuna env
  nuova: la chiave si incolla dall'app.
- **Dopo**: l'admin configura il service account e lo aggiunge al Drive
  condiviso; chi gestisce il progetto incolla la madre.
- **Rollback**:
  - caddy da solo: sicuro;
  - worker vecchio: NON sicuro con automazioni che hanno il passo nuovo
    (l'esecutore vecchio non lo conosce): prima le si mette in pausa (query
    nella voce del deploy-log) e si chiudono gli effetti `drive_folder_create`
    in corso;
  - server vecchio: le cartelle del service account (`account_id` null)
    risultano scadute e i loro file `access_lost`, senza perdere righe;
    `milestone_id` e le colonne nuove restano e sono ignorate; la chiave
    cifrata resta su `instance_settings`. Il caddy scende insieme al server.
  - Le cartelle create su Google restano: Stubwise non cancella mai su
    Google.

## Review focus

1. La chiave privata non esce mai: GET, log, errori di Google, registro, MCP,
   anteprime.
2. Due creazioni insieme per lo stesso traguardo (bottone + automazione) e un
   worker che muore fra Google e la transazione: una cartella sola.
3. La madre spostata, cestinata, o il service account tolto dal Drive
   condiviso dopo la configurazione: errore chiaro, nessuna creazione, le
   cartelle già create che scadono per «accesso perso» e non per la casella
   di qualcuno.
4. Una cartella collegata a mano da una persona (letta con la SUA casella)
   legata a un traguardo: restano le regole di B3/B4 (`drive.manage` di chi
   l'ha collegata, la sua casella).
5. Il passo d'automazione su un traguardo di un altro progetto, o scelto da
   un dato di fuori: `task_other_project`/approvazione forzata.
