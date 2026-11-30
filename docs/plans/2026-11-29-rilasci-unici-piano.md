# Un solo posto per i rilasci — piano

> 29 nov 2026, 79. Spec: `docs/plans/2026-11-29-rilasci-unici-design.md`
> (decisioni RU 1–8 del 29 nov 2026). Ramo `docs/rilasci-unici`, un commit
> per pezzo, merge e mai rebase. Si eseguono test filtrati e scritti come
> percorsi letterali (il giro completo lo fa 46 dopo l'unione), in TDD, con
> mutazioni sui controlli che contano.

## Vincoli globali

- **Regola additiva.** Nessuna colonna tolta né rinominata. Ogni campo nuovo
  nelle risposte nasce `.optional()`/`.nullable()`/`.default()`, con un test
  che parsa la risposta senza quel campo.
- **Il merge è il confine.** Stubwise legge CI e produzione. Un rilascio da
  push non lancia nulla.
- **Ogni rotta nuova dichiara `config.access`**, e le letture filtrano nella
  WHERE sui progetti visibili.
- **Nessun `notification_kind` nuovo.** `docs.release_note` resta
  nell'enum: smette solo di uscire.
- **Migrazione `0248`**:
  - `when` dopo la 0247 (test del journal);
  - CREATE e ALTER in statement separati;
  - nessun `ADD VALUE`;
  - la copia dello storico è idempotente.
- **Comandi.** Dopo ogni cambio di ramo:
  `pnpm -r --filter "./packages/**" build`. Per una mutazione che attraversa
  i package, si ribuilda il package mutato.
- **Catena del commit**: `eslint` (file toccati) && `tsc --noEmit` (package
  toccati) && test del file intero && `git commit -q -F msg -- <percorsi>`
  && push.

## Task 1 — Schema e migrazione

**File:**
- `packages/db/src/schema.ts`:
  - `releases` guadagna `origin`, `fromSha`, `openUntil`, `groupStartedAt`
    e `rewritten`;
  - tabelle nuove `releasePushes` e `releaseNotesWritten`.
- `packages/db/drizzle/0248_rilasci_unici.sql` più la voce nel journal.
- Test: `packages/db/src/migration-0248.test.ts`. Copia lo storico da
  `doc_pages` kind `releases` e da `nightly_items` (pageId), e verifica che
  rilanciarla non duplichi niente. Verifica inoltre:
  - il CHECK di `origin`;
  - `release_id` unico;
  - `legacy_doc_page_id` unico;
  - `search_tsv` generata.

**Forma:**
- `release_pushes`:
  - colonne: `id`, `repository_id` (CASCADE), `before_sha`, `after_sha`,
    `forced`, `pusher_git_name`, `head_subject`, `commit_count`,
    `received_at`, `state`, `release_id` (SET NULL);
  - `state` vale `pending`, `absorbed` o `released`;
  - unique `(repository_id, after_sha)`, indice parziale sui `pending`.
- `release_notes_written` come al §3.3 del design, più un indice
  `(project_id, written_at desc)` e un GIN su `search_tsv`.

**Commit:** `feat(db): rilasci da push e note dei rilasci (0248)`.

## Task 2 — Il push sa del force push e di chi pusha

**File:** `packages/git/src/provider.ts` (`PushWebhookEvent` guadagna
`forced?` e `pusherName?`), `github.ts`, `bitbucket.ts`, e i loro test di
`parsePushEvent`.

**Test:**
- il force push è vero o falso secondo il payload;
- il nome di chi pusha c'è;
- un payload senza quei campi dà `undefined`, non un errore.

**Commit:** `feat(git): force push e autore nei webhook push`.

## Task 3 — Il webhook registra il push; `recordRelease` trova per sha

**File:**
- `apps/server/src/routes/webhooks.ts`, ramo push: se il ramo è
  `release_branch ?? default_branch` e `afterSha` non è tutto zeri,
  `INSERT … ON CONFLICT DO NOTHING` in `release_pushes`. Best-effort: un
  errore va nel log, non fa fallire il 204.
- `apps/server/src/services/releases.ts`:
  - `findExisting` cerca per `pr_number` **oppure** per `merge_sha`;
  - su un rilascio `origin = 'push'` trovato per sha, `mergeFacts` lo
    converte: `origin = 'pr'`, `pr_number`, `pr_url`, `title`,
    `open_until = null`;
  - un rilascio da PR nuovo chiude il rilascio da push aperto dello stesso
    repository (`open_until = now()` dove `open_until > now()`).
- Test, in `webhooks.test.ts` e `releases.test.ts`:
  - il push sul ramo di rilascio registra la riga;
  - un altro ramo, un tag o una cancellazione non registrano niente;
  - una riconsegna non duplica;
  - **merge DOPO un rilascio da push con lo stesso sha** converte, tiene il
    codice e non lancia;
  - il merge chiude il rilascio aperto;
  - test negativo: un push di un repository staccato non scrive.

**Commit:** `feat(server): il push sul ramo di rilascio si registra`.

## Task 4 — Il worker trasforma i push in rilasci

**File:** `apps/worker/src/releases/pushes.ts` (nuovo) e
`processReleasePushes(deps)`, chiamato all'inizio di `pollReleasesOnce`.
Costanti: `RELEASE_PUSH_GRACE_MS = 2 min`,
`RELEASE_GROUP_QUIET_MS = 60 min`, `RELEASE_GROUP_MAX_MS = 4 h`.

**Regole** (design §2.2–2.6):
- Le righe `pending` più vecchie della grazia, in ordine di `received_at`,
  per repository, in una transazione col lock del repository.
- `after_sha` uguale al `merge_sha` di un rilascio del repository → la riga
  diventa `absorbed`.
- Altrimenti, se c'è un rilascio da push aperto, si **estende**. Il
  rilascio è aperto se valgono tutte queste condizioni:
  - `open_until > received_at`;
  - `group_started_at + MAX > received_at`;
  - niente `seen_in_production_at`;
  - niente `fix_ticket_id`;
  - nessuna nota;
  - il push non è forzato.

  Estendere fa queste cose:
  - `merge_sha := after_sha`;
  - `open_until := received_at + QUIET`;
  - aggiorna il titolo;
  - cancella le `release_ci_runs`;
  - azzera `runs_settled_at`, `ci_unreadable_at`, `failed_notified_at` e
    `succeeded_notified_at`.
- Senza rilascio aperto, un rilascio **nuovo**:
  - codice `<PRJ>-V<n>` da `release_code_seqs`;
  - `from_sha` = testa del rilascio precedente, oppure `before_sha`;
  - `pr_url` = link di confronto (`compareUrlFor` in `@stubwise/git`, o il
    link del commit);
  - `rewritten = forced`;
  - `release.merged` una volta.
  - Un force push chiude prima il rilascio aperto.
- Titolo: `head_subject` più «(+N commits)».

**Test** (`pushes.test.ts`, Postgres vero):
- grazia rispettata;
- assorbimento del push di una PR;
- estensione entro i 60 minuti, e rilascio nuovo dopo;
- tetto delle 4 ore;
- force push che chiude e apre `rewritten`;
- niente estensione dopo «visto in produzione» o dopo una task di fix;
- le run azzerate all'estensione;
- `release.merged` una volta sola;
- due repository indipendenti;
- `from_sha` che piastrella.

**Mutazioni:**
- togliere la grazia fa fallire «assorbimento»;
- togliere il controllo di produzione fa fallire il test dedicato.

**Commit:** `feat(worker): i push diretti diventano rilasci`.

## Task 5 — Il contratto della nota per più rilasci

**File:** `packages/docs-engine/src/releases.ts`, che guadagna:
- `buildReleasesBatchPrompt`: un blocco per rilascio
  (`===RELEASE <code>===` … `===END RELEASE <code>===`), e dentro i
  marcatori di oggi;
- `parseReleaseNotesBatch(output, codes)`, che restituisce
  `Map<code, ReleaseNotes>`: un blocco malformato manca dalla mappa, gli
  altri restano;
- `simpleReleaseNote(commits)`: la nota a zero token (RU 3, RU 7).

**Test** (`releases.test.ts`):
- il parse di più blocchi;
- un blocco mancante;
- un codice inventato dal modello ignorato;
- la nota semplice con solo rumore e senza rumore.

**Commit:** `feat(docs-engine): note di rilascio per più rilasci`.

## Task 6 — Il giro notturno scrive le note dei rilasci

**File:**
- `apps/worker/src/nightly/release.ts`, riscritto:
  - `enqueueReleaseNotesItem(deps, repo, night)` vale per ogni repository,
    anche senza `docsNightly`;
  - prende i rilasci chiusi del repository senza nota, e i loro commit
    `from..to` dal mirror, dentro il serializer;
  - mirror: `listCommitsBetween(project, from, to)` (nuovo in
    `git/mirrors.ts`, `--no-merges`, con il ripiego sugli N giorni);
  - payload: `{ releases: [...], toSha: <testa più recente> }`, con chiave
    `notes:<id…>`.
- `runReleaseItem`:
  - aspetta i riassunti come oggi;
  - con `docsNightly` spento, oppure per un rilascio di solo rumore, scrive
    la nota semplice;
  - altrimenti UN run (`runAgentTextRaw`, `release_notes`);
  - inserisce in `release_notes_written` e chiude l'elemento nella stessa
    transazione;
  - **niente `doc_pages`, niente `docs.release_note`**.
- `orchestrator.ts`: l'accodamento della nota esce dal ramo `docsNightly`.
- `plan.ts`: gli `affectedSlugs` arrivano dalle `release_notes_written`
  scritte da stanotte i cui `commits` intersecano `plan.commits`.
- `page-update.ts` e `release-page.ts`: `appendRelatedLinks` scrive i
  `links` della nota.

**Test** (in `apps/worker/src/nightly/`):
- `release.test.ts`:
  - una nota per rilascio, in un solo run;
  - la nota semplice con i Docs spenti, a zero run;
  - il rumore;
  - l'attesa dei riassunti;
  - test negativo: nessuna riga in `doc_pages`, nessun `docs.release_note`;
  - il payload con `toSha`.
- `plan.test.ts`: gli `affectedSlugs` dalla tabella nuova.
- `page-update.test.ts`: i link.
- `orchestrator.test.ts`: la nota anche senza `docsNightly`.

**Commit:** `feat(worker): una nota per rilascio, nel giro notturno`.

## Task 7 — Letture, ricerca, chat, MCP

**File:**
- `packages/shared/src/schemas/release.ts` e `releases/views.ts`:
  - `origin`, `fromSha`, `rewritten` e `note` (`{ title, body,
    significant, links, writtenAt }`), tutti opzionali o nullable;
  - gli schemi dello storico.
- `apps/server/src/services/releases.ts`: lista e dettaglio con la nota.
  `searchReleases` cerca anche in `release_notes_written` (FTS).
- Rotte nuove in `routes/release.ts`:
  - `GET /api/projects/:projectId/release-history?q=&repositoryId=&significant=&cursor=`;
  - `GET /api/release-notes/:id`;
  - entrambe `config.access` utente con controllo del progetto, e
    `config.mcp` `releases.history` / `releases.historyNote`.
- `routes/search.ts` e `routes/docs.ts`: via `kind = 'releases'` da ⌘K e
  da `highlights.latestReleases` (la gamba resta, vuota, per l'app vecchia
  del rollback).
- `packages/db/src/docs-retrieval.ts`: una gamba FTS su
  `release_notes_written` per progetto. `kind = 'releases'` esce dalla
  gamba `doc_pages`.
- `read_release` di Claude: la nota nel contesto.
- `packages/api-client`: `releases.history` e `releases.historyNote`.

**Test:**
- lettura senza permesso → 404;
- lo storico filtrato nella WHERE;
- la ricerca trova una nota;
- la gamba RAG trova una nota e non la duplica;
- il parse di una risposta senza i campi nuovi;
- il registro MCP con le due azioni.

**Commit:**
- `feat(server): la nota nel rilascio e lo storico delle note`;
- `feat(server): ricerca e chat leggono le note dei rilasci`.

## Task 8 — La nuova app

**File** (`apps/desktop/src/renderer/`):
- `data/backend/real/releases.ts` e `releasesLive.ts`;
- `data/types` e `model`;
- il seme del prototipo;
- `pages/releases/`:
  - `ReleaseList` mostra «Direct push» e chi ha pushato;
  - `ReleaseDetail` mostra la nota, «Pages touched», le note della PR
    sopra, «See the changes», «History rewritten» e «Note coming tonight»;
  - `ReleaseHistory.tsx`, nuovo, per `?view=history`;
- `data/routes.ts` (`RELEASES_VIEWS`);
- `packages/shared/src/app-links.ts`: target `releaseNote`, e il vecchio
  `…/docs/<repo>/releases` rimanda allo storico;
- Docs, da togliere:
  - la scheda (`docReleasesRoute`, `DocReleases.tsx`);
  - il «What's new» (`DocsHome`);
  - `releasesOf` in `backend/real/docs.ts`;
- `i18n/locales/{en,it}.json`.

**Test** (giro filtrato):
- `pages/releases/*.test.tsx` e `data/backend/real/releases.test.ts`;
- `src/renderer/i18n` (parità);
- `ComingSoon.test.tsx` e `integration.test.ts`;
- `seed.test` e `architecture*.test` (memorie del progetto);
- `app-links.test.ts`.

**Commit:**
- `feat(desktop): rilasci da push e storico delle note`;
- `feat(desktop): le note escono dai Docs`.

## Task 9 — Guida, invarianti, deploy-log

**File:**
- `apps/docs/src/content/docs/app/releases.md` e `app/docs.md`;
- `docs/invariants/nightly.md`: le regole del §4 del design;
- `docs/invariants/releases.md`, nuovo:
  - push, grazia, raggruppamento, conversione, `pr_url` mai null;
- `docs/operations/deploy-log.md`, voce «Un solo posto per i rilasci»:
  - ordine e rollback (§8 del design);
  - dopo il deploy, le query Q1/Q4 per controllare lo storico copiato.

Patch per `CLAUDE.md`, che si manda a 46 senza toccarlo io:
- la frase sulle note di rilascio in «Architettura runtime»;
- la voce nell'indice degli invarianti.

**Verifica:** il build della guida passa e il controllo dei link è verde.

**Commit:** `docs: rilasci unici nella guida, negli invarianti e nel deploy-log`.

## Review Focus

- La corsa fra il webhook `merged` e il push dello stesso merge: entrambi
  gli ordini, e il merge oltre la grazia.
- Un'estensione che tocca un rilascio su cui qualcuno ha già agito.
- Il rollback: il worker vecchio con il payload nuovo (`toSha`), e il server
  vecchio con `pr_url` di un push.
- Le letture dello storico per chi non vede il progetto.
