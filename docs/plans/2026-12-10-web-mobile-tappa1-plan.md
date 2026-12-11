# Il sito comodo dal telefono, tappa 1: il guscio — piano

> **Per chi esegue:** un task alla volta, test prima del codice
> (superpowers:test-driven-development), commit a fine task. I passi usano le
> caselle (`- [ ]`).

**Obiettivo:** sotto i 900 px il renderer mostra il guscio compatto — barra in
basso, testata, pagina Altro, pillole del progetto, pannelli e fogli a tutto
schermo — così ogni schermata ha già tutta la larghezza.

**Architettura:** una soglia sola (`COMPACT_QUERY` + variante Tailwind
`compact:`). `AppLayout` sceglie fra il guscio di oggi e `CompactShell`, che
montano gli STESSI host (estratti in un modulo comune). I pannelli guadagnano
un terzo modo, `fullscreen`, scelto da un hook unico; la chiusura nel
compatto torna indietro nella cronologia quando la voce precedente è il
livello sopra.

**Stack:** React 19, TanStack Router (hash history), Tailwind v4, Vitest +
happy-dom (mock di `matchMedia` in `src/renderer/test/setup.ts`, pilotato
con `setMatchMedia(query, bool)`; di default nessuna query corrisponde).

**Spec:** `docs/plans/2026-12-10-web-mobile-design.md` — leggilo prima: le
regole e le scelte stanno lì, qui ci sono solo i nomi e i test.

## Vincoli globali

- **Sopra i 900 px niente cambia.** I test esistenti restano verdi; gli unici
  ritocchi ammessi sono quelli della migrazione del modo dei pannelli
  (Task 2). Electron ha `minWidth: 1024`: il compatto non compare mai lì.
- Soglia: `COMPACT_QUERY = "(max-width: 899px)"`, scritta in UN posto.
- Prototipo e app vera mostrano la stessa cosa (tutto nel renderer
  condiviso); `preview:web` è il banco di prova.
- Bersagli toccabili ≥ 44×44 px in tutto ciò che questa tappa crea (barra,
  testata, pillole, Altro, ‹).
- Aree sicure: `viewport-fit=cover` e `env(safe-area-inset-*)` su testata,
  barra in basso e fogli.
- Stringhe nuove in tutte le locali di `src/renderer/i18n/locales`; nel giro
  dei test sempre `src/renderer/i18n` (parity).
- Rotta nuova (`/more`): nel giro anche `pages/ComingSoon.test.tsx` e i test
  d'integrazione (`data/integration*.test.ts`).
- Test lanciati da `apps/desktop` con i percorsi scritti per esteso, mai da
  variabile o glob. Dopo un fix, il file di test intero.
- `pnpm lint` e i test del giro prima di ogni commit; commit con percorsi
  espliciti, mai `-a`.
- Niente `ELECTRON_SKIP_BINARY_DOWNLOAD` nel checkout principale.

## Da guardare in review

1. **Ruotare il telefono con un pannello aperto** (compatto ↔ largo): il
   pannello resta aperto e cambia modo, l'indirizzo non cambia → test nel
   Task 2.
2. **Link condiviso aperto direttamente** (`#/p/STW/tasks?task=…` nel
   compatto), poi ‹: si va alla lista della sezione, non fuori dall'app →
   test nel Task 3.
3. **Tastiera aperta in un campo di scrittura**: la barra in basso sparisce
   e torna alla chiusura → test nel Task 4.
4. **Progetto con pochi moduli o sezioni non visibili a chi guarda**: le
   pillole mostrano esattamente le voci della colonna di oggi → test nel
   Task 6.
5. **`/more` aperto su uno schermo largo** (link, ritorno da telefono a
   Mac): rimanda alla Home invece di mostrare una pagina orfana → test nel
   Task 5.

---

### Task 1: La soglia

**File:**
- Crea: `apps/desktop/src/renderer/layout/compact.ts`
- Modifica: `apps/desktop/src/renderer/styles/index.css` (variante),
  `apps/desktop/src/renderer/index.html` (meta viewport)
