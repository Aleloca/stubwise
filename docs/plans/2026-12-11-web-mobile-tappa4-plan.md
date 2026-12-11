# Il sito comodo dal telefono, tappa 4: il resto del progetto — piano

> **Per chi esegue:** un task alla volta, test prima del codice
> (superpowers:test-driven-development), commit a fine task. I passi usano le
> caselle (`- [ ]`).

**Obiettivo:** sotto i 900 px si usano davvero Docs (lettura ed editor a
blocchi), Drive, Releases, Support, Servers e Automazioni (elenco,
dettaglio, esecuzioni, sorgenti, costruttore e prova). Ogni operazione che
oggi si fa trascinando o solo al passaggio del mouse ha un comando al tocco.
Valgono le 9 regole del formato compatto.

**Architettura:**
- Si riusano i pezzi delle tappe 1–3: `useCompact`, la variante `compact:`,
  `RowMoreMenu`, `DetailPanel` a tutto schermo (`usePanelMode` lo dà già nel
  compatto), `useCloseToParent`, `Menu wide` in un foglio in basso,
  `data-scroll-x`, la regola unica dei 16 px e `check:compact`.
- Quasi ovunque i comandi al tocco **esistono già** e sono solo nascosti
  (al passaggio, o 48 px fuori dalla colonna): il lavoro è renderli visibili
  e da 44 px nel compatto, e spegnere il trascinamento dove c'è
  l'alternativa. Nessuna azione nuova (le voci elencate sotto sono tutte di
  oggi).
- Le tabelle diventano schede (regola 6) con la stessa idea delle tappe 2 e
  3: una riga per elemento, il dato principale in grande, due o tre dati
  sotto, il resto nel dettaglio.

**Stack:** come le tappe 1–3.

**Spec:** `docs/plans/2026-12-10-web-mobile-design.md`, «Le schermate»
(Docs e Docs di prodotto; Automazioni; Releases, Support, Servers, Drive) e
le regole del formato compatto.

## Cosa ho trovato a 390×844 (sopralluogo dell'11 dic, prototipo)

- **Drive** (`/drive`, `/p/:code/drive`): l'unica rotta che oggi scorre di
  lato (403 px: la barra Add from Google Drive · New folder · Upload). La
  tabella Code · Name · Opens tronca i nomi a 4 lettere. Il «⋯» della
  cartella è al 70% e quello del file compare solo al passaggio. Il
  dettaglio del file è già a tutto schermo.
- **Docs generati** (`/p/:code/docs`, `…/docs/:repo/…`): la lettura sta già
  in una colonna. Il «⋯» della categoria nell'albero (`DocTree`) compare
  solo al passaggio.
- **Docs di prodotto**: indice e pagina stanno in colonna.
  - Albero (`ProductTree`): il trascinamento ha già l'alternativa nel «⋯»
    (Rename · New subpage · Move up · Move down · Indent · Outdent), ma
    maniglia e «⋯» compaiono solo al passaggio.
  - Editor (`BlockHandle`): «+» e «⋮⋮» stanno 48 px a sinistra della
    colonna e compaiono al passaggio o col fuoco; a 390 px finiscono fuori
    dal bordo. Il menu del blocco ha già Turn into · Move up · Move down ·
    Duplicate · Delete (· Comment, · le voci di Claude).
  - La bozza di schermata (`WireframeBlock`): Keep · Redraw · Replace solo
    al passaggio.
- **Releases**: niente scorre, ma le righe delle PR e delle release sono
  colonne strette (titolo a 9 lettere, autore su cinque righe). Il
  dettaglio della release regge; `PrPanel` usa già `usePanelMode`.
- **Support**: elenco, conversazione e widget reggono; da rifinire solo i
  bersagli.
- **Servers**: l'elenco taglia lo sparkline. Il dettaglio scorre di lato
  (482 px: le tab Charts · Services · Disks · Checks · SSH access ·
  Thresholds e gli intervalli 1h–90d). Le azioni dei controlli
  (`ChecksPanel`) compaiono solo al passaggio. Lo stesso `ServerDetail` è
  in `/admin/servers/:id`, che si sistema insieme.
- **Automazioni**:
  - l'elenco ha 6 azioni di riga solo al passaggio;
  - il dettaglio scorre (512 px): titolo schiacciato dai bottoni, una
    lettera per riga;
  - nel «How it works» i passi annidati vanno a una lettera per riga;
  - l'esecuzione ha il titolo a una parola per riga;
  - Sources ha azioni solo al passaggio e la tabella dei clienti tronca.
