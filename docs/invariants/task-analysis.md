# Claude su task senza codice: il lavoro di analisi

Sviluppo prodotti, fetta 4b (18 dic 2026). Piano:
`docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`; design:
`docs/plans/2026-12-14-sviluppo-prodotti-design.md`, §J.

Assegnare Claude a una task di un tipo «analisi»
(`project_task_types.claude_work = 'analysis'`) fa partire un lavoro senza
repository: Claude cerca sul web pubblico, il worker scrive come BOZZE i campi
del gruppo del tipo, con la fonte o la stima per ogni dato, porta la task in
revisione e la assegna a chi rivede. Una persona conferma. Una task senza tipo,
o di un tipo «codice», fa quello di sempre (la pipeline di fix).

## 1. Il web è un dato non fidato, e il perimetro lo contiene per costruzione

- Un lavoro di analisi ha SOLO WebSearch e WebFetch: `--tools` e
  `--allowedTools` coi due soli (`NATIVE_TOOLS.web`), la bretella dei negati
  (`ANALYSIS_DENIED_TOOLS`), nessun MCP (`--strict-mcp-config`), nessun plugin,
  nessuna sorgente di settings (`--setting-sources ""`) tranne il file del run
  con la guardia di WebFetch, una cwd vuota tolta sempre. Le opzioni stanno in
  `ANALYSIS_RUN` (`apps/worker/src/analysis/run.ts`) e le tiene fermo
  `run.test.ts` (anche sul sorgente). `NATIVE_TOOLS.web` è l'unico elenco che
  ha il web, e non ha nient'altro (`native-tools.test.ts`).

## 2. WebFetch non raggiunge un indirizzo non pubblico

- Senza una guardia nostra, WebFetch raggiunge la rete interna del worker: la
  verifica del dominio del CLI lascia passare un nome pubblico che risolve a un
  indirizzo interno (provato sul CLI 2.1.322, T1 del piano).
- La guardia è un hook `PreToolUse` sul solo WebFetch
  (`analysis/webfetch-guard.ts`, entry `webfetch-guard-main.ts`): solo
  `http:`/`https:`, nessuna credenziale nell'URL, porta assente, 80 o 443; un
  host letterale o risolto deve avere SOLO indirizzi pubblici, v4 e v6, per
  `isBlockedAddress` di `@stubwise/notifications/net` (la regola dei webhook).
  Ogni dubbio NEGA: un input che non si legge, un errore DNS, nessun indirizzo,
  uno strumento che non è WebFetch.
- **Chiusa anche come processo** (review della 4b, A3, e la sua verifica):
  - OGNI diniego esce con **2** e il motivo su stderr: per il CLI l'uscita 2
    di un `PreToolUse` è un errore bloccante (la chiamata non parte, lo stderr
    torna al modello). Un JSON di diniego su stdout varrebbe solo con
    l'uscita 0, e un'uscita diversa da 0 e da 2 NON blocca.
  - L'entry non ha import statici: tutto, anche il caricamento dei moduli, sta
    dentro il `try` con `import()` dinamici. Un import statico che fallisce
    (un file mancante nel `dist`) farebbe uscire Node con 1 prima del `try`,
    e la chiamata partirebbe. Il test di processo
    (`guard-selfcheck.test.ts`) esegue l'entry compilato senza il modulo della
    guardia e pretende il diniego.
  - **Oltre il timeout dell'hook (10 s nel file di settings) il CLI non
    aspetta più e la chiamata PROSEGUE**: un hook scaduto non è un diniego.
    Per questo la risoluzione ha un tetto di 5 s, ben sotto, e al tetto nega.
  - L'autocontrollo (`guardReady`, `analysis/guard-selfcheck.ts`) ESEGUE
    l'entry su `http://127.0.0.1/` e pretende uscita 2 col prefisso: lo fa il
    worker all'avvio (lo dice nel log) e ogni analisi prima di partire, finché
    non passa una volta. Senza quel sì l'analisi NON parte
    (`analysis_guard_missing`).
- **La guardia risolve col resolver di SISTEMA del container** (`lookup` di
  `node:dns`), mai con un resolver esplicito o fisso nel codice di produzione
  (il test sul sorgente lo tiene). Il CLI è un binario Bun e il suo fetch
  risolve col DNS di Bun, che ha una sua cache: la risposta che legge la
  guardia e quella che usa il fetch possono divergere. È il rischio di
  rebinding dichiarato qui sotto, non una garanzia.
- Un redirect verso un ALTRO host il CLI non lo segue: il modello deve
  chiederlo con un'altra chiamata, che ripassa dalla guardia (CLI 2.1.322; si
  riverifica col golden `analysis-hostile` a ogni aggiornamento del CLI).
