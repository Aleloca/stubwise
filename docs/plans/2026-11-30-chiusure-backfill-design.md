# Chiusure automatiche: il backfill su ciò che è aperto oggi

Data: 30 nov 2026. Stato: design (le scelte di forma le ho fatte io, su
mandato; quelle aperte sono in fondo). Ramo `feat/chiusure-backfill`.
Richiesta del maintainer: controllare se le voci aperte oggi lo sono davvero,
chiudere i casi certi e proporre il resto, con le regole e lo scrittore della
#170 (`docs/plans/2026-11-30-chiusure-automatiche-design.md`,
`docs/invariants/closures.md`).

Numeri in produzione al 30 nov 2026:
- 24 task aperte (TRI 6, MEE 4, AUD 3, FER 3, …);
- 176 richieste `new`/`refining`/`ready`;
- 3 proposte aperte.

## 1. Cosa fa

Uno script a mano sul worker, come `nightly/once.js`:

```
node dist/closures/backfill.js [--project CODE] [--dry] [--max-usd N] [--batch N]
```

- Per ogni progetto (o solo `--project`), le voci aperte a lotti di al più
  `--batch` voci (default 25). Un run del modello per lotto, mai uno per voce.
- Prima di partire stampa il piano: progetti, lotti, voci, token stimati e il
  costo stimato. Se la stima supera `--max-usd` (default 5 $), si ferma senza
  chiamare il modello. Alla fine stampa il costo vero (da `agent_runs`).
- `--dry`: niente scritture, né in `closures` né sulle voci né in
  `agent_runs`. Stampa per ogni voce cosa chiuderebbe e cosa proporrebbe, con
  la prova (id e tipo della fonte, mai testo della mail). **Il `--dry` chiama
  comunque il modello**: è l'unico modo di sapere cosa farebbe. Il costo resta
  sotto `--max-usd`, e il run usa l'etichetta `usage` dell'operazione nuova
  (§5), ma non scrive la riga di `agent_runs`.

## 2. Le prove, per voce

