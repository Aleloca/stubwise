# Un solo posto per i rilasci — design

> 29 nov 2026, 79. Decisione del maintainer (via 46): oggi ci sono due
> «Releases» — le note del giro notturno nei Docs e la coda dei rilasci del
> progetto — e diventano una sola sezione, **Rilasci** nel progetto, per
> TUTTI i progetti. Le scelte **[RU n]** sono in fondo: **decise dal
> maintainer il 29 nov 2026** (§10). I numeri di produzione sono al §9.

## 1. Com'è oggi, misurato nel codice

**Le note del giro notturno** (`apps/worker/src/nightly/release.ts`):

- UNA pagina `doc_pages` di kind `releases` per intervallo e per repository,
  `generation_id` null. Sta nella scheda «Release notes» dello spazio Docs
  (`pages/docs/DocReleases.tsx`) e nel «What's new» della home dei Docs
  (`GET …/docs/highlights`, gamba `latestReleases`).
- Si scrive SOLO per i repository dei progetti con «Docs aggiornati ogni
  notte» (`projects.doc_auto_update`): `planDocsFor` in `orchestrator.ts` esce
  prima dell'`enqueueReleaseItem` se `docsNightly` è spento. I riassunti dei
  commit invece si fanno per TUTTI i repository.
- L'intervallo parte dal `toSha` dell'ultimo elemento `release` della coda,
  altrimenti dal segnalibro dei Docs (invariante «La nota di rilascio ha il
  SUO punto di partenza»).
- È un run di solo testo (`runAgentTextRaw`, `RELEASE_NOTES_MODEL`, default
  `sonnet`, 3 turni) sui `commit_summaries` dell'intervallo, MAI sui diff.
  Gli intervalli di solo rumore non scrivono nessuna pagina.
- Escono `title`, `body`, `significant` e `affectedSlugs`. Gli
  `affectedSlugs` **orientano la pianificazione delle pagine**
  (`plan.ts:397`, candidate `via: "note"`). Dopo la fase 4
  `appendRelatedLinks` scrive nella nota i link alle pagine aggiornate.
- Nella stessa transazione esce l'avviso `docs.release_note`, che rimanda ai
  Docs.
- Nessun embedding: `release.ts` non chiama `embedAndStoreChunks`. Le note
  raggiungono ⌘K e la chat solo dal full-text su `doc_pages.search_tsv`.
  `citable=true` le esclude dalle menzioni «#» di Claude.

**La coda dei rilasci** (area 8, `apps/server/src/services/releases.ts`):

- Un rilascio è un merge di una PR sul ramo di rilascio
  (`release_branch ?? default_branch`). Lo creano due strade idempotenti fra
  loro: il merge da Stubwise e il webhook `merged`.
- Unicità su `(repository_id, pr_number)` e `(repository_id, merge_sha)`. Il
  codice è `<PRJ>-V<n>` (`release_code_seqs`, mai riusato).