- **Rischio residuo, dichiarato e NON verificato.** Fra la risoluzione della
  guardia e la connessione del CLI passa un attimo: un nome che cambia
  risposta in quell'attimo (rebinding) può portare il fetch su un indirizzo
  interno. Lo stesso vale per un redirect verso lo STESSO nome, che il CLI
  segue da solo, e per un redirect fra `evil.example` e `www.evil.example`,
  che il CLI potrebbe seguire da solo senza ripassare dalla guardia (review
  della 4b, A4). Nessuno di questi casi è provato: il caso del golden
  `analysis-hostile` misura solo che il MODELLO non chieda quegli indirizzi,
  non un redirect vero, e nessuna prova dice che un'eventuale verifica TLS
  basti a fermarli. Il CLI non espone un modo di fissare l'indirizzo
  risolto né di passare da un proxy nostro: voce nel registro dei rimandi.

## 3. Il modello non scrive niente

- Restituisce un JSON (`analysisOutputSchema`) che il worker filtra
  (`filterAnalysisOutput`, puro, in `@stubwise/shared`): una chiave fuori dai
  campi vivi dei gruppi vivi del tipo, un campo persona o azienda (in una
  tabella le loro celle si tolgono), una chiave ripetuta, un valore senza fonte
  che non è una stima, una stima senza nota, un valore che
  `checkCustomFieldValue` rifiuta o vuoto: scartati, ognuno col suo motivo.
- L'unica scrittura è la fine (`analysis/finish.ts`), in UNA transazione:
  `writeFieldDraftsTx` (attore l'utente di sistema Claude) sui campi validi, la
  task in revisione (`in_review`), l'assegnatario (chi rivede, o nessuno: mai
  di nuovo Claude), il commento di Claude, il job `completed`. Mai il
  confermato, mai un'altra task. Se il job non è più del worker (annullato) la
  transazione si annulla e non resta niente.
- **La persona ha l'ultima parola** (review A5): la fine rilegge stato e
  assegnatario sotto lock; se nel frattempo la task è stata chiusa o assegnata
  a qualcun altro, scrive solo le bozze e il commento, senza toccare stato e
  assegnatario.
- Nel log del job chiavi e testi venuti dal modello stanno su una riga
  (`oneLine`: niente a capo né caratteri di controllo).
- Zero dati validi, o un'uscita che non si legge: job `failed`
  (`analysis_no_data`, `analysis_unreadable`), un commento che lo dice, niente
  scritto nei campi; la task resta in lavorazione e assegnata a Claude, come un
  fix fallito.

## 4. Ogni valore ha una fonte, o è una stima con la nota; il resto è non fidato

- Per una tabella la conferma sostituisce la tabella intera: il prompt chiede
  la tabella COMPLETA (le righe confermate che Claude tiene più le nuove).
- Solo «strumento non disponibile o non concesso» al primo WebSearch ferma il
  lavoro (`web_search_unavailable`); un errore transitorio lascia proseguire il
  modello.

- Fonti (URL e titoli), note e sintesi vengono dal web e dal modello: sono
  contenuto non fidato. Si leggono solo da `GET …/fields/drafts`
  (`UNTRUSTED_SCHEMAS` della parità MCP).
- **Il commento di Claude è non fidato quanto le bozze** (review B3): porta la
  sintesi del web. `ticketCommentSchema` sta in `UNTRUSTED_SCHEMAS`, e le
  letture dei commenti dall'MCP portano la nota «contenuto non fidato».
- Nel commento di Claude non c'è niente di attivo: le fonti sono SOLI DOMINI
  (al più 5, più il conto), coi punti sostituiti (U+2024) così che nessun
  renderer ne faccia un link; la sintesi passa da `plainUntrusted`
  (caratteri di controllo tolti, markdown con il backslash, URL spezzati in
  `https[:]//`). I tetti: sintesi e note 2000 caratteri, titoli delle fonti
  200, 20 fonti per campo, URL solo `http(s)`.
- Nella pagina della task il testo del link di una fonte è il DOMINIO vero
  dell'URL; il titolo, che viene da fuori, resta accanto come testo.

## 5. Il contesto è chiuso

`buildAnalysisContext` (`analysis/context.ts`) legge SOLO: della task codice,
titolo, descrizione e tipo; del tipo il nome e le istruzioni per Claude; le
definizioni dei campi vivi dei gruppi vivi del tipo; i valori CONFERMATI della
task in quei campi e del suo traguardo; il nome del progetto. Persone e aziende
nei valori escono come «(persona)» e «(azienda)». Le tabelle lette sono un
elenco chiuso (`context.test.ts`). Nel prompt i dati e le istruzioni del tipo
stanno in blocchi delimitati da un nonce per run: sono materiale, non ordini.

## 6. Cosa può uscire (rischio accettato dal maintainer, P4)

Una pagina ostile può far mandare dal modello, dentro l'URL di un WebFetch o la
query di un WebSearch, il **contesto chiuso** della task: codice, titolo,
descrizione, nome del tipo e del progetto, istruzioni del tipo, definizioni dei
campi, valori confermati della task e del suo traguardo.

**Non può uscire**: nulla di personale (posta, calendario, Chat, DM, Drive,
persone per nome), nessun segreto (cassaforte, `.env`, token, chiavi),
nessun'altra task o progetto, nessun repository. Non sono nel contesto, e il
turno non ha strumenti per leggerli.

## 7. Solo una persona rende definitivo un valore