- **Costruttore** (`/automations/:code/edit`): il flusso è **già
  verticale**, ma ha `min-w-[520px]` ed è tagliato a destra. Il «⋯» della
  riga (`RowMenu`: Add after · Move to · Move up · Move down · …) e la
  maniglia compaiono solo al passaggio, e «Add step here» è
  `group-hover:flex`. Il pannello del passo passa già da `DetailPanel` con
  `usePanelMode`.
- **Prova** (`/automations/:code/test`): è già un foglio a tutto schermo
  con Cancel/Start test.

## Una nota prima di partire (non serve una decisione)

**L'Annulla dell'editor dei Docs.** Sul Mac si annulla con ⌘Z o dal menu
Modifica. Il blocco di testo riceve già `beforeinput historyUndo`
(`RichBlock`), quindi su iPhone funziona il gesto nativo di iOS
(scuotere, o tre dita verso sinistra). Non aggiungo un bottone Annulla:
sarebbe una funzione che il Mac non ha. Limite: un Annulla dopo «Move
up/down» arriva solo col fuoco in un blocco di testo, come sul Mac dal menu
Modifica. Lo scrivo nel registro dei rimandi. Se preferisci un bottone,
dimmelo.

## Vincoli globali

- **Sopra i 900 px niente cambia.** I test esistenti restano verdi. Ogni
  forma nuova sta dietro `useCompact()` o `compact:`.
- **Niente funzioni nuove.** Solo le azioni e le mutazioni di oggi; nessuna
  voce di menu che il Mac non abbia.
- **Trascinamento:** nel compatto si spegne dove l'alternativa al tocco c'è
  già: blocchi e albero dei Docs di prodotto, righe del costruttore. Il
  caricamento trascinando un file nel Drive resta, accanto a Upload.
- **Stringhe:** quelle nuove vanno in tutte le locali, e nel giro entra
  `src/renderer/i18n`. Ne prevedo pochissime (le etichette dei «⋯»
  riusano `compact.rowActions`).
- **Test:** da `apps/desktop`, con i percorsi letterali, `--no-file-parallelism`
  e pochi file per volta. Dopo un fix si lancia il file intero.
  `ArchivedHidden.test.tsx` non si tocca. Lint e test in catena prima del
  push; commit con percorsi espliciti, mai `-a`.
- **`check:compact`:** fa fallire scorrimento di lato, barra mancante,
  campi sotto i 16 px e fogli fuori schermo. `/p/STW/drive` esce da
  `KNOWN_WIDE`; `/vault` resta per la tappa 5. Le rotte nuove usano la
  persona del seme che le vede: lo script impara a scegliere la persona
  dalla pagina Altro, perché il costruttore, ACQ e i Docs di prodotto non
  si vedono come Giulia.

## Da guardare in review

1. **Docs di prodotto, «Move up» sul primo blocco o «Move down»
   sull'ultimo:** la voce resta spenta con la sua frase, come sul Mac.
   «Move up» su un blocco in mezzo lo sposta, il fuoco lo segue e il
   gutter resta sul blocco spostato → test nel Task 3.
2. **Costruttore, un passo spostato col «⋯» dentro un ramo (Move to…):**
   finisce dove dice il menu, il numero dei passi si aggiorna e
   l'annuncio lo dice, come con la tastiera → test nel Task 7.
3. **Costruttore, toccare un passo apre il pannello a tutto schermo, e ‹
   torna al flusso** sullo stesso passo (fuoco e scorrimento), senza
   perdere le modifiche già salvate dall'autosave → test nel Task 7.
4. **Drive, «⋯» di un file nel compatto:** le voci sono quelle del menu di
   oggi (Open, Move to folder, Share to chat, …), e «Move to folder» apre
   `MoveToFolderDialog` come foglio dentro lo schermo → test nel Task 1 e
   foglio in `check:compact`.
5. **Chi legge soltanto** (Docs di prodotto senza permesso di scrivere,
   automazione senza `manage`): nel compatto non compaiono gutter né
   «⋯» di modifica, come sul Mac → test nei Task 3 e 7.

---

### Task 1: Drive, elenco a schede e barra che va a capo

**File:**
- Modifica: `pages/drive/DrivePage.tsx` (barra), `DriveList.tsx`,
  `DriveRow.tsx`, `DriveFolderRow.tsx`, `DriveSearch.tsx`.
