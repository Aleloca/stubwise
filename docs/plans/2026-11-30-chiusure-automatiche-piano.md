# Chiusure automatiche: piano

Design (la fonte, approvato il 30 nov 2026):
`docs/plans/2026-11-30-chiusure-automatiche-design.md`. Ramo:
`feat/chiusure-automatiche`, da `origin/main`. Un commit per pezzo, sempre con
percorsi espliciti. I pezzi A–H vanno in ordine: B e C possono andare in
parallelo dopo A (non toccano gli stessi file); D dopo B; E dopo B e C; F e G
in fondo.

## Vincoli di tutto il piano
- Niente testo del modello nel registro decisioni né nelle notifiche: solo
  template i18n.
- Ogni rotta nuova dichiara `config.access` e `config.mcp` (parità MCP totale).
- Cambi solo ADDITIVI verso i client: campi nuovi `.optional()`/`.default()`,
  valori d'enum nuovi passano da `readerSchema`.
- Il valore d'enum Postgres `closure.applied` in una migrazione SUA, e non
  usato da nessuna migrazione dello stesso batch.
- Un'unica implementazione della chiusura, usata dal worker (automatiche,
  card) e dal server (conferma, Riapri): `packages/db/src/closures.ts`.

## A. Dati, schemi condivisi, chiavi i18n e la notifica (packages)

- `packages/db/drizzle/0252_closures.sql`: tabella `closures` (§4 del design):
  - `id`, `project_id` (fk projects, cascade), `target_kind` text CHECK in
    (`task`, `request`, `email_proposal`), `target_id` uuid;
  - `source` text CHECK in (`email`, `release`), `source_ref` uuid
    (`email_message_id` o `release_id`), `source_code` text nullable (codice
    del rilascio, per il motivo);
  - `state` text CHECK in (`suggested`, `applied`, `dismissed`, `reopened`),
    `auto` bool not null default false;
  - `previous` jsonb, `decided_by_user_id` (set null), `decided_at`,
    `reopened_by_user_id`, `reopened_at`, `created_at`;
  - indice unico parziale `(target_kind, target_id) where state =
    'suggested'`, indici `(project_id, state, created_at)`.
- `packages/db/drizzle/0253_closure_applied.sql`: SOLO `ALTER TYPE
  "notification_kind" ADD VALUE IF NOT EXISTS 'closure.applied';`. Journal,
  `schema.ts`, test di migrazione su entrambe (sul modello di
  `migration-0200.test.ts`).
- `packages/db/src/closures.ts`, lo scrittore unico:
  - `closureTargetsOfThread(db, { accountId, threadId, projectIds })`: le voci
    del thread: proposte aperte, più task e richieste nate da proposte
    confermate del thread (`email_proposals.results`: `task` → ticket,
    `request` → `backlog_jobs.result_item_id`), con stato attuale;
  - `revalidateTarget(tx, target)`: le regole di §3 (stesso progetto, task
    non chiusa, senza `ai_jobs` vivi o `held`, senza `ask_user` aperta, senza
    piano in attesa, senza PR aperta; richiesta `new`/`refining`/`ready`;
    proposta `classified`/`proposed`). Restituisce `ok` o il motivo;
  - `applyClosure(tx, { target, source, auto, actorId })`: scrive la
    chiusura (task: `roleUpdate("done")` + `recordTicketStatusChange` con
    `closureId` nel payload; richiesta: `archived`; proposta: `ignored` +
    `outcome {type: "resolved_by_message", byEmailMessageId}` + chiusura delle
    card come `closeProposalCards`), salva `previous`, riga `applied`;
  - `suggestClosure(tx, …)`: la riga `suggested`, idempotente sull'indice;
  - `reopenClosure(tx, { closureId, actorId })`: rimette `previous` se
    nessuno ha toccato la voce dopo, altrimenti `changed_after`.
  - `recordTicketStatusChange` accetta un `payload` extra opzionale
    (`closureId`).
- `packages/shared`:
  - `notificationKindSchema` + `closure.applied`;
  - `decisionSourceSchema` + `closure`;
  - `schemas/closures.ts` (`closureSchema` della vista: id, voce con codice e
    titolo, fonte, motivo, stato, auto, date; `closureListResponseSchema`),
    caricabile da solo (`load-isolated.test.ts`);
  - campo additivo `done?: boolean` sulla vista della richiesta (§2.3) se la
    richiesta passa da uno schema condiviso.
- `packages/notifications`: `closure.applied` nel catalogo delle azioni (solo
  `open` + igiene, nessuna decisione), formato, routing, push (spento di
  default), catalogo degli avvisi (gruppo task, spegnibile). Guarda il commit
  9df59ed10 (`member.added`) come modello.
- `packages/i18n`: TUTTE le chiavi del lavoro, qui, una volta:
  - `decision.closure.title`/`decision` (registro);
  - `closure.notify.*` (notifica);
  - `closure.reason.email`/`release` (motivo della card);
  - `history.closure.*` (storia della task).
