# Chiusure fra thread e per azione: piano

**Spec**: `docs/plans/2026-12-09-chiusure-fra-thread-design.md` (parti A e B,
scelte del maintainer). Invarianti: `docs/invariants/closures.md`.

## Da dove si parte e come si divide

- **Base**: `fix/descrizione-proposte-chiusure` (54). Porta `reason` prima di
  `confidence`, la regola del titolare e la descrizione nel titolo.
  - Il ramo comune `feat/chiusure-fra-thread` nasce da `origin/main` DOPO il
    merge di quel ramo; se il merge tarda, nasce dal ramo stesso e si
    rimergia main.
- **Divisione** come per la #197:
  - **79**, worker e db: Task 1–9 sul ramo `feat/chiusure-fra-thread-worker`;
  - **54**, server e desktop: Task 10–14 sul ramo `feat/chiusure-fra-thread-app`.
- **Il contratto** (Task 1: migrazione, tipi dello scrittore, schema
  condiviso) lo fa 79 per primo, direttamente sul ramo comune. 54 parte da
  lì.
- **Regole di lavoro**: TDD, test rossi prima, percorsi letterali, merge e
  mai rebase. In catena `eslint && typecheck && test && commit -- <percorsi>
  && push`. Dopo un cambio di ramo si rifanno i `dist` dei package.
- **Unione**: l'orchestratrice unisce i rami su `feat/chiusure-fra-thread`,
  scrive la voce del deploy-log e lancia il giro completo.

## Interfacce condivise (Task 1)

Le scrive 79; 54 le consuma.

```ts
// packages/db/src/closures.ts
export interface ClosureTarget { kind: ClosureTargetKind; id: string; projectId: string;
  /** Solo per email_proposal: le azioni (indici di classification.actions). Assente = tutte le aperte. */
  actionIndices?: readonly number[] }

// packages/db/src/schema.ts
// email_proposals.auto_done jsonb null: { index: number; byEmailMessageId: string; at: string; closureId: string | null }[]
// closures.action_indices integer[] null  (solo target email_proposal; null = proposta intera)

// packages/shared/src/schemas/mail-proposals.ts  (additivi, .default)
seemsDoneBy: z.object({
  kind: z.enum(["release", "mail"]).default("release"),
  releaseId: z.uuid().nullable().default(null), code: z.string().nullable().default(null),
  emailMessageId: z.uuid().nullable().default(null), subject: z.string().nullable().default(null),
  actionIndices: z.array(z.number().int()).default([]),   // vuoto = la proposta intera
}).nullable().default(null)
autoDone: z.array(z.object({ index: z.number().int(), result: mailProposalResultSchema.nullable(), at: z.string() })).default([])
```

La migrazione è la `0263_closures_cross_thread.sql`, solo colonne nullable:
`email_proposals.auto_done` e `closures.action_indices`.

Lo schema condiviso deve parsare una risposta senza i campi nuovi, e
`seemsDoneBy` di forma vecchia (`{ releaseId, code }`) deve dare
`kind: "release"`. Il test sta in `mail-proposals.test.ts`.

## 79 — worker e db

### Task 1. Contratto
- **File**:
  - `packages/db/drizzle/0263_closures_cross_thread.sql` e il journal;
  - `packages/db/src/schema.ts`;
  - `packages/db/src/closures.ts` (solo i tipi);
  - `packages/shared/src/schemas/mail-proposals.ts` e il suo test.
- **Test**: lo schema condiviso parsa senza i campi nuovi e con la forma
  vecchia di `seemsDoneBy`; la migrazione si applica (`migrate.test.ts`).
- Commit e push sul ramo comune. Avviso a 54.

### Task 2. Lo scrittore per azione
- **File**: `packages/db/src/closures.ts`, `closures.test.ts`, `packages/notifications/src/mail-proposal-actions.ts`.
- **`applyClosure`** con `target.actionIndices`:
  - rivalida per azione: la proposta è aperta, ogni indice esiste e non è
    in `auto_done`, altrimenti `action_closed`;
  - l'esecutore gira «Già fatta» solo su quegli indici, in un SAVEPOINT;
  - accumula `results`, aggiunge le voci di `auto_done` e scrive la riga
    `closures` con `action_indices`;
  - se non resta niente di aperto, la proposta va in `actioned` come oggi.
- **Ripiego** (`ignored` + `resolved_by_message`) solo se la chiusura copre
  tutte le azioni aperte. Una chiusura parziale che fallisce risponde
  `{ ok: false, reason: "action_failed" }` e non scrive niente; gli errori
  transitori si rilanciano.
- **`mailProposalCloseExecutor(opts)`** accetta `indices: readonly number[]`.
- **`countsTowardAutoCapSql`**: una proposta conta una volta per mail,
  qualunque sia `action_indices`.
- **Test** (rossi prima):
  - parziale → `proposed` con `auto_done` sugli indici, e ciò che nasce
    chiuso ha `proposal:<id>`;
  - un indice già chiuso viene rifiutato;
  - l'ultima azione porta ad `actioned` con esito `auto`;
  - parziale fallita → niente `ignored`, proposta invariata;
  - due chiusure parziali della stessa mail contano 1 nel tetto;
  - «Riapri» di una voce nata da un'azione: la voce torna aperta e la
    proposta resta com'è.