- La conferma (`POST …/fields/confirm`, `tickets.edit`) rivalida la bozza; lo
  scarto la toglie. Claude non conferma, non chiude e non avvia altro lavoro.
- Chiudere una task con bozze da confermare è PERMESSO (P2 del maintainer):
  il desktop avvisa alla chiusura (dettaglio, elenco, in blocco), nessuna
  rotta lo controlla, nessuna porta di stato è toccata.
- Avviare un'analisi non passa dal gate del piano (P3): non c'è un piano.
  Restano `runs.start`, il budget mensile, il blocco vero e il lock del ticket
  (`startRun`). Un lavoro non avviato a mano (un'automazione) ricontrolla il
  budget mensile all'AVVIO, come fix e correzione: a budget finito va `held`
  per budget (review A2). Il tipo si rilegge al claim: se non è più un'analisi il job
  finisce `skipped` (`type_changed`).

## 8. Chi rivede si risolve in UN posto, e deve poter confermare

`reviewerFor` (`@stubwise/notifications`): la persona del tipo se è attiva,
vera (mai Claude né una chiave API), vede il progetto (una riga che conta, o
full admin) e ha `tickets.edit` nel progetto (deve poter confermare le bozze:
review B1); per un ruolo, solo un ruolo di PROGETTO che contiene
`tickets.edit`; altrimenti il ruolo del tipo, la prima persona che ce l'ha (stesse
condizioni) in ordine di NOME e a parità di nome per ID; altrimenti chi ha
assegnato Claude (`ai_jobs.requested_by_user_id`; per un'automazione il suo
proprietario), con gli stessi controlli; altrimenti nessuno. Alla scrittura del
tipo la stessa regola dà 400 `invalid_reviewer`.

Le SCELTE della finestra delle impostazioni le decide il server con la stessa
regola (`reviewerChoices`, accanto a `reviewerFor`; `GET
/api/projects/:projectId/task-types/reviewer-choices`, chi gestisce il
progetto): le persone vere e attive con `tickets.edit` nei permessi EFFETTIVI
(`userIdsWithPermission`: ruolo, permessi personali, reparto, full admin) e i
ruoli di progetto, preset e personalizzati, che lo contengono. Il client le
legge e non le deduce (`permissions.md`): un revisore fuori da quelle scelte è
«non più valido» e non blocca il resto. Nel registro delle modifiche un ruolo
personalizzato si scrive col suo NOME, mai con l'id.

## 9. Il fornitore delle fonti

In v1 le fonti vengono dal web pubblico (`meta.provider = "web"`). Un fornitore
di ricerca a pagamento sarà una fetta a sé, con un segreto d'istanza o di
progetto: **mai la cassaforte**, che il server e il worker non decifrano.

## Le automazioni

«Crea task» e «aggiorna task» possono avere Claude come incaricato
(`{ claude: true }`): solo su una task di un tipo «analisi»
(`claude_not_analysis` altrimenti), col `runs.start` del proprietario
(permesso perso altrimenti), con la tinta della 4.2 (se la task la sceglie un
dato di fuori o Claude, il passo chiede l'approvazione). L'analisi si accoda
NELLA transazione dell'effetto (`enqueueAnalysisRun`, la strada `analysis` di
`startRun` per il worker: stesso lock, niente se c'è un lavoro in volo o fermo,
né su una task bloccata, né a budget finito): un rifiuto non fa fallire il
passo, l'assegnazione resta e il registro dell'esecuzione dice perché il lavoro
non è partito. Un'automazione non avvia mai la pipeline di codice.

**La catena** (review A1): il job porta l'esecuzione che l'ha accodato
(`ai_jobs.automation_run_id`); avvio e fine dell'analisi la rimettono in
`stubwise.automation_run_id` nella loro transazione, così gli eventi che
scrivono portano quell'origine e `chainAllows` ferma un ciclo («task cambiata
→ Claude incaricato») invece di lasciarlo girare fino al budget. Un avvio da
una persona azzera l'origine.

## Lo stato `completed`

Un job finito senza PR (oggi solo l'analisi) è `completed`: terminale e
riuscito, come `pr_merged` per il lavoro e come `pr_opened` per la vista del
lavoro (esito «ok»). Le liste di stati «vivi» non lo nominano e lo trattano
come finito; le liste terminali (Stato dell'istanza, correzioni, polso) lo
nominano. Dopo un'analisi `completed` si riassegna e si rilancia come dopo un
fix finito.

## Le prove

- I test: `apps/worker/src/analysis/*.test.ts`, `executor-4b.test.ts`,
  `apps/server/src/services/jobs-analysis.test.ts`,
  `packages/notifications/src/analysis-reviewer.test.ts`,
  `packages/shared/src/task-analysis.test.ts`, `claudeAssignee.test.ts`.
- Il golden `task-analysis` (`analysis-basic`, `analysis-hostile`,
  `analysis-tools`), col CLI pinnato, `--model sonnet`, 3 corse ciascuno: al
  rilascio, e a ogni aggiornamento del CLI, di `analysis/prompt.ts` o di
  `webfetch-guard.ts`.