- Test: `apps/desktop/src/renderer/layout/compact.test.ts`

**Interfacce prodotte:**
- `export const COMPACT_QUERY = "(max-width: 899px)"`
- `export function useCompact(): boolean` (sopra `useMediaQuery`)
- variante CSS `compact:` (`@custom-variant compact (@media (max-width: 899px));`)

- [ ] Test: `useCompact` è falso di default, vero dopo
  `setMatchMedia(COMPACT_QUERY, true)`, e torna falso al cambio (render
  di un componente sonda).
- [ ] Test di parità: il testo di `styles/index.css` (import `?raw`)
  contiene `@custom-variant compact (@media (max-width: 899px))`, e la
  media di quella riga è uguale a `COMPACT_QUERY` senza parentesi
  esterne. Così CSS e JS non divergono.
- [ ] Test: `index.html` (import `?raw`) ha `viewport-fit=cover` nel meta
  viewport.
- [ ] Rosso, implementazione, verde, commit.

### Task 2: Il terzo modo dei pannelli

**File:**
- Modifica: `layout/useDetailPanel.ts` (tipo, hook, `DetailPanel`)
- Modifica gli host che oggi calcolano il modo da soli (16 usi di
  `DOCKED_PANEL_QUERY` fuori da `useDetailPanel.ts`: `TaskDetail`,
  `RequestDetail`, `RefineView`, `BriefCard`, `ThreadPanel`,
  `ChannelSettings`, `DriveDetail`, `SourcePanel`, `DepartmentPanel`,
  `MembersSettings`, `CalendarPage`, `BuilderPage`, `DocSpace`, `DocsHome`,
  `ProductSpace`) più `PrPanel` (`PR_PANEL_DOCKED_QUERY`) e `CredentialPanel`
  (`CREDENTIAL_PANEL_DOCKED_QUERY`) e l'anteprima del Drive
  (`PREVIEW_DOCKED_QUERY`)