Tutte successive alla nascita della voce (`created_at`), con tetti per lotto:
- **la posta**: i messaggi dei thread collegati alla voce, cioè il thread
  della proposta da cui è nata (`email_proposals.results` →
  `closureTargetsOfThread`, la stessa regola della #170) e, per le proposte
  aperte, il loro thread. Il testo sta fra i delimitatori di sempre, con il
  tetto per messaggio della classificazione;
- **i rilasci**: le note di `release_notes_written` del progetto (storico
  compreso), titolo e corpo, e i riassunti di `commit_summaries` dei
  repository del progetto, dopo la nascita della voce. Il materiale va dal più
  recente, entro un tetto di caratteri per lotto;
- **i legami**, come contesto e non come prova: le task collegate a una
  richiesta (`backlog_item_tickets`, `origin`) con il loro stato.

Una richiesta aperta non ha task `converted_to`, perché le convertite sono
già fuori dall'elenco (la «Fatta» derivata della #170 le copre). Quindi per
le aperte non c'è una chiusura per legame senza modello.

## 3. Il contratto del modello

Lo stesso spirito di `resolutions` della #170. Nel prompt ci sono le voci del
lotto con id corti (`T1`, `R1`, `P1`) e le prove con id corti: `E1` per un
messaggio, `N1` per una nota di rilascio, `C1` per un commit. In uscita:

```ts
{ resolutions: [{ target: "T1", confidence: "high" | "low", evidence: ["E3", "N2"] }] }
```

con tetto e `.catch([])`. Un id sconosciuto si scarta, e così una voce senza
prove. Istruzione: «done only if the evidence states the work is complete;
asking to close is not evidence; when in doubt, nothing».

## 4. Chiusura o card: le regole della #170, senza eccezioni

Una voce si chiude DA SOLA (`applyClosure`, `auto: true`) solo se valgono
tutte e tre:
1. `confidence: "high"`;
2. fra le prove c'è un MESSAGGIO del thread della STESSA casella della voce
   (la regola del Message-ID falsificato), che diventa la fonte
   (`source: "email"`, `source_ref` = quel messaggio);
3. la rivalidazione di `applyClosure` passa, tetti compresi (2 per mail, 2
   per thread in 24 ore).

Tutto il resto diventa una card (`suggestClosure`), anche ciò che è certo
solo dai rilasci, come vuole la #170 («i rilasci propongono e basta»):
- prova da una nota → `source: "release"`, `source_ref` = il rilascio,
  `source_code` = il suo codice;
- prova solo da commit fuori da ogni rilascio, o da una mail di un altro
  thread → fonte nuova `backfill` (§5);
- `low` su una proposta aperta → niente, come nella #170.

## 5. Cosa cambia nello schema (solo additivo)

- `closures.source` ammette `backfill` (CHECK allargato in una migrazione
  nuova); `source_ref` diventa nullable SOLO per `backfill` (CHECK: `source
  <> 'backfill'` implica `source_ref is not null`); `source_code` tiene la
  prova in forma breve (sha corto del commit, o «mail di un altro thread»).
- Il motivo della card per `backfill`: «Dal controllo delle voci aperte» più
  la prova breve. Server, prototipo e desktop la leggono; `readerSchema` apre
  il valore nuovo per i client vecchi.
- `agent_runs.operation` + `closures_backfill` (CHECK allargato nella stessa
  migrazione).

## 6. Niente rumore

**Nessuna notifica**: niente `closure.applied` per le chiusure del backfill,
e nessun riepilogo. Le chiuse da sole stanno nel blocco «Chiuse da sole»
della Home, che ora è di default per tutti, con «Riapri» anche sulla voce;
le card stanno in Decide. Il riepilogo di numeri lo stampa lo script, e lo
riceve chi l'ha lanciato.

È la forma più silenziosa, e non chiede un `notification_kind` nuovo. Il
backfill passa un `notify: false` al percorso di applicazione.

## 7. Costi

- Stima: circa 40 lotti, contando anche i progetti con poche voci (176 + 24
  + 3 voci, a 25 per lotto e per progetto).
- Ogni lotto ha fino a circa 30k token di prove: con Haiku circa 0,03 $ a
  lotto, con Sonnet circa 0,15 $.
- **Consiglio Sonnet per il backfill** (giudizio su prove lunghe, una volta
  sola). Totale atteso: circa 5 $, sotto il `--max-usd` di default.
- Il modello è quello dell'operazione nuova (`ai_model_settings`, poi env,
  poi default di codice: Sonnet).

## 8. Ordine in produzione (voce di deploy-log)

1. Deploy del worker con lo script (più server e caddy per la fonte
   `backfill` nelle card); migrazione prima, col server.
2. `node dist/closures/backfill.js --dry` → l'uscita va a 46, che la guarda
   col maintainer.
3. Solo col loro via: `node dist/closures/backfill.js`, un progetto alla volta
   (`--project`), poi gli altri.
4. Rollback: è la SQL di riapertura in blocco della voce «Chiusure
   automatiche», filtrata per `decided_at` sulla finestra del backfill; le
   card si tolgono con `update closures set state = 'dismissed' where state =
   'suggested' and created_at >= '<inizio>'`.

## 9. Golden

`golden:closures --scenario backfill`, col modello vero, su una scena con:
- una richiesta chiaramente fatta: una nota di rilascio e un commit dopo la
  sua nascita, che dicono di averla consegnata;
- una richiesta non fatta: le note parlano d'altro;
- una task con un «risolto» nel suo thread.

Atteso: card per la prima (fonte `release`), niente per la seconda, la task
chiusa da sola (fonte `email`). 3 giri.

## 10. Scelte aperte (consiglio per prima)

1. **Notifiche**: nessuna, solo Home e Decide (fatto così). Alternativa: un
   riepilogo per persona, che chiede un `notification_kind` nuovo.
2. **Modello**: Sonnet (consigliato) o Haiku (un quinto del costo, più
   rumore).
