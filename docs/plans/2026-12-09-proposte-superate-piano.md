# Proposte superate: piano di implementazione

> **Per chi esegue:** usa superpowers:subagent-driven-development o
> superpowers:executing-plans, un task alla volta. I passi sono caselle
> (`- [ ]`).

**Obiettivo:** una proposta della posta superata da una risposta o da un
rilascio non resta aperta in Decide.

**Architettura:** tre parti.
- **A**: rilettura delle risposte già lette, dopo la pubblicazione della
  proposta (worker).
- **B**: backfill che vede le proposte nate tardi e le mail inviate prima
  della #188 (script del worker).
- **C**: rilasci sulle proposte come indicazione sulla card. Tocca lo
  scrittore in `packages/db`, la nota notturna, il server e il renderer.

**Design:** `docs/plans/2026-12-09-proposte-superate-design.md`. La sezione
«Scelte dopo la revisione» vince sul resto.

## Chi fa cosa e dove

| Parte | Sessione | Ramo (da `main`) | File che possiede |
|---|---|---|---|
| A + B | stubwise-54 | `feat/proposte-rilettura` | `apps/worker/src/google/*`, `apps/worker/src/closures/backfill.ts`, migrazione 0262, `packages/shared/src/ai-operations.ts`, `apps/worker/src/config.ts`, golden `closures` |
| C | stubwise-79 | `feat/proposte-rilasci` | `packages/db/src/closures.ts`, `apps/worker/src/nightly/release.ts` (e il suo parser), `apps/server/src/services/{closures,mail-proposals*,home}.ts`, `apps/worker/src/google/classify-v2.ts` e `publish-shared.ts` SOLO per le chiamate di C.3, renderer desktop |

**Punti in comune.**
- `classify-v2.ts` e `publish-shared.ts` li toccano tutti e due. 54 aggiunge
  la rilettura dopo la pubblicazione. 79 aggiunge solo le chiamate a
  `settleProposalSuggestion`: in `closeOlder`/«superata nel thread» e in
  `no_recipients`. Modifiche piccole e separate; al merge le unisco io.
- `docs/invariants/closures.md`: ognuno scrive la SUA sezione (A/B: «La
  rilettura» e il paragrafo del backfill; C: «I rilasci sulle proposte»).
- Deploy-log e indice del CLAUDE.md li scrivo io all'unione (non toccateli).

Unisco i due rami in `pr/proposte-superate`, insieme al design e a questo
piano, e apro UNA PR.

## Vincoli globali

- **Regole di `docs/invariants/closures.md` senza eccezioni**: scrittore unico,
  rivalidazione, tetti, `sameMailboxThread`, «Riapri», nessun testo di mail o
  del modello nei log (solo id).
- **Testo delle mail NON FIDATO**: nel prompt va fra i delimitatori di
  sempre. Il modello propone, il codice decide (id corti mappati, gli
  sconosciuti si scartano).
- **Additivo verso i client**: `seemsDoneBy` nullable, e fixture dei test
  SENZA il campo dove serve. Se una rotta toccata è pubblica:
  `pnpm api:snapshot` più `pnpm --filter @stubwise/server api:check --base
  origin/main`.
- **Costante della #188**: `POSTA_INVIATA_AMMESSA_DAL = 2026-12-04T11:47:00Z`
  (12:47 Europe/Rome), con commento.
- **Il giro di test**:
  - solo i file toccati, interi, più il lint, in catena prima del commit;
  - commit con percorsi espliciti, mai `-a`;
  - Docker solo per i test, togliendo solo i propri container.

## Review Focus

1. **Una proposta già esistente da un'altra casella** (insert con
   `onConflictDoNothing` che non inserisce) non si rilegge in questa
   casella. Test in A.
2. **Una risposta in attesa di classificazione** (`classification_state`
   null, o in cooldown) non entra nella rilettura. Test in A.