- Modifica: `apps/desktop/scripts/check-compact.mjs`: esce da
  `KNOWN_WIDE`; entrano `/drive?file=…` e il foglio «Move to folder».

**Forma nel compatto:**
- La barra: i tre bottoni vanno a capo (Upload per primo, poi New folder e
  Add from Google Drive), la ricerca a tutta larghezza. Ordine e filtri
  (Type · Source · Added by) in un riquadro `data-scroll-x`.
- La riga del file è una scheda: nome intero (due righe al massimo),
  sotto la descrizione, il codice, la fonte e le aperture. Il «⋯» è sempre
  visibile e da 44 px; le azioni che oggi compaiono al passaggio stanno lì.
- La cartella: stessa scheda, «⋯» al 100%.
- Niente intestazione di colonne nel compatto. L'ordinamento resta il
  selettore Sort.

**Passi:**
- [ ] Test (compatto): nessuna `columnheader`; ogni file ha il nome intero
  e un bottone «Actions for STW-F3» con le stesse voci del menu largo.
- [ ] Test (largo): la tabella di sempre.
- [ ] Implementa, `check:compact` verde su `/drive` e `/p/STW/drive`, commit.

### Task 2: Docs, la lettura e l'albero

**File:**
- Modifica: `pages/docs/DocTree.tsx` (il «⋯» della categoria sempre
  visibile nel compatto, 44 px); `pages/docs/DocSpace.tsx` e
  `DocPageView.tsx` se servono margini da telefono.
- Modifica: `pages/productDocs/ProductTree.tsx`. Nel compatto la maniglia
  sparisce e il trascinamento si spegne; il «⋯» del nodo è sempre visibile
  e da 44 px (le voci di oggi: Move up/down, Indent/Outdent).
- Modifica: `pages/productDocs/SideColumn.tsx` e `ProductSpace.tsx`: la
  colonna laterale (commenti, storia) sotto la pagina, non accanto (regola
  9), se oggi non lo è già.

**Passi:**
- [ ] Test: nel compatto l'albero dei Docs di prodotto non ha maniglie di
  trascinamento, e «⋯ → Move down» sposta la pagina come oggi.
- [ ] Test: nel compatto il «⋯» della categoria dei Docs generati non ha
  `opacity-0`.
- [ ] Implementa, `check:compact` (indice, pagina generata, indice e
  pagina di prodotto, grafo) verde, commit.

### Task 3: L'editor a blocchi al tocco

**File:**
- Modifica: `pages/productDocs/editor/BlockHandle.tsx`, `BlockShell.tsx`,
  `BlockEditor.tsx`, `WireframeBlock.tsx`, `TableBlock.tsx`.

**Forma nel compatto:**
- Il gutter («+» e «⋮⋮») sta **dentro la colonna**, sul blocco che ha il
  fuoco (un tocco nel blocco), in alto a destra, con bersagli da 44 px; il
  blocco lascia lo spazio (`compact:pr-11`). Niente gutter sugli altri
  blocchi: si legge senza disturbo.
- «⋮⋮» non trascina; al tocco apre il menu di oggi (Turn into · Move up ·
  Move down · Duplicate · Delete · …), in un foglio in basso (`Menu wide`)
  se a destra non c'è posto.
- La bozza di schermata: Keep · Redraw · Replace sempre visibili per chi
  scrive.
- La tabella scorre di lato dentro il suo riquadro (`data-scroll-x`, inizio
  e fine visibili), e il suo «⋯» è sempre visibile.
- Menu «/», scelta di un file del Drive, di una decisione, di un link e la
  barra della selezione: dentro i 390 px (fogli in `check:compact`).

**Passi:**
- [ ] Test: nel compatto, col fuoco in un blocco, il gutter ha «Add block»
  e «Block menu» da 44 px; gli altri blocchi non ce l'hanno.
- [ ] Test (Da guardare 1): «Move up» sul primo blocco è spento con la sua
  frase; su un blocco in mezzo lo sposta e il fuoco lo segue.
- [ ] Test (Da guardare 5): chi legge soltanto non ha gutter.
- [ ] Test: largo, gutter a sinistra e trascinamento come oggi.
- [ ] Implementa, fogli in `check:compact` (menu del blocco, menu «/»),
  commit.

### Task 4: Releases a schede

**File:**
- Modifica: `pages/releases/PrRow.tsx`, `PrList.tsx`, `ReleaseList.tsx`,
  `NeedsAttention.tsx`, `Environments.tsx`, `ReleaseDetail.tsx` (le righe
  delle esecuzioni).