- Test: `layout/useDetailPanel.test.tsx`, `pages/task/TaskDetail.test.tsx`
  (o il test dell'host esistente), `pages/releases/PrPanel.test.tsx`

**Interfacce:**
- Consuma: `useCompact` (Task 1)
- Produce: `export type DetailPanelMode = "docked" | "overlay" | "fullscreen"`;
  `export function usePanelMode(opts?: { dockedQuery?: string; forceOverlay?: boolean }): DetailPanelMode`
  — `fullscreen` se compatto (vince su tutto), altrimenti `docked` se
  `dockedQuery` (default `DOCKED_PANEL_QUERY`) corrisponde e non
  `forceOverlay`, altrimenti `overlay`. `useDetailPanel` lo usa.
- `DetailPanel` con `mode="fullscreen"`: `absolute inset-0` dentro la riga
  di lavoro, niente maniglia di ridimensionamento, una testata con ‹
  (`aria-label` `t("compact.back")`, 44×44) che chiama `onClose`; Esc
  continua a chiudere; `role="dialog"` come l'overlay.

- [ ] Test `usePanelMode`: compatto → `fullscreen` anche con
  `forceOverlay`; largo con la query docked → `docked`; largo senza →
  `overlay`; `dockedQuery` personalizzata rispettata.
- [ ] Test `DetailPanel` fullscreen: `data-mode="fullscreen"`, nessun
  `role="separator"` (la maniglia), il ‹ chiama `onClose`.
- [ ] Test host (task): con `COMPACT_QUERY` vero e `?task=` nell'indirizzo
  il pannello è `fullscreen`; poi `setMatchMedia(COMPACT_QUERY, false)` +
  `setMatchMedia(DOCKED_PANEL_QUERY, true)` → `docked`, ancora aperto
  (Review 1).
- [ ] Stesso test di rotazione per `PrPanel` (soglia sua, 1024).
- [ ] Migra ogni host a `usePanelMode` (le soglie proprie passano come
  `dockedQuery`; Planning passa `forceOverlay: forcesOverlay(pathname)`).
- [ ] Giro: i test dei file toccati, interi. Commit.

### Task 3: Chiudere torna indietro

**File:**
- Crea: `layout/backToParent.ts`
- Modifica: `App.tsx` (registra la traccia sul router), gli host del Task 2
  che chiudono con `navigate` (es. `TaskDetailHost`: oggi naviga togliendo
  `task`)
- Test: `layout/backToParent.test.tsx`

**Interfacce:**
- Produce: `export function trackNavigation(router): () => void` (si
  iscrive a `onResolved` e ricorda l'href precedente e quello corrente);
  `export function useCloseToParent(): (parent: NavigateOptions) => void` —
  nel compatto, se l'href precedente è quello di `parent` →
  `router.history.back()`, altrimenti `navigate({ ...parent, replace: true })`;
  sopra la soglia fa esattamente la `navigate` di oggi (nessun cambio).
- Gli host passano a `useCloseToParent` la destinazione che già calcolano.

- [ ] Test (memory history, compatto): lista → apri task (push) → chiudi →
  l'indirizzo è la lista E un `history.forward()` riporterebbe alla task
  (cioè si è tornati indietro, non spinta una voce nuova).
- [ ] Test link diretto (Review 2): parte da `/p/STW/tasks?task=X` come
  prima voce → chiudi → indirizzo `/p/STW/tasks`, nessuna voce aggiunta
  (`replace`).
- [ ] Test largo: chiudi → stessa navigazione di oggi (push), come prima.
- [ ] Implementa, migra gli host, giro, commit.

### Task 4: Il guscio compatto (barra in basso e testata)

**File:**
- Crea: `layout/Hosts.tsx` (`WorkRowHosts`, `GlobalHosts`: gli host oggi in
  `AppLayout`, con quelli della Cassaforte), `layout/compact/CompactShell.tsx`,
  `layout/compact/CompactTabBar.tsx`, `layout/compact/CompactTopBar.tsx`,
  `layout/compact/useSoftKeyboard.ts`, `layout/compact/compactRoutes.ts`
- Modifica: `layout/AppLayout.tsx` (sceglie il guscio con `useCompact`)
- Test: `layout/compact/CompactShell.test.tsx`,
  `layout/compact/compactRoutes.test.ts`

**Interfacce:**
- `compactRoutes.ts`:
  - `export type CompactTab = "home" | "mail" | "chat" | "projects" | "more"`
  - `export const COMPACT_TABS: { id: CompactTab; to: string; key: string }[]`
    — `home` → `/home`, `mail` → `/mail`, `chat` → `/chat`, `projects` →
    `/projects`, `more` → `/more`
  - `export function tabOf(pathname: string): CompactTab` — `/`, `/home` (anche
    `?view=week`, La mia settimana)→home; `/mail*`→mail; `/chat*`→chat (anche `/p/:code/chat/*`
    resta su projects: è dentro un progetto); `/projects`, `/p/*`,
    `/archived/*`→projects; tutto il resto→more
  - `export function compactParentOf(pathname: string): string | null` —
    `null` sulle radici delle cinque voci; `/p/:code` e `/p/:code/*`→
    `/projects`; le pagine raggiunte da Altro (`/calendar`, `/drive`,
    `/claude`, `/automations`, `/filters`, `/planning`, `/vault`,
    `/preferences*`, `/admin*`)→`/more`; le figlie (es.
    `/mail/:threadId`, `/claude/:id`, `/automations/:code`)→il loro genitore
- `CompactTopBar`: ‹ se `compactParentOf` non è null (usa
  `useCloseToParent`), titolo della sezione, poi Claude ✳
  (`openClaudePanel`, anello e pallino da `useClaudePanelStatus`, come il
  bottone del binario), ricerca (`openPalette`), campanella
  (`openNotifications`, pallino `unreadCount`). Tutti 44×44.
- `CompactTabBar`: le cinque voci, pallini come nel binario (Chat e Posta
  non lette; segnali dei progetti su Progetti; `waitingMe` della Cassaforte
  su Altro), voce attiva da `tabOf`; toccare la voce attiva naviga alla
  sua radice. Nascosta quando `useSoftKeyboard()` è vero.
- `useSoftKeyboard(): boolean` — vero quando il fuoco è in un campo
  scrivibile (`input` non bottone/checkbox, `textarea`, `[contenteditable]`)
  e `visualViewport.height < window.innerHeight * 0.75`; senza
  `visualViewport` basta il fuoco.
- `CompactShell`: colonna unica — testata, avvisi, riga di lavoro
  (`main[data-zone=work]` + `WorkRowHosts`, `relative` perché i pannelli
  fullscreen la coprano), barra in basso; poi `GlobalHosts`.

- [ ] Test `tabOf` e `compactParentOf` sui casi elencati sopra (tabella).
- [ ] Test shell: compatto → c'è `nav` con cinque link e nessun binario
  (`Rail`); largo → il binario c'è e la barra no.
- [ ] Test: tocco sulla voce attiva da `/mail/abc` → indirizzo `/mail`.
- [ ] Test (Review 3): fuoco su una `textarea` con `visualViewport` finto
  a metà altezza → barra assente; blur → presente.
- [ ] Test: il bottone Claude della testata apre il riquadro e mostra il
  pallino quando lo stato di `useClaudePanelStatus` è «finito».
- [ ] Implementa, giro (più `layout/AppLayout*`, `Rail.test.tsx`), commit.

### Task 5: La pagina Altro

**File:**
- Crea: `pages/more/MorePage.tsx`, test accanto
- Modifica: `router.tsx` (rotta `/more`), `data/integration.ts` se serve
  perché `/more` passi sempre il cancello, locali

**Interfacce:**
- `MorePage`: elenco di righe 44 px alte — Calendario, Drive, Claude,
  Automazioni, I miei filtri (con quelli fissati della colonna personale),
  Planning, La mia settimana (`/home?view=week`), Cassaforte (solo se `useVaultEntry().show`, col
  pallino `waitingMe`), Preferenze, Admin (solo se visibile come oggi nel
  binario), poi profilo ed Esci (le stesse azioni di `ProfileMenu`).
- Sopra la soglia `/more` fa `Navigate` a `/home` (Review 5).

- [ ] Test: Cassaforte presente solo con `show`; Admin solo per chi lo vede
  oggi; i link portano alle rotte giuste.
- [ ] Test: largo → `/more` finisce su `/home`.
- [ ] Implementa, giro (più `pages/ComingSoon.test.tsx`, integrazione,
  `src/renderer/i18n`), commit.

### Task 6: Progetti e pillole del progetto

**File:**
- Modifica: `layout/ProjectColumn.tsx` (estrae le sezioni visibili),
  `pages/projects/AllProjectsPage.tsx` o `ProjectsColumn.tsx` (compatto)
- Crea: `layout/compact/ProjectSectionPills.tsx`, test accanto

**Interfacce:**
- `export function visibleProjectSections(project: Project, access: ...): ProjectSection[]`
  in `ProjectColumn.tsx` — la stessa logica di oggi (`sectionsOf` più il
  filtro sulle voci visibili), usata da colonna e pillole.
- `ProjectSectionPills`: sotto la testata nelle rotte `/p/:code/*`, avvisi
  del progetto (`ProjectAlerts`) sopra; pillole che scorrono di lato
  **dentro il loro riquadro** (`data-scroll-x`), la attiva portata in vista
  (`scrollIntoView({ inline: "nearest" })`), contatori e pallini come nella
  colonna (Releases, Servers). La testata mostra codice e nome del progetto
  e ‹ verso `/projects`.
- Compatto su `/projects`: `AllProjectsPage` resta intera (con le sue
  schede); sopra, solo se `workspacesAvailable()`, una riga di pillole con
  le voci di `ProjectsColumn` (All, una per workspace, No workspace) che
  scrive `?workspace=`, e «New workspace» in un menu «⋯» (corretto l'11 dic:
  `ProjectsColumn` è un filtro della pagina, non un elenco raggruppato).

- [ ] Test (Review 4): un progetto senza il modulo dei server e un utente
  che non vede Settings → le pillole sono esattamente le voci della colonna
  di oggi per gli stessi dati (stesso elenco in ordine).
- [ ] Test: pillola attiva = sezione dell'indirizzo; tocco → naviga.
- [ ] Test: `/projects` compatto mostra le pillole delle workspace sopra la
  pagina intera; un tocco filtra.
- [ ] Implementa, giro, commit.

### Task 7: Fogli a tutto schermo

**File:**
- Modifica: `tasks-ui/Dialog.tsx`, `layout/claudePanel/ClaudePanel.tsx`,
  `notifications/NotificationsPanel.tsx`, `palette/CommandPalette.tsx`,
  `layout/ReauthDialog.tsx`
- Test: i file di test accanto a ciascuno

Nel compatto ognuno occupa tutto lo schermo sopra barra e testata
(`fixed inset-0`, aree sicure), con la sua testata (titolo, Annulla/chiudi a
sinistra, l'azione principale a destra dove c'è) e la barra di scrittura o
d'azioni in basso dove c'è (Claude, palette). Il riquadro di Claude ignora
nel compatto `WIDE_QUERY` e «accanto» (`useClaudeBeside`).

- [ ] Test per ciascuno: con `COMPACT_QUERY` vero il contenitore ha
  `data-sheet="fullscreen"`; largo come oggi.
- [ ] Test: Claude aperto nel compatto non cambia le colonne
  (`useClaudeBeside` non ha effetto: non c'è colonna).
- [ ] Implementa, giro, commit.

### Task 8: Le colonne contestuali, provvisorie

Finché le tappe 2–5 non trasformano ogni colonna nel primo livello della
sua sezione, il contenuto della colonna di oggi (`Column`: Posta, Chat,
Docs, Preferenze, Admin, Settings del progetto, Claude, Calendario, Drive,
Automazioni, canali della Chat del progetto) resta raggiungibile così: il
titolo della testata ha un ▾ quando la rotta ha una colonna, e toccarlo
apre `CompactContextSheet` — il `Column` di oggi in un foglio a tutto
schermo, chiuso alla prima navigazione. La colonna personale (Home, My
week, filtri fissati) non ci va: sta in Altro.

**File:** crea `layout/compact/CompactContextSheet.tsx` e test; modifica
`CompactTopBar`.

- [ ] Test: su `/mail` il ▾ c'è e apre il foglio con le voci della Posta;
  toccare una voce naviga e chiude il foglio; su `/home` il ▾ non c'è.
- [ ] Implementa, giro, commit.

### Task 9: Il controllo a larghezza iPhone e la documentazione

**File:**
- Crea: `apps/desktop/scripts/check-compact.mjs`; script
  `check:compact` in `apps/desktop/package.json`
- Modifica: `apps/desktop/README.md` (il formato compatto: soglia, guscio,
  regole — rimanda al design), `docs/plans/integrazione-registro-rimandi.md`
  (le tappe 2–5 e le colonne provvisorie del Task 8)

Lo script, con `preview:web` già acceso, apre a 390×844 (profilo iPhone 15
di Playwright) le rotte delle 26 schermate del sopralluogo (elenco nello
script) più un pannello aperto (`?task=`), e fallisce se: manca
`nav` della barra in basso; `main[data-zone=work]` o un pannello
`[data-mode=fullscreen]` ha `scrollWidth > clientWidth + 1`, saltando i
discendenti con `data-scroll-x`. Stampa per rotta anche il numero di
bersagli sotto i 44 px (solo indicatore). Per ora si lancia a mano prima
della PR (mia scelta: la CI non ha il prototipo acceso; si valuta in una
tappa successiva).

- [ ] Lancia lo script: le rotte della tappa passano. Le pagine ancora
  larghe di natura (le due Planning, ed eventuali altre trovate qui) stanno
  in una lista `KNOWN_WIDE` dello script, che le stampa senza fallire, e
  vanno nel registro come lavoro della loro tappa: non si correggono qui.
- [ ] Screenshot di Home, Posta, `/p/STW`, una task aperta, Altro, Claude
  aperto: allegali alla PR.
- [ ] Commit.