### Task 3. Lo scrittore fra thread
- **File**: `packages/db/src/closures.ts`, `closures.test.ts`.
- `revalidateTarget` con fonte `email`, quando la voce NON è del thread: si
  passa al ramo `crossThreadAllowed(db, target, message)`. Il ramo lo
  applicano sia `auto` sia il suggerimento. Condizioni:
  - `SENT` fra le `labels` della mail;
  - il titolare (utente della casella) è destinatario della proposta, o ha
    `tickets.edit`/`backlog.edit` nel progetto (`userIdsWithPermission`);
  - `received_at` della mail maggiore della nascita della voce;
  - il progetto della voce sta in `scope_project_ids`.
- Motivi nuovi, che restano card o rifiuti come oggi: `not_sent`,
  `cannot_close`, `before_birth`, `other_project_scope`. Una voce legata per
  Message-ID resta `not_same_mailbox_thread`.
- **Test**: per ogni tipo, il caso che chiude e ognuno dei rifiuti; una
  task occupata diventa una card; `suggestClosure` fra thread con le stesse
  condizioni; fonte non ammessa → `source_not_admitted`.

### Task 4. Le candidate fra thread e gli id per azione
- **File**:
  - `packages/db/src/closures.ts`, con
    `crossThreadClosureTargets(db, { message, candidateProjectIds, ownerUserId }): Promise<ThreadClosureTarget[]>`;
  - `apps/worker/src/google/closures.ts`, con `shortIdsFor` per azione e
    prefisso `X`, `closureTargetLines` e `resolutionsSchema` (target
    `P1.2`/`X3`);
  - i relativi test.
- **Tetti**: 10 proposte, 10 task e 5 richieste, con l'ordine del design
  §A2 (30 giorni). Restano escluse le voci del thread, quelle nate dopo la
  mail e quelle di un progetto archiviato.
- **Id per azione**: una proposta con 2 o più azioni dà una riga per
  azione, `P1.1`…, con l'indice nella mappa (`ShownClosureTarget.actionIndex`).
  Le righe di una stessa proposta condividono il contesto.
- **Test**: i tetti, l'ordine, il permesso del titolare, la privacy (nessun
  progetto non candidato), la mappatura `P1.2 → { proposalId, index: 1 }`,
  uno sconosciuto si scarta.

### Task 5. Classificazione: prompt e `applyResolutions`
- **File**: `apps/worker/src/google/classify-v2.ts`, `apps/worker/src/google/closures.ts` e i test.
- Solo per una inviata: l'elenco «Open items of other conversations» fra i
  delimitatori, istruzione fissa fuori. Anche la strada `readingOf` lo vede.
- **`applyResolutions`**:
  - raggruppa le risoluzioni per proposta, quindi più azioni fanno una sola
    chiamata con `actionIndices`;
  - **freno 1**: al più 1 voce `X` chiusa per mail;
  - **freno 2**: due o più voci `X` diverse `high` → nessuna chiusura `X`;
  - l'incerto (`low`, freni) diventa suggerimento: `suggestClosure` con
    fonte `email` (e `actionIndices` per una proposta). Su una proposta è
    `seemsDoneBy`, su task e richieste è la card di Decide.
- **Test**:
  - un'inviata in un altro thread chiude la proposta, la task e la
    richiesta;
  - una mail ricevuta non vede l'elenco;
  - i due freni → suggerimenti;
  - le azioni 0 e 1 `high` e la 2 `low` → chiusura parziale più
    suggerimento sulla 2;
  - copia gemella.

### Task 6. Rilettura
- **File**: `apps/worker/src/google/reread.ts` e il test.
- Oltre alle risposte del thread, le inviate dei destinatari in altri thread
  (condizioni 3 e 4, ammesse, `done`, le più recenti fino a
  `CLASSIFY_THREAD_MESSAGES`), segnate «another conversation». Anche qui id
  per azione.
- **Test**: un'inviata di un altro thread chiude la proposta nata tardi;
  quella di un non destinatario non entra; chiusura parziale.

### Task 7. Backfill
- **File**: `apps/worker/src/closures/backfill.ts` e il test.
- Il terzo ramo di `threadMessagesOf` per ogni tipo di voce (condizioni
  2–4). `admitSentMails` e `sentBeforeIssue188` vanno allargati allo stesso
  insieme. Id per azione. Il rollback del deploy-log copre `auto_done` e
  `action_indices`: il test lo esegue dal deploy-log, quindi il testo nuovo
  va passato all'orchestratrice.