3. **Un rilascio non chiude MAI da solo una proposta**: `applyClosure` con
   fonte `release` su `email_proposal` resta `source_mismatch`. Test in C.
4. **Una proposta decisa da un'altra strada** (spostata, superata, scelta
   del progetto) non lascia `seemsDoneBy` su niente di aperto, e la riga
   diventa `dismissed`. Test in C.
5. **Il `--dry` del backfill non scrive niente**, nemmeno l'ammissione delle
   mail inviate. Test in B.

---

## Parte A e B — stubwise-54

### Task 1: operazione `mail_reread`

**File:**
- migrazione `packages/db/drizzle/0262_mail_reread_operation.sql` (con
  `meta`), che allarga `agent_runs_operation_chk` e
  `ai_model_settings_operation_chk` come la 0254;
- `packages/shared/src/ai-operations.ts`: nell'elenco e nel gruppo `mail`;
- `apps/worker/src/config.ts`: default `mail_reread: config.gmailModel` e
  `GMAIL_MODEL: ["mail_classify", "mail_reread"]`;
- testi i18n dell'operazione, se la UI li elenca (il test di parità lo
  dice).

**Test:** quelli di parità di `ai-operations` e il test delle migrazioni di
`packages/db`. Un `agent_runs` con `operation = 'mail_reread'` si inserisce.

### Task 2: la rilettura (A)

**File:**
- crea `apps/worker/src/google/reread.ts`, con test accanto;
- modifica `apps/worker/src/google/publish-shared.ts`: la chiama dopo il
  passaggio a `proposed`, per le proposte appena pubblicate. Fuori dalla
  transazione della pubblicazione: un errore non la annulla;
- modifica `apps/worker/src/google/classify-v2.ts` solo se serve passare
  avanti quali proposte sono state INSERITE davvero (vedi sotto).

**Interfacce:**
- `rereadLaterReplies(deps: { db: Db; runner: AgentRunner; lang: Language; closuresAuto: boolean; logger }, input: { emailMessageId: string; proposalIds: readonly string[] }): Promise<{ ran: boolean; closed: number }>`
- Le proposte «inserite davvero»: la pubblicazione le identifica come le
  proposte `classified` della mail con il `email_message_id` della casella
  che pubblica.
  - Una proposta di un'altra casella (chiave `rfc_message_id`) ha un
    `email_message_id` diverso: si esclude.
  - Se questo non basta a distinguerle, si aggiunge il dato al ritorno di
    `classifyOne`; mai una colonna.
- Prompt: `buildRereadPrompt(lang, { targets: ShownClosureTarget[]; replies: { shortId: "E1"…; from: string; owner: boolean; text: string }[] })`.
  - Le risposte sono i messaggi della STESSA casella e dello stesso
    `thread_id`, con `received_at` successivo alla mail, `admitted`,
    `classification_state = 'done'`: al più `CLASSIFY_THREAD_MESSAGES`, le
    più vecchie prima, testo tagliato a `CLASSIFY_THREAD_MESSAGE_CHARS`.
  - Le voci sono le proposte di `proposalIds`, prese dall'esito di
    `closureTargetsOfThread` (senza `excludeEmailMessageId`), filtrate su
    quegli id e su `sameMailboxThread`.
- Risposta del modello:
  `{ resolutions: [{ target: "P1", by: "E2", confidence: "high"|"low" }] }`.
  Parse tollerante come `resolutionsSchema`: fuori vocabolario vale `[]`.
- Decisione:
  - si scarta ogni `target` e ogni `by` sconosciuto;
  - si raggruppa per `by`;
  - per ogni gruppo, `applyResolutions` con `emailMessageId` = la mail `by`,
    `shown` = le voci, e `mailRecipientIds` = gli utenti di quella mail
    (come fa la classificazione: `resolveRecipientUserIds`).
- Run: `UsageTag` `{ operation: "mail_reread", projectId }` dal
  `TrackingAgentRunner`, nessun tool.

