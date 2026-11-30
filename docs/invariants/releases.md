# Rilasci: merge di PR e push diretti (29 nov 2026)

Design: `docs/plans/2026-11-29-rilasci-unici-design.md`. Piano:
`docs/plans/2026-11-29-rilasci-unici-piano.md`. Codice:
`apps/server/src/services/releases.ts` (il merge), `apps/server/src/routes/webhooks.ts`
(il push registrato), `apps/worker/src/releases/pushes.ts` (il push che
diventa rilascio), `apps/worker/src/nightly/release.ts` (la nota). Voce di
deploy: «Un solo posto per i rilasci» in `docs/operations/deploy-log.md`.

Un rilascio è ogni avanzamento del ramo di rilascio (`release_branch ??
default_branch`): il merge di una PR o un push diretto. Le regole qui sotto
sono quelle che, tolte «per semplificare», fanno nascere due rilasci per la
stessa cosa, ne estendono uno su cui qualcuno ha già agito o rompono il
rollback.

- **Il webhook push REGISTRA, il worker DECIDE.** Il ramo push scrive una
  riga in `release_pushes` (unica per `(repository_id, after_sha)`: una
  riconsegna non duplica; una cancellazione del ramo non conta) e nient'altro.
  Il worker la tratta dopo `RELEASE_PUSH_GRACE_MS` (2′), così il webhook
  `merged` della stessa PR — che produce anche quel push — di solito è già
  arrivato.
- **Il push di un merge si ASSORBE, un merge arrivato dopo CONVERTE.** Un push
  il cui `after_sha` è il commit di un rilascio del repository (per prefisso,
  nei due versi) diventa `absorbed`. Se il merge arriva DOPO che il push è
  diventato un rilascio, `recordRelease` lo trova per `merge_sha` (solo
  `origin = 'push'`, la testa O uno qualunque dei suoi push: il push del
  merge può stare dentro un gruppo già avanzato) e lo converte in quello
  della PR: stesso codice, stesse run, stessa nota; i push diretti dello
  stesso gruppo restano in quel rilascio, ora della PR (limite accettato). Una
  PR non si converte mai in un'altra. `recordRelease` prende lo STESSO
  advisory lock del worker (`release-push:<repository>`): merge e push dello
  stesso commit non si incrociano fra il controllo e l'insert.
- **I push si raggruppano ESTENDENDO il rilascio aperto, mai uno su cui
  qualcuno ha già agito.** Aperto = `open_until` (ultimo push + 60′) dopo il
  push, `group_started_at` entro 4 h, nessun «visto in produzione», nessuna
  task di «Fai sistemare a Claude», nessuna nota scritta NÉ in coda (un
  elemento `release` in attesa lo nomina), push non forzato. La fase delle
  note salta comunque un rilascio la cui testa non è più quella accodata.
  Estendere sposta `merge_sha` sulla testa e azzera le run e i loro avvisi
  (la CI che conta è quella della testa); `release.merged` esce solo alla
  nascita. Un merge di PR e un force push chiudono il gruppo aperto.
- **I rilasci consecutivi piastrellano il ramo.** `from_sha` è la testa del
  rilascio precedente del repository (il `before` del primo push, o il primo
  genitore del merge, quando non ce n'è uno): la nota copre
  `from_sha..merge_sha`. Un push perso finisce nel rilascio dopo.
- **`releases.pr_url` non è MAI null.** Per un rilascio da push è il
  confronto delle modifiche sul provider (`changesUrl` in `@stubwise/git`).
  Il server di prima, in un rollback, valida `prUrl` come URL in risposta: un
  null farebbe fallire l'intero elenco.
- **Le note stanno in `release_notes_written`, non più nei Docs.** Una riga
  per rilascio (`release_id`), o STORICO (`release_id` null, `source =
  'nightly_history'`: le pagine `doc_pages` di kind `releases` copiate dalla
  0251, che restano fino a un rilascio successivo). Sola lettura: nessuna
  rotta scrive o cancella una nota. Le letture (`release-history`,
  `release-notes/:id`, ⌘K) filtrano sui progetti visibili; un progetto
  invisibile è 404. La chat le legge come blocco di testo, mai come
  citazione, marcato come dato non fidato. **Una nota segue il progetto
  ATTUALE del suo repository** (`repositories.project_id`, decisione del 29
  nov 2026), nello storico, per id, in ⌘K e nella chat:
  `release_notes_written.project_id` è quello del momento della scrittura e
  nessuna lettura lo usa per i permessi; un repository staccato non mostra
  le sue note a nessuno.
- **Stubwise non fa deploy, nemmeno qui.** Un rilascio da push LEGGE CI e
  produzione come uno da PR; non lancia pipeline né tocca ambienti.