- **Test**:
  - la mail Trustpilot (inviata in un altro thread, prima della #188)
    viene ammessa e chiude;
  - con `--dry` la elenca;
  - chiusura parziale con `backfill_run_id`;
  - il rollback del giro.

### Task 8. Nota di rilascio per azione
- **File**:
  - `packages/docs-engine/src/releases-batch.ts` e il test;
  - `apps/worker/src/nightly/release.ts` e il test.
- `RESOLVES` accetta `P1.2`, e `suggestClosure` riceve `actionIndices`. La
  nota resta invariata.
- **Test**: un codice per azione genera un suggerimento con quegli indici;
  un codice di un'azione sconosciuta si scarta.

### Task 9. Golden, README, invarianti del worker
- **File**:
  - `apps/worker/scripts/golden/closures.ts` e `README.md`;
  - `docs/invariants/closures.md`: le sezioni «Fra thread» e «Per azione»,
    parte worker e db.
- **Scenari ×3**:
  - `cross-thread` (Trustpilot);
  - `cross-thread-task`;
  - `cross-thread-negative`;
  - `partial` (MEE: le azioni 1 e 2 chiuse, la 3 aperta, `auto_done` sugli
    indici [0,1]).

  Si lanciano col CLI pinnato, più `golden:closures` intero, perché il
  prompt cambia.

## 54 — server e desktop

### Task 10. La vista della proposta
- **File**: `apps/server/src/services/mail-proposals.ts` e i test di rotta (`me-mail-proposals-*.test.ts`).
- **`seemsDoneByOf`** legge anche le righe `suggested` con fonte `email`.
  Ne ricava `kind: "mail"`, `emailMessageId` e `subject` (solo l'oggetto,
  mai il corpo), più `actionIndices`. Resta una query per pagina, solo su
  proposte aperte.
- **`autoDone`** si deriva da `email_proposals.auto_done` più `results`.
- Gli indici chiusi vanno in `blockedIndices`. `canAlreadyDone` si calcola
  sul resto. `canReassign` è falso appena `auto_done` non è vuoto.
- **Test**:
  - una card vecchia (notifica senza campi nuovi) mostra `autoDone`;
  - `seemsDoneBy` mail e rilascio, per azione;
  - nessun `seemsDoneBy` su una proposta decisa;
  - `canReassign` falso dopo una chiusura parziale.

### Task 11. Le decisioni dopo una chiusura parziale
- **File**: `apps/server/src/services/mail-proposals-decide.ts`, i test di rotta.
- Confirm e «Già fatta» rifiutano un indice in `auto_done`
  (`invalid_selection`). Senza `indices` agiscono sul resto. La conferma
  scrive `confirmed_indices` = `auto_done` ∪ scelti.
- Ignora porta la proposta a `ignored`; le voci nate restano.
  `settleProposalSuggestion` come oggi.
- `listClosures`: le card fra thread di task e richieste compaiono in
  Decide. Va verificato che `liveSuggestionSql` e il pubblico
  (`closureAudience` / la WHERE) le accettino con una mail di un altro
  thread; se no, vanno allineati i due gemelli.
- **Test**: confirm sul resto; indice chiuso → 400; ignora dopo una
  chiusura parziale; la card fra thread in Decide per il titolare e per
  l'assegnatario.

### Task 12. Desktop: modello e dati
- **File**:
  - `apps/desktop/src/renderer/data/model.ts`;
  - `data/backend/real/mailProposalView.ts` (mappatura difensiva, `?? []`);
  - `data/mail/proposals.ts` (finto: decide sul resto, `autoDone`);
  - `data/seed/mail/proposals.ts` (una proposta parziale, un
    `seemsDoneBy` mail su un'azione).
- **Test**: `mailProposalsShared.test.ts` con fixture SENZA i campi nuovi;
  nel giro anche `seed.test` e `architecture*.test`.

### Task 13. Desktop: la card
- **File**:
  - `apps/desktop/src/renderer/pages/mail/MailProposalCard.tsx`;
  - le locali `en`/`it`;
  - `MailBlocks.test.tsx`, `Mail.test.tsx`.
- **Cosa mostra la card**:
  - le azioni chiuse in una riga compatta «Fatte da sole: MEE-41 · MEE-R12»,
    coi link alle voci;
  - «Sembra fatta · mail <oggetto>» col link alla conversazione, sulla card
    o sulla riga dell'azione;
  - la variante rilascio resta.
- I bottoni agiscono solo sul resto.
- **Test**: la card parziale; «Sembra fatta» mail per azione; i bottoni
  senza gli indici chiusi. Nel giro anche `src/renderer/i18n`.

### Task 14. Invarianti dell'app
- **File**: `docs/invariants/closures.md`, la parte server e desktop di «Per
  azione» e dei suggerimenti fra thread (`autoDone` derivato,
  `blockedIndices`, `canReassign`, Annulla sulla voce).

## Ordine e controlli

1. Il Task 1 va per primo, sul ramo comune.
2. Poi in parallelo: 2 → 3 → 4 → 5 → 6/7/8 → 9 (79) e 10 → 11 → 12 → 13 →
   14 (54).
3. I Task 10–11 si possono provare con righe scritte a mano: non aspettano
   i Task 2–5.

Prima dell'unione:
- ognuno lancia i test dei propri package e lint;
- il giro completo lo lancia l'orchestratrice dopo l'unione;
- i golden li lancia 79 dopo il Task 9, sul ramo unito se il Task 11 cambia
  qualcosa che li riguarda.