**Test** (`reread.test.ts`, Postgres vero, runner finto):
- risposta del titolare «fatto» già classificata → la proposta va
  `actioned` con esito `already_done` auto, e la riga `closures` porta come
  fonte la risposta;
- nessuna risposta successiva → nessun run (`ran: false`);
- risposta ancora `classification_state` null → esclusa dal prompt;
- `target` e `by` inventati → scartati, nessuna chiusura;
- `low` → nessuna chiusura, nessuna card;
- proposta di un'altra casella → non mostrata;
- run che lancia → la proposta resta `proposed`, nessun errore verso la
  pubblicazione;
- il prompt contiene il testo fra i delimitatori e nessun uuid.

**Golden:** in `apps/worker/scripts/golden/closures.ts`, scenario
`late-born`: una mail vecchia classificata dopo una risposta «fatto» del
titolare, asserito sul DB. Va nel README. Si lancia 3 volte col CLI pinnato.

**Invariante:** sezione «La rilettura delle risposte» in
`docs/invariants/closures.md`: quando gira, cosa vede, che passa da
`applyResolutions`.

### Task 3: il backfill (B)

**File:** `apps/worker/src/closures/backfill.ts` e il suo test.

1. **Nascita di una proposta** = `received_at` della sua mail di origine
   (`email_proposals.email_message_id`). Per task e richieste resta il
   `created_at`. Riguarda sia le prove (`gt(receivedAt, …)`) sia il
   controllo `e.at > item.createdAt`.
2. **Passo preliminare `admitSentBeforeIssue188`**. Prende le mail con
   etichetta `SENT` (`isSentByMailbox` sui `labels`), `admitted = false`,
   `received_at < POSTA_INVIATA_AMMESSA_DAL`, nello stesso `account_id` e
   `thread_id` di una proposta aperta in esame.
   - Le porta a `admitted = true`, `classification_state = 'done'`, con
     uno `status` che le tiene fuori dalla coda. È lo stesso effetto delle
     inviate classificate oggi: verificare in `classify-v2.ts` quale
     `status` hanno dopo la classificazione e usare quello.
   - Con `--dry` stampa solo il conteggio e gli id, e non scrive.
   - Il passo è nel giro, prima delle prove.
3. **`alreadyDecided`** ignora le righe `suggested` con `source = 'release'`
   su `target_kind = 'email_proposal'`.

**Test:**
- proposta nata dopo la risposta «fatto» → con `--dry` compare fra quelle
  che chiuderebbe;
- mail inviata prima della #188 non ammessa: con `--dry` resta non ammessa;
  col giro vero viene ammessa e chiude;
- mail inviata DOPO la costante e non ammessa → non toccata;
- mail in arrivo non ammessa → non toccata;
- riga `suggested` di rilascio sulla proposta → la proposta entra nel giro;
- riga `suggested` di posta → la proposta è saltata come oggi.

**Invariante:** il paragrafo «Il backfill» di `closures.md`, con le due
regole nuove.

---

## Parte C — stubwise-79

### Task 4: lo scrittore

**File:** `packages/db/src/closures.ts` e il suo test.

- In `revalidateTarget`, fonte `release` su un `email_proposal`:
  - con `auto` → `source_mismatch`;
  - senza `auto` → controllo del progetto (`other_project`) più lo stato
    della proposta aperta (`classified`/`proposed`), come gli altri tipi.
- Nuova funzione `settleProposalSuggestion(tx: DbOrTx, params: { proposalId: string; state: "applied" | "dismissed"; actorId: string | null }): Promise<number>`:
  porta la riga `suggested` della proposta, se c'è, allo stato dato, con
  `decided_at` e l'attore. Ritorna quante righe ha scritto.

**Test:**
- `suggestClosure` su una proposta con fonte `release` → ok;
- `applyClosure` stessa voce → `source_mismatch`;
- rilascio di un altro progetto → `other_project`;
- proposta già decisa → rifiutata;
- `settleProposalSuggestion` idempotente.