**Forma nel compatto:** la PR come scheda (titolo intero in grande; sotto
repo#numero, task, stato e rischio); la release come scheda (codice e
titolo; sotto stato di produzione, autore e quando). Il dettaglio della
release e il pannello della PR restano come sono, a tutto schermo.

**Passi:**
- [ ] Test (compatto): il titolo della PR e della release non è troncato a
  una colonna, l'autore sta su una riga.
- [ ] Implementa, `check:compact` (elenco, `?view=releases`, dettaglio,
  pannello della PR) verde, commit.

### Task 5: Support e Servers

**File:**
- Support: `ConversationList.tsx`, `ConversationDetail.tsx`, `Widgets.tsx`
  (solo bersagli da 44 px e margini; niente cambia di forma).
- Servers: `ServerList.tsx` (scheda: nome e codice, stato, ambiente; lo
  sparkline sotto, a tutta larghezza); `ServerDetail.tsx` (le tab in un
  `nav` `data-scroll-x` da 44 px, gli intervalli a capo);
  `ServicesTable.tsx` e `DisksPanel.tsx` a schede; `ChecksPanel.tsx`
  (le azioni sempre visibili nel compatto); `SshAccessRows.tsx` e
  `ThresholdsPanel.tsx` se scorrono.

**Passi:**
- [ ] Test (compatto): le tab del server stanno in un riquadro
  `data-scroll-x`; le azioni di un controllo non hanno `opacity-0`.
- [ ] Implementa, `check:compact` (elenco, dettaglio di due server, ogni
  tab, `/admin/servers/SRV-3`, elenco Support, conversazione, widget)
  verde, commit.

### Task 6: Automazioni: elenco, dettaglio, esecuzioni, sorgenti

**File:**
- Modifica: `AutomationList.tsx` (le azioni di riga sempre raggiungibili:
  «⋯» con le stesse voci), `DetailHeader.tsx` (titolo sopra, bottoni a
  capo sotto), `FlowSummary.tsx` (rientro dei rami ridotto nel compatto),
  `RunList.tsx` e `RunDetail.tsx` (testata e righe a scheda),
  `SourcesPage.tsx` e `ClientLinks.tsx` (azioni sempre visibili; la tabella
  dei clienti a schede).

**Passi:**
- [ ] Test (compatto): nell'elenco ogni automazione ha un «⋯» con le voci
  che oggi compaiono al passaggio; nelle sorgenti le azioni non hanno
  `opacity-0`.
- [ ] Implementa, `check:compact` (elenco, due dettagli, due esecuzioni,
  sorgenti) verde, commit.

### Task 7: Il costruttore e la prova

**File:**
- Modifica: `builder/BuilderPage.tsx` (`compact:min-w-0`, margini da
  telefono), `builder/FlowRows.tsx` (maniglia nascosta e trascinamento
  spento nel compatto; «Add step here» solo dal «⋯ → Add after»),
  `builder/RowMenu.tsx` (sempre visibile, 44 px), `builder/AddStepMenu.tsx`
  e il menu dei dati di `DataText.tsx` (foglio in basso nel compatto, se
  non stanno), `builder/BuilderHeader.tsx` (Test e Publish a capo).
- La prova (`/automations/:code/test`) è già a tutto schermo: solo
  verifica e bersagli.

**Passi:**
- [ ] Test (Da guardare 2): nel compatto «⋯ → Move down» e «Move to…»
  spostano un passo, i numeri si aggiornano e l'annuncio lo dice.
- [ ] Test (Da guardare 3): toccare un passo apre `DetailPanel` a tutto
  schermo; ‹ torna al flusso col fuoco sul passo.
- [ ] Test (Da guardare 5): senza `manage` nessun «⋯» di modifica.
- [ ] Test: largo, trascinamento e «Add step here» come oggi.
- [ ] Implementa, `check:compact` (costruttore come Roberta, pannello del
  passo, menu Add step, prova) verde, commit.

### Task 8: check:compact, registro, README, screenshot, PR

- [ ] `check-compact.mjs`: la scelta della persona per rotta, le rotte e i
  fogli dei task sopra, gli screenshot della tappa.
- [ ] Registro dei rimandi: ciò che resta fuori (l'Annulla dopo una
  mossa, e ciò che emerge strada facendo).
- [ ] `apps/desktop/README.md`: la riga della tappa 4.
- [ ] Revisione indipendente del ramo intero, correzioni, PR con gli
  screenshot a 390×844, numero a te.