- Test: le migrazioni, `closures.ts` contro Postgres (ogni ramo di
  `revalidateTarget`, apply e reopen per i tre tipi, `changed_after`), il
  catalogo e il formato della notifica.

## B. Server: rotte, conferma, Riapri, letture

- `apps/server/src/routes/closures.ts`, registrate in `app.ts`:
  - `GET /api/closures?state=&project=` → `closures.list`; il pubblico di §2.4,
    filtrato nella WHERE;
  - `POST /api/closures/:id/confirm` → `closures.confirm`: permesso della voce
    (`tickets.edit`, `backlog.edit`; per una proposta, la regola della
    proposta), rivalida (409 `changed`), applica e scrive il registro da
    template (origine `closure`);
  - `POST /api/closures/:id/dismiss` → `closures.dismiss`;
  - `POST /api/closures/:id/reopen` → `closures.reopen`: 409 `changed_after`.
- Le letture che cambiano:
  - `publicStatus`/`closedUndecided` (`mail-proposals.ts`, `-legacy.ts`):
    `resolved_by_message` → `expired`;
  - `buildTicketHistory`: `ticket_closed` col motivo, da `closureId`;
  - la vista della richiesta: `done` derivato (convertita con tutte le task
    chiuse, o archiviata da una chiusura).
- `emailProposalReproposable` ammette già `resolved_by_message`: un test lo
  fissa.
- Test: rotte (permessi negativi, 409, Riapri, registro solo alla conferma e
  da template, nessuna riga nel registro per le automatiche),
  `decisions-never-ai.test.ts` col writer nuovo, `mcp-parity.test.ts`, la
  storia, lo stato `expired`.

## C. Worker, posta: `resolutions`

- `classify-v2.ts`:
  - il campo `resolutions` nello schema (`.catch([]).default([])`, max 5);
  - nel prompt, le voci di `closureTargetsOfThread` con id corti (`P1`,
    `T1`, `R1`), fra i delimitatori, e l'istruzione di §2.1;
  - dopo la classificazione, per ogni risoluzione valida: rivalida; se
    `high` e il tetto (2 per mail) non è pieno e `CLOSURES_AUTO` non è
    `false` → `applyClosure` (auto) e `closure.applied` al pubblico della
    card (non per una proposta); altrimenti `suggestClosure`.
- Env `CLOSURES_AUTO` in `config.ts` e nel compose (default `true`).
- Test: id inventato scartato; voce fuori dal thread mai toccata; tetto 2
  (terza → card); `low` su proposta aperta → niente; `CLOSURES_AUTO=false` →
  solo card; nessun testo della mail nel log; `threadRelation` invariato.

## D. Worker, rilasci: `RESOLVES`

- `packages/docs-engine` (`releases-batch.ts`): l'elenco «OPEN TASKS AND
  REQUESTS» (≤ 50) per rilascio e il blocco opzionale `RESOLVES` nel
  contratto; il parser prende solo i codici dell'elenco e non fa mai fallire
  la nota.
- `nightly/release.ts`: carica l'elenco del progetto, passa al prompt, e dopo
  la nota scrive `suggestClosure` (fonte `release`, `source_code` = codice
  del rilascio) per i codici risolti più quelli nominati negli oggetti dei
  commit. Sempre card.
- Test: parser (codice fuori elenco scartato, blocco assente = nessuna card,
  nota valida comunque), release con card, nota semplice senza card.

## E. Desktop

- Il livello dati (finto e vero) per `closures` e il campo `done` della
  richiesta.
- Decide della Home: elemento `closure` con «Chiudi» e «Lascia aperta».
- Blocco «Chiuse da sole» con «Riapri».
- Pannello delle notifiche: `closure.applied` (apre la voce).
- La richiesta: «Fatta».
- Locali it/en; nel giro filtrato `src/renderer/i18n`, il seme e i test
  d'architettura.

## F. Golden

`apps/worker/scripts/golden/closures.ts`, con i scenari di §7 del design:
`resolves`, `not-yet`, `external-resolves`, `hostile` (5 giri, asserisce sugli
effetti in DB), `release`. Si lancia col CLI pinnato, e i risultati vanno nel
report.

## G. Documenti

- Voce in `docs/operations/deploy-log.md`:
  - ordine: server, poi worker, poi caddy;
  - `CLOSURES_AUTO`;
  - controllo dopo il deploy;
  - rollback: la pulizia `delete from notifications where kind =
    'closure.applied';` prima della discesa del server, e la SQL di
    riapertura in blocco da `previous`.
- `docs/invariants/closures.md`: le regole che non si ridecidono (tetto 2, mai
  fuori dal thread, rivalidazione, registro solo umano, nessuna decisione
  nella notifica, scrittore unico).
- La patch di CLAUDE.md (indice delle invarianti, indice del deploy-log), che
  applica 46.