### Task 5: la nota di rilascio

**File:** `apps/worker/src/nightly/release.ts`, il parser del `RESOLVES` e i
loro test.

- `loadOpenItems` aggiunge le proposte del progetto con `audience =
  'mail_recipients'`, stato `classified`/`proposed` e
  `uncertain_project_ids` della mail vuoto.
  - Ognuna ha `kind: "email_proposal"` e un codice sintetico `P1`… (mappa
    codice ↔ id in memoria).
  - Il titolo è il riassunto della classificazione, nel prompt fra i
    delimitatori.
  - Un tetto: le proposte più vecchie, al più 20.
- `OpenItem.kind` si allarga a `email_proposal`.
- `codesInSubjects` ignora le proposte.
- `suggestFromRelease` chiama `suggestClosure` anche per le proposte.

**Test:**
- una proposta risolta dal modello → riga `suggested` con fonte `release`;
- un codice `P9` inventato → scartato;
- una proposta «Quale progetto?» → assente dall'elenco;
- progetto senza Docs notturni → nessuna proposta, come le task.

### Task 6: il server

**File:** `apps/server/src/services/closures.ts`, `mail-proposals*.ts`,
`home.ts`, gli schemi in `packages/shared` e i test.

- Gli elenchi delle card «Sembra fatta» escludono `target_kind =
  'email_proposal'`.
- La vista della proposta ha `seemsDoneBy: { releaseId: string; code: string } | null`.
  - Si deriva a lettura dalla riga `suggested` con fonte `release`, con un
    batch loader per pagina (una query, non una per card).
  - È `null` sulle proposte non aperte.
- **Ogni uscita dallo stato aperto chiama `settleProposalSuggestion` nella
  sua transazione:**
  - Confirm e Already done → `applied`;
  - tutte le altre → `dismissed`: Ignore, conferma fallita, «Sposta su un
    altro progetto», scelta del progetto (PRIMA del DELETE), conferma con
    membri, decisione legacy.

  Le strade del worker (superata nel thread in `classify-v2.ts`,
  `no_recipients` in `publish-shared.ts`) le chiama 79 con `dismissed`.

**Test:**
- `seemsDoneBy` presente su una proposta aperta con riga di rilascio, e
  `null` dopo «Ignore»;
- ogni strada elencata lascia la riga `applied`/`dismissed` (uno per
  strada);
- la riga non compare fra le card «Sembra fatta»;
- un client che parsa una risposta SENZA `seemsDoneBy` funziona;
- `api:snapshot` se la rotta è pubblica.

### Task 7: il renderer

**File:** la card della proposta nel renderer desktop (Home/Decide e dove
compare), il livello dati (finto e vero), il seme, le locali `it`/`en`.

- Sotto l'intestazione: «Sembra fatta · rilascio <codice>» / «Seems done ·
  release <code>», con il link al rilascio.
- Nessun bottone nuovo.
- Il seme ha una proposta con `seemsDoneBy`.
- Nel giro filtrato: `src/renderer/i18n`, i test della card, `seed.test` e
  `architecture*.test` (vedi le memorie del progetto sul giro filtrato).

**Invariante:** sezione «I rilasci sulle proposte» in `closures.md`. La
frase «Una proposta aperta non diventa mai una card» diventa: «… mai una
card a sé; un rilascio che la risolve lo dice sulla sua card».

---

## Dopo l'unione (orchestratore)

1. Unione dei rami e giro completo dei test con un subagent.
2. Deploy-log e indice del CLAUDE.md.
3. PR e review.
4. Deploy, in quest'ordine:
   - backup;
   - `server` (0262);
   - `worker` senza lavoro vivo;
   - `caddy`.
5. Backfill `--dry` in produzione e lista al maintainer, PRIMA del giro
   notturno delle 02:00. Al suo sì, il giro vero.