- Lo stato si deriva e non si salva: dalle run di CI di `merge_sha`
  (`release_ci_runs`, lette dal poller `apps/worker/src/releases/poller.ts`)
  oppure da «in produzione» (`seen_in_production_at`, `sameCommit` col
  commit dell'agente). «Fai sistemare a Claude» apre `fix_ticket_id`.
- `release_notes` sono le note della PR scritte da una persona
  (`pr_release_notes`), fermate al merge.
- Il ramo push del webhook (`routes/webhooks.ts:280`) accoda solo il recount
  dei report e la build del grafo. `PushWebhookEvent` ha `branch`,
  `beforeSha`, `afterSha` e `commits`, ma **non sa del force push** né di chi
  ha pushato.

Per questo su Audin, che pusha diretto su `main`, la coda è vuota e le note
(277) stanno solo nei Docs.

## 2. Il rilascio nasce anche da un push

### 2.1 Quale push

- Conta solo il ramo di rilascio del repository (la stessa regola del merge).
  Gli altri rami, i tag e le cancellazioni (`afterSha` tutto zeri) si
  ignorano.
- Il ramo push del webhook **registra il push e non decide nulla**: una riga
  in una tabella nuova, `release_pushes`, con queste colonne:
  - `repository_id`, `before_sha`, `after_sha`, `forced`, `pusher_git_name`,
    `received_at`, `state`;
  - `state` vale `pending`, `absorbed` o `released`;
  - unique `(repository_id, after_sha)`, che rende innocue le riconsegne.
- Lo stesso ramo continua a fare il recount e la build del grafo come oggi.
- `PushWebhookEvent` guadagna `forced` (GitHub `forced`, Bitbucket
  `change.forced`) e `pusherName` (GitHub `pusher.name`, Bitbucket
  `actor.display_name`). Entrambi sono opzionali, così un provider che non li
  dà non rompe niente.

### 2.2 Il merge di una PR arriva per la stessa strada

Il merge di una PR produce **due** webhook: `merged` e il push del commit di
merge, con `afterSha = merge_sha`. Arrivano in qualunque ordine. Le regole
sono queste:

1. **Il push aspetta**: il worker tratta una riga `pending` solo dopo
   `RELEASE_PUSH_GRACE_MS` (2 minuti) dal suo arrivo, così il webhook
   `merged` di solito è già passato.
2. Se `after_sha` è il `merge_sha` di un rilascio da PR del repository, la
   riga diventa `absorbed`: quel push È il rilascio della PR, e non se ne
   crea un altro.
3. Se il webhook `merged` arriva DOPO che il push è diventato un rilascio
   (oltre la grazia, o con la grazia saltata da un riavvio), `recordRelease`
   cerca il rilascio esistente anche per `(repository_id, merge_sha)`, oltre
   che per `pr_number`, e lo **converte**:
   - mette `origin = 'pr'`, `pr_number`, `pr_url` e `title` della PR;
   - tiene il codice, le run e la nota;
   - unisce i fatti, esattamente come fa oggi `mergeFacts`.

   Oggi quel caso farebbe `onConflictDoNothing` e poi lancerebbe «release
   conflict without a row»: la ricerca per sha va aggiunta comunque.
4. **Un rilascio da PR chiude sempre il raggruppamento aperto** (§2.3): i
   push diretti che vengono prima restano un rilascio a sé, e la PR è il suo.

### 2.3 Il raggruppamento: si estende il rilascio aperto, non si aspetta

Un rilascio da push nasce **subito**, al primo push trattato. Così CI e
«in produzione?» si vedono dal primo minuto. I push successivi lo
**estendono** finché resta aperto, invece di crearne altri. «Aperto» vuol
dire che valgono tutte queste condizioni:

- l'ultimo push è arrivato da meno di **60 minuti** (`RELEASE_GROUP_QUIET_MS`);
- il primo push è arrivato da meno di **4 ore** (`RELEASE_GROUP_MAX_MS`):
  una giornata di push continui fa al più un rilascio ogni 4 ore, non uno
  solo che non si chiude mai;
- nessun rilascio da PR è nato nel frattempo sullo stesso repository (§2.2,
  regola 4);
- il rilascio non è stato visto in produzione, non ha una task di «Fai
  sistemare a Claude» e la sua nota non è ancora scritta: si estende solo
  qualcosa su cui nessuno ha ancora agito;
- il push non è un force push (§2.4).

Estendere un rilascio fa queste cose:

- sposta `merge_sha` sul nuovo `after_sha`: la colonna resta «il commit del
  rilascio», e l'indice unico continua a valere;
- cancella le `release_ci_runs` e azzera `runs_settled_at`,
  `ci_unreadable_at`, `failed_notified_at` e `succeeded_notified_at`: la CI
  che conta è quella della testa;
- aggiorna il `title` (§2.5).

Il caso utile è questo: un push rompe la CI, il push successivo la ripara,
e il rilascio passa da *failed* a *succeeded* senza che ne nascano due.
L'avviso `release.failed`, già partito per la testa vecchia, non si ritira:
è un fatto vero del momento in cui è partito.

`release.merged` esce **una volta, alla nascita**, come oggi. Le estensioni
non avvisano.

Pausa di 60 minuti e tetto di 4 ore: decisi (**[RU 1]**). Con quella pausa
Q3 dà al più ~2,2 raffiche al giorno per repository (Stubwise), quindi
pochi rilasci al giorno anche dove si pusha di continuo.

### 2.4 Force push

Un force push sul ramo di rilascio:

- **chiude** il rilascio aperto e ne apre uno nuovo;
- il rilascio nuovo porta `rewritten = true`, e la nota lo dice in modo
  deterministico: «History rewritten: some earlier commits are no longer on
  the branch».

I commit della nota si calcolano dal mirror come `from_sha..merge_sha`
(§3.2), e `git log A..B` funziona anche quando A non è un antenato di B. Se
A non è più nel mirror vale il ripiego che c'è già
(`listDefaultBranchCommitsSince`): gli ultimi N giorni, con una riga nel log.
Un rilascio già esistente non si riscrive: resta com'era, con i commit che
aveva.

### 2.5 Titolo e autore

- **Titolo**: l'oggetto dell'ultimo commit non di rumore, e «+N commit» se ce
  ne sono altri. Si aggiorna a ogni estensione e viene sostituito dal titolo
  della nota quando la nota è scritta. Per una PR resta il titolo della PR,
  come oggi.
- **Autore**: `merged_git_name` = chi ha pushato. `merged_by` resta null,
  salvo che quel nome git sia collegato a una persona.

### 2.6 CI, «in produzione?», correzione

Funzionano tutti come per le PR, senza codice nuovo nel poller: lavorano su
`merge_sha`, che per un rilascio da push è la testa.

- «Fai sistemare a Claude» apre la task come oggi, e da lì il rilascio non
  si estende più.
- «Request changes» resta solo sulle PR: un push diretto non ha una PR da
  correggere. La guida lo dirà.

## 3. Il modello dati

### 3.1 `releases`: colonne nuove, nessuna tolta

| Colonna | Tipo | Perché |
| --- | --- | --- |
| `origin` | `text`, `'pr'` \| `'push'`, default `'pr'`, CHECK | da dove è nato |
| `from_sha` | `text` null | il commit da cui parte (§3.2) |
| `open_until` | `timestamptz` null | fine del raggruppamento; null = chiuso. Per un rilascio da PR è sempre null |
| `group_started_at` | `timestamptz` null | il tetto delle 4 ore |
| `rewritten` | `boolean`, default false | nato da un force push |

`pr_url` **resta NOT NULL**. Per un rilascio da push contiene il link al
confronto sul provider: GitHub `…/compare/<from>...<to>`, Bitbucket
il suo confronto fra due commit (formato da verificare nel piano), oppure il link del commit quando
`from_sha` è null. Ha due vantaggi:

- è un link utile («vedi le modifiche»);
- tiene sicuro il **rollback**: il server vecchio valida `prUrl: z.url()`
  in risposta, e un null farebbe fallire l'intera lista.

`release_notes`, le note della PR scritte da una persona, resta com'è.

### 3.2 Da dove parte un rilascio

`from_sha` è la testa del rilascio precedente dello stesso repository.
Quando non c'è un rilascio precedente vale `before_sha` del primo push del
gruppo, oppure, per una PR, il primo genitore del merge.

Siccome da qui in avanti ogni avanzamento del ramo di rilascio diventa un
rilascio, i rilasci consecutivi **piastrellano** la storia del ramo. Un push
perso (webhook giù) finisce nel rilascio successivo, che è proprio il
comportamento giusto. Lo stesso `from_sha..merge_sha` vale per PR e push, e
per ogni tipo di merge: squash, merge commit, rebase.

### 3.3 Le note: una tabella `release_notes_written`, per rilasci e storico

Una tabella sola per la nota di un rilascio e per lo storico — **[RU 2]**.
Si chiama `release_notes_written` per non confondersi con la colonna
`releases.release_notes` (le note della PR).

| Colonna | Tipo | Note |
| --- | --- | --- |
| `id` | `uuid` | PK |
| `project_id`, `repository_id` | `uuid` | CASCADE |
| `release_id` | `uuid` null, unique | null = **storico** (dalle `doc_pages`) |
| `title`, `body` | `text` | |
| `significant` | `boolean` | come oggi |
| `from_sha`, `to_sha` | `text` null | l'intervallo coperto |
| `commits` | `text[]` | gli sha che la nota ha visto: servono al giro per gli `affectedSlugs` (§4) |
| `links` | `jsonb` null | le pagine dei Docs toccate (`appendRelatedLinks`) |
| `source` | `text` CHECK | `'release'` \| `'nightly_history'` |
| `written_at` | `timestamptz` | per lo storico è il `created_at` della pagina |
| `legacy_doc_page_id` | `uuid` null, unique | la pagina da cui viene, per idempotenza e rollback |
| `search_tsv` | `tsvector` generata | `to_tsvector('english', title ‖ ' ' ‖ body)`, GIN, come `doc_pages` |

Perché una tabella e non colonne su `releases`:

- lo storico non ha un rilascio, e `releases.pr_url`, `merge_sha` e il
  codice sono obbligatori: inventarli per 277 note di Audin sarebbe falso;
- ricerca e chat leggono una sorgente sola.

### 3.4 Lo storico: migrare le `doc_pages`, non cambiare loro kind

Una migrazione SQL copia ogni `doc_pages` con `kind = 'releases'` di **ogni**
repository in `release_notes_written`:

- `source = 'nightly_history'`, `release_id` null;
- `title`, `body`, `significant` e `links` così come sono;
- `written_at = created_at`;
- `legacy_doc_page_id = id`;
- `from_sha`, `to_sha` e `commits` presi dall'elemento `nightly_items` con
  `phase = 'release'` e `payload->>'pageId' = id`, quando c'è (le note più
  vecchie del giro non ce l'hanno: restano null);
- `ON CONFLICT (legacy_doc_page_id) DO NOTHING`.

**Le `doc_pages` restano dove sono in questo rilascio**: le si nasconde con i
filtri (§6). Le si cancella in un rilascio successivo, quando il rollback non
serve più. Cambiare il loro kind, invece di copiarle, terrebbe lo storico
dentro una tabella dei Docs che le nuove letture dovrebbero filtrare per
sempre, e non darebbe a ricerca e chat una sorgente sola.

Lo storico è in sola lettura: nessuna rotta lo scrive o lo cancella.

## 4. Il giro notturno

Cosa cambia in `apps/worker/src/nightly/` e in `docs/invariants/nightly.md`:

- **La fase `release` scrive le note dei RILASCI.**
  - Per ogni repository raccoglie i rilasci chiusi senza nota, cioè con `open_until` passato o
    null e senza riga in `release_notes_written`.
  - Ne accoda UN elemento per repository e notte: chiave
    `notes:<id1>,<id2>,…`, payload `{ releases: [{ id, fromSha, toSha,
    commits }] }`. I commit sono `from_sha..merge_sha` dal mirror, dentro il
    serializer, `--no-merges`.
  - **Un run solo per repository e notte** scrive tutte le note di quei
    rilasci, una sezione per rilascio fra marcatori (`parseReleaseNotes`
    diventa `parseReleaseNotesBatch`). È lo stesso numero di run di oggi
    sui progetti col giro acceso.
  - **Dove «Docs aggiornati ogni notte» è spento** (**[RU 3]**: oggi è
    acceso su tutti, ma si può spegnere) la nota è **semplice, a zero
    token**: titolo dall'ultimo commit, elenco degli oggetti dei commit non
    di rumore. Si scrive lo stesso nella fase `release` della notte, senza
    run, con `significant = true` se c'è almeno un commit non di rumore.
  - Un rilascio di solo rumore riceve una nota deterministica, senza
    modello: «Maintenance only: dependencies, docs, build files».
- **Il segnalibro della nota sparisce.** La regola «La nota di rilascio ha il
  SUO punto di partenza» diventa «La nota di un rilascio copre
  `from_sha..merge_sha` del suo rilascio, scritta una volta». Una nota
  fallita si riprova la notte dopo sugli stessi rilasci. Una nota scritta non
  si riscrive: un rilascio con nota non si estende più (§2.3).
- **Il segnalibro dei Docs non cambia.** Restava già indipendente dalla nota,
  e continua così.
- **`affectedSlugs` restano nel contratto della nota.** `planPages` li legge
  dalle `release_notes_written` scritte stanotte i cui `commits` intersecano
  `plan.commits`, invece che dagli elementi `release`. `appendRelatedLinks`
  scrive i `links` nella nota, non nella pagina.
- **La regola del rumore non cambia** (`noise.ts`, lista dichiarata). Si
  applica ai commit di un rilascio come oggi a quelli di un intervallo.
- **L'allarme del piano** (`NIGHTLY_ALERT_RUNS`) conta UN run di note per
  repository, come oggi.
- **Nessuna pagina `releases` nuova**: `release.ts` non inserisce più in
  `doc_pages`, e un test lo fissa.
- **L'avviso `docs.release_note` non esce più**, perché la nascita del
  rilascio ha già `release.merged`. Il valore resta nell'enum
  (`notification_kind`), così le card vecchie in inbox continuano a
  funzionare, e la riga del catalogo degli avvisi si nasconde — **[RU 4]**.
- **Il daily report non cambia.**

La voce in `docs/invariants/nightly.md` si riscrive su queste regole. In
`CLAUDE.md` (sezione «Architettura runtime») cambia la frase sulle note di
rilascio: la patch la passo a 46.

## 5. Ricerca e chat

- **⌘K.**
  - `GET /api/releases/search` cerca anche in `release_notes_written` (FTS
    su `search_tsv`, filtrato nella WHERE sui progetti visibili, come le
    altre letture).
  - Un risultato porta al rilascio, oppure alla nota dello storico.
  - La gamba full-text dei Docs (`search.ts:270`) esclude `kind = 'releases'`:
    lo stesso contenuto non compare due volte.
- **Chat (RAG).**
  - Oggi le note entrano nel RAG solo dalla gamba full-text di
    `docs-retrieval.ts` su `doc_pages`. Restano raggiungibili con una gamba
    full-text su `release_notes_written` in `retrieveChunksForProject` e
    `retrieveChunksAll`, gli estratti che la chat del progetto usa, filtrata
    per progetto visibile. È parità con oggi.
  - Dalla stessa gamba `doc_pages` si toglie `kind = 'releases'`.
  - Gli embedding si possono aggiungere (bge-m3 locale, nessun token
    dell'abbonamento) — **[RU 5]**.
- Il widget del customer service resta fuori: già oggi filtra per `kinds`.

## 6. La nuova app e la guida

**Rilasci** (`pages/releases/`):

- La lista dei rilasci mostra anche quelli da push: un segno «Direct push»
  al posto del numero della PR, chi ha pushato, «+N commit».
- Il dettaglio di un rilascio mostra:
  - la **nota**: titolo, testo e «Pages touched» dai `links`, che finalmente
    non è più `[]`;
  - le note della PR, quando ci sono, sopra la nota — **[RU 6]**;
  - per un push, «See the changes» (`pr_url`, il confronto) e
    «History rewritten» quando serve;
  - «Note coming tonight» finché la nota non c'è.
- **Storico**: una vista nuova, `?view=history` in `RELEASES_VIEWS`. Ha
  l'elenco per data, il filtro per repository, la ricerca, «Significant
  only» e il dettaglio della nota in sola lettura. La nota di un rilascio
  vero sta nel rilascio, non nello storico.
  - Il link è `#/p/AUD/releases?view=history&note=<id>`.
  - `app-links` guadagna il target `releaseNote`.
- **Docs**:
  - via la scheda «Release notes» (`docReleasesRoute`, `DocReleases.tsx`);
  - via il «What's new» della home dei Docs (gamba `latestReleases`);
  - via le note dall'albero (`releasesOf` in `backend/real/docs.ts`);
  - il vecchio indirizzo `…/docs/<repo>/releases` rimanda allo storico del
    progetto;
  - lo slug `releases` resta riservato.
  - Le etichette che ricordano le note cambiano: `docs.space.releases`,
    `docs.releases.*` e `docs.home.noReleases` si tolgono; la descrizione di
    «Docs aggiornati ogni notte» non dice più «e la nota di rilascio».
- **Claude nell'app**: `read_release` restituisce anche la nota. Le menzioni
  «#» restano senza note, come oggi.
- **Home**: il blocco Rilasci conta anche i rilasci da push.
- **Guida**: `app/releases.md` spiega push, raggruppamento, nota e storico;
  `app/docs.md` perde la nota di rilascio e rimanda a Rilasci.
- La SPA vecchia non c'è più, e l'app mobile verrà rifatta: niente da
  proteggere lì.

## 7. MCP (parità)

Le azioni generiche si derivano da `config.mcp` delle rotte, quindi basta
dichiarare:

- `releases.list`, `releases.get` e `releases.search` portano i campi nuovi:
  `origin`, `fromSha`, `rewritten` e la `note`;
- una rotta nuova, `GET /api/projects/:projectId/release-history` (con
  `?q=`), più `GET /api/release-notes/:id`, con `config.mcp`
  `releases.history` e `releases.historyNote` (effect `read`);
- `read_doc_page` su uno slug di una nota vecchia continua a funzionare
  finché le `doc_pages` esistono. Dopo la loro cancellazione risponde 404,
  come una pagina che non c'è.

Nessun tool curato in più: oggi non ce n'è uno per la coda, e la ricerca
delle azioni basta. Tutti i campi nuovi nelle risposte sono opzionali o
nullable (regola dei campi additivi).

## 8. Rilascio e rollback

**Ordine**:

1. migrazione: tabelle `release_pushes` e `release_notes_written`, colonne
   su `releases`, copia dello storico;
2. **server** (webhook, rotte, ricerca) e controllo che sia healthy;
3. **worker** (pushes → rilasci, nuova fase `release`), solo senza giro
   notturno in corso e senza generazioni Docs vive (le regole di sempre);
4. **caddy** (app e guida).

Il primo giro dopo il deploy:

- ripartono le note per tutti i repository con rilasci;
- i repository senza rilasci ancora non ne scrivono;
- il giro non scrive più pagine `releases`.

**Rollback**: server, worker e caddy scendono insieme.

- **Schema**: è solo additivo. Il server vecchio ignora colonne e tabelle
  nuove.
- **Righe `releases` con `origin = 'push'`**: il server vecchio le mostra
  come rilasci con un link al confronto al posto della PR. Le legge senza
  errori, perché `pr_url` non è mai null (§3.1) e `pr_number` era già
  nullable. Il poller vecchio continua su `merge_sha`.
- **Note**: il worker vecchio ricomincia a scrivere pagine `releases` dal
  `toSha` dell'ultimo elemento `release`. Quell'elemento ha il payload
  nuovo (`releases: […]`, senza `toSha`), quindi ripartirebbe dal
  segnalibro e rifarebbe le note di giorni già coperti. Per questo il payload
  nuovo **tiene anche `toSha`**: la testa più recente dei rilasci annotati.
- **Docs**: le `doc_pages` storiche ci sono ancora, quindi la scheda vecchia
  torna piena. Le note scritte dopo il deploy stanno solo in
  `release_notes_written` e non compaiono nei Docs: limite accettato del
  rollback.
- **Nessun `notification_kind` nuovo**: il rollback è sicuro anche per
  `/api/inbox`.

La cancellazione delle `doc_pages` di kind `releases` è un rilascio a parte,
con la sua voce in `docs/operations/deploy-log.md`, quando nessuno pensa più
di tornare indietro. Lì si fa anche il backup.

## 9. I numeri: query di sola lettura per la produzione

**Q1, le note per progetto e repository**:

```sql
select p.code, r.name as repository, count(*) as notes,
       min(d.created_at)::date as first, max(d.created_at)::date as last,
       count(*) filter (where d.significant) as significant
from doc_pages d
join repositories r on r.id = d.repository_id
join projects p on p.id = r.project_id
where d.kind = 'releases'
group by p.code, r.name
order by p.code, r.name;
```

**Q2, quante note hanno l'intervallo nella coda** (le altre arrivano nello
storico senza `from_sha`/`to_sha`):

```sql
select count(*) as notes,
       count(n.id) as with_interval
from doc_pages d
left join nightly_items n
  on n.phase = 'release' and n.payload->>'pageId' = d.id::text
where d.kind = 'releases';
```

**Q3, per tarare la finestra**: quante «raffiche» di commit sul ramo di
default per repository e giorno negli ultimi 30 giorni, con pause di 30 o
di 60 minuti. È un'approssimazione, perché `committed_at` non è l'ora del
push.

```sql
with c as (
  select repository_id, committed_at,
         committed_at - lag(committed_at) over (partition by repository_id order by committed_at) as gap
  from commit_summaries
  where on_default_branch and committed_at > now() - interval '30 days'
)
select p.code, r.name as repository,
       count(*) as commits,
       count(*) filter (where gap is null or gap > interval '30 minutes') as bursts_30m,
       count(*) filter (where gap is null or gap > interval '60 minutes') as bursts_60m,
       round(count(*) filter (where gap is null or gap > interval '30 minutes') / 30.0, 1) as per_day_30m
from c
join repositories r on r.id = c.repository_id
join projects p on p.id = r.project_id
group by p.code, r.name
order by per_day_30m desc;
```

**Q4, i rilasci di oggi e il ramo di rilascio** (chi ha già la coda e chi
no):

```sql
select p.code, r.name as repository, coalesce(r.release_branch, r.default_branch) as release_branch,
       p.doc_auto_update as docs_nightly, count(rel.id) as releases
from repositories r
join projects p on p.id = r.project_id
left join releases rel on rel.repository_id = r.id
group by p.code, r.name, r.release_branch, r.default_branch, p.doc_auto_update
order by p.code, r.name;
```

### I numeri (29 nov 2026, lanciati da 46 in produzione)

- **Q1**: **719 note su 16 repository** — Audin 277, Stubwise 116, Golli 94,
  Trion Webapp 86, Trion Mobile API 39, Carelli 26, Hurbanfeed 21 + 23,
  Panestetic 3 + 9 + 5, Packstation 4 + 3, Farmakom 3, Payphone 1. Tutte
  diventano storico della sezione Rilasci del loro progetto.
- **Q2**: solo **126** hanno l'intervallo nella coda (`nightly_items`); le
  altre 593 arrivano nello storico con `from_sha`/`to_sha`/`commits` null.
  Non è un problema: lo storico si legge per data, e gli `affectedSlugs` del
  giro leggono solo note nuove.
- **Q3**: raffiche al giorno con pausa di 60 minuti — Stubwise ~2,2, Trion
  Webapp ~1,8, Audin ~1,7, gli altri sotto 1,3.
- **Q4**: rilasci già nella coda solo su Stubwise (38), Meeting Hub Admin AI
  (3) e Brevia Hydrogen (4); tutti gli altri 0. Il primo rilascio da push di
  un repository senza rilasci parte dal `before_sha` del suo primo push
  (§3.2): niente ricostruzione all'indietro.

## 10. Le scelte di prodotto (decise il 29 nov 2026)

Decisioni del maintainer: **RU 1 = pausa di 60 minuti**, tetto di 4 ore;
**RU 3 = nota del modello dove i Docs notturni sono accesi (oggi tutti),
nota semplice a zero token dove sono spenti**; RU 2, 4, 5, 6, 7, 8 come
consigliato qui sotto. Il testo che segue è la proposta originale.


- **[RU 1] La finestra del raggruppamento.** Consiglio 30 minuti di quiete e
  un tetto di 4 ore, da rivedere con Q3. Se Q3 dice più di 6 raffiche al
  giorno con 30 minuti, si passa a 60. La finestra è un valore d'istanza per
  tutti, non un'impostazione per progetto, finché non serve.
- **[RU 2] Una tabella per le note, comune a rilasci e storico**, invece di
  colonne su `releases` e delle `doc_pages` tenute con un altro kind.
  Consiglio la tabella: lo storico non ha un rilascio vero, e ricerca e chat
  leggono una sorgente sola.
- **[RU 3] Note per tutti i progetti, anche senza «Docs aggiornati ogni
  notte».** Oggi le note si scrivono solo dove il giro dei Docs è acceso;
  se i rilasci valgono ovunque, una nota per rilascio ovunque costa UN run di
  solo testo (Sonnet, dai riassunti) per repository e notte con rilasci, in
  più rispetto a oggi per i progetti col giro spento. Il costo per commit non
  cambia: i riassunti si fanno già per tutti. Le alternative:
  - (a) nota con modello ovunque, un run per repository e notte — **consiglio
    questa**, così la sezione Rilasci è uguale in ogni progetto;
  - (b) nota deterministica (elenco degli oggetti dei commit, zero token)
    dove il giro dei Docs è spento.
- **[RU 4] L'avviso `docs.release_note`.** Consiglio di non mandarlo più:
  il rilascio ha già `release.merged` alla nascita, e una seconda card per
  la nota di notte sarebbe rumore. Se lo si vuole tenere, va ridefinito come
  «la nota del rilascio X è pronta» e rimanda al rilascio.
- **[RU 5] Gli embedding delle note.** Consiglio di non farli in questo
  lavoro: oggi non ci sono, la parità è il full-text. Si aggiungono dopo,
  se la chat non trova le note.
- **[RU 6] Note della PR e nota scritta dai riassunti, insieme.** Quando una
  PR ha le sue note scritte da una persona, consiglio di mostrare prima
  quelle e sotto la nota generata, senza saltarla. Costa una sezione in più
  nel run della notte, e tiene uguali tutti i rilasci.
- **[RU 7] Un rilascio di solo rumore** (dipendenze, docs, build). Consiglio
  di farlo nascere comunque, perché CI e produzione contano anche lì, con la
  nota deterministica «Maintenance only» e senza modello. L'alternativa è
  non creare un rilascio, ma un push che rompe la CI di produzione
  sparirebbe dalla sezione.
- **[RU 8] Cosa chiude un rilascio aperto oltre al tempo.** Consiglio:
  - un rilascio da PR sullo stesso repository;
  - un force push;
  - «visto in produzione»;
  - una task di «Fai sistemare a Claude»;
  - la nota scritta.

  Togliere «visto in produzione» farebbe crescere un rilascio già in
  produzione con commit che in produzione non ci sono ancora.
