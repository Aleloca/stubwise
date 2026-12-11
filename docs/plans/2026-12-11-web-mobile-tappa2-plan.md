# Il sito comodo dal telefono, tappa 2: il lavoro di ogni giorno — piano

> **Per chi esegue:** un task alla volta, test prima del codice
> (superpowers:test-driven-development), commit a fine task. I passi usano le
> caselle (`- [ ]`).

**Obiettivo:** sotto i 900 px si lavora davvero su Home, Posta, Chat, Tasks
e My week, task e richieste, Overview e Claude. Le 9 regole del formato
compatto valgono su tutte queste schermate.

**Architettura:**
- Si riusa il guscio della tappa 1 (`useCompact`, variante `compact:`,
  `DetailPanel` fullscreen, `useCloseToParent`) e si aggiungono due pezzi
  comuni:
  - una regola CSS unica per i campi a 16 px;
  - un menu di riga «⋯» con «Sposta in…/Sposta su/giù», che sostituisce
    trascinamento e hover.
- Le bacheche (Tasks, My week) nel compatto diventano elenchi raggruppati
  che usano le mutazioni di oggi.
- Le colonne di Posta, Chat e Claude smettono di stare nel foglio ▾ e
  diventano il primo livello della loro sezione.
- `GlobalHosts` sale fuori dai due gusci, così Claude sopravvive alla
  soglia.

**Stack:** come la tappa 1 (React 19, TanStack Router con hash history,
Tailwind v4, Vitest + happy-dom con `setMatchMedia`). Il controllo a
larghezza iPhone è Playwright (`pnpm check:compact`).

**Spec:** `docs/plans/2026-12-10-web-mobile-design.md` («Regole del formato
compatto», «Le schermate», tappa 2), più le voci della sezione «Il sito
comodo dal telefono» di `docs/plans/integrazione-registro-rimandi.md`.

## Vincoli globali

- **Sopra i 900 px niente cambia.** I test esistenti restano verdi. Ogni
  forma nuova sta dietro `useCompact()` o `compact:`.
- **Le regole del design:**
  - bersagli ≥ 44×44;
  - niente solo-hover (il controllo è sempre visibile oppure sta nel «⋯»
    della riga);
  - niente solo-trascinamento;
  - campi ≥ 16 px;
  - nessuno scorrimento laterale di `main[data-zone=work]` né dei pannelli
    fullscreen (ciò che scorre apposta si dichiara con `data-scroll-x`);
  - una colonna sola.
- **Le mutazioni sono quelle di oggi:**
  - stato con `useUpdateTask`, cioè il `move()` di `TaskBoard` e
    `useInlineUpdate`;
  - giorno con `useSetDay` (`data/queries.ts`);
  - ordine dei blocchi con l'`arrayMove` di `HomeEditor`.

  Niente API nuove, niente modifiche al livello dati.
- **Stringhe:** quelle nuove vanno in tutte le locali e nel giro entra
  `src/renderer/i18n`. Nel giro entrano anche `ComingSoon.test.tsx` e
  `data/integration*.test.ts` se cambia una rotta o un cancello.
- **Test:** si lanciano da `apps/desktop` con i percorsi scritti per esteso;
  dopo un fix, il file intero. eslint, tsc, test, commit e push vanno in
  catena; i commit hanno percorsi espliciti.

## Da guardare in review

1. **Rotazione con Claude aperto e una risposta in corso:** il riquadro
   resta aperto, con la stessa conversazione e il testo non inviato → test
   nel Task 1.
2. **Una task spostata dal «⋯» mentre è aperta nel dettaglio:** il dettaglio
   mostra il nuovo stato e l'elenco la sposta di gruppo senza ricaricare.
   Il caso con permesso negato deve mostrare l'errore come fa oggi il
   trascinamento → test nel Task 4.
3. **My week con task in un giorno passato o nella settimana senza
   giorno:** il «Sposta a…» offre tutti e sei i posti e segna quello
   attuale → test nel Task 5.
4. **Un campo che oggi è più grande di 16 px** (il titolo della task è
   `text-xl`): non deve rimpicciolire → test nel Task 2.
5. **Una mail con una proposta e un progetto da scegliere, aperta a 390
   px:** la card resta intera, con tutte le azioni raggiungibili e la
   scelta del progetto → controllo nel Task 8 e in check:compact (Task 11).

---

### Task 1: Claude sopravvive alla soglia, e la Pro Max in orizzontale

**File:**
- Modifica: `layout/AppLayout.tsx`, `layout/compact/CompactShell.tsx`
  (tolgono `GlobalHosts` dai due alberi)
- Modifica: `layout/useDetailPanel.ts` e `layout/claudePanel/ClaudePanel.tsx`,
  `notifications/NotificationsPanel.tsx` (overlay larghi: margine destro
  `env(safe-area-inset-right)`)
- Test: `layout/AppLayout.compact.test.tsx` (nuovo),
  `layout/useDetailPanel.test.tsx`

**Interfacce:**
- `AppLayout` restituisce `<>{compact ? <CompactShell/> : <WideShell/>}<GlobalHosts/></>`.
  `GlobalHosts` sta nella stessa posizione dell'albero in entrambi i casi,
  quindi React non lo smonta.
- `WorkRowHosts` e la pagina restano dentro i gusci: dipendono
  dall'indirizzo e si riaprono da lì. Lo stato locale delle pagine resta un
  limite noto (registro).

**Passi:**
- [ ] Test (Review 1): apri il riquadro di Claude, scrivi nel composer, poi
  `setMatchMedia(COMPACT_QUERY, true)` → il riquadro è ancora aperto (ora
  fullscreen) e il testo c'è ancora. Poi di nuovo largo: stessa cosa.
- [ ] Test: l'overlay di `DetailPanel` ha lo stile di destra con
  `safe-area-inset-right`; lo stesso vale per notifiche e Claude larghi.
- [ ] Implementa, giro: `layout/`, `layout/claudePanel`, `notifications`.
  Registro: la voce «Attraversare i 900 px» si restringe alle pagine; la
  voce «Pro Max» si chiude. Commit.

### Task 2: Campi a 16 px

**File:**
- Modifica: `styles/index.css`
- Test: `layout/compact.test.tsx`; misura nel Task 11

**Interfacce:**
- Una regola **fuori dai layer**, così vince sulle utility `text-sm` e
  `text-md`, sotto `@media (max-width: 899px)`:

  ```css
  :is(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file],[type=button],[type=submit]), textarea, select, [contenteditable="true"]):not(.text-lg, .text-xl, .text-2xl) { font-size: 16px; }
  ```

  I campi già da 16 px o più restano come sono.

**Passi:**
- [ ] Test di parità (legge il CSS con `readFileSync`, come fa la tappa 1):
  la regola esiste e la sua media è `COMPACT_QUERY`.
- [ ] Test (Review 4): il selettore esclude `.text-xl`. Si verifica con
  `element.matches(selettore)` su un `textarea.text-xl` e su un
  `textarea.text-md`.
- [ ] Test: la regola sta SOLO dentro la media compatta (nessuna copia
  fuori dal blocco `@media`), così sopra i 900 px i campi non cambiano.
- [ ] Prova vera nel Task 11: `check:compact` misura il campo del foglio
  di Claude e quello della palette a 390 px (≥ 16) e, a 1280 px, che gli
  stessi campi restano alla misura di oggi.
- [ ] Implementa, giro, commit.

### Task 3: Il menu di riga «⋯»

**File:**
- Crea: `layout/compact/RowMoreMenu.tsx`, con test accanto

**Interfacce:**
- `export function RowMoreMenu({ label, items }: { label: string; items: RowMenuItem[] })`
- `type RowMenuItem = { id: string; label: string; current?: boolean; onSelect: () => void } | { separator: true; label: string }`
- Il bottone «⋯» misura 44×44 e ha `aria-label={label}`. Il menu usa il
  `MenuButton` di oggi; la voce `current` ha `aria-checked`.
- I task 4, 5, 7, 8 e 9 lo usano: è l'alternativa al trascinamento e
  all'hover.

**Passi:**
- [ ] Test: apre e chiude, `onSelect` viene chiamato, la voce corrente è
  segnata, Esc chiude e il fuoco torna sul bottone.
- [ ] Implementa, commit.

### Task 4: Tasks a elenco raggruppato per stato

**File:**
- Crea: `pages/tasks/CompactTaskGroups.tsx`, con test accanto
- Modifica: `pages/tasks/TasksPage.tsx`, che nel compatto mostra
  `CompactTaskGroups` sia per `view=board` sia per `view=list`
- Modifica: `pages/tasks/TaskBoard.tsx`, che esporta `useColumns` e
  `moveTask` (oggi `move()` è interno)

**Interfacce:**
- `export function moveTask(task, column, update): void` — la logica di
  `move()` di oggi, cioè la costruzione del `TaskPatch`, condivisa da
  trascinamento e menu.
- `CompactTaskGroups`:
  - un gruppo per colonna di `useColumns`, con titolo e conteggio;
  - una riga a scheda per task: titolo, codice, assegnatario e scadenza,
    aperta da un tocco con `?task=`;
  - un `RowMoreMenu` con «Sposta in…» e gli stati (quello attuale
    segnato);
  - nessuna corsia (le lanes sono una vista da schermo largo).
- La barra multipla (`BulkBar`) resta raggiungibile come oggi.

**Passi:**
- [ ] Test: nel compatto, `/p/STW/tasks?view=board` mostra i gruppi
  nell'ordine degli stati e non mostra `TaskBoard`.
- [ ] Test (Review 2): il «⋯» seguito da «Sposta in → Done» chiama la
  mutazione con lo `statusId` di Done. La riga cambia gruppo, e il
  dettaglio aperto mostra Done. Con la mutazione che fallisce compare lo
  stesso avviso del trascinamento.
- [ ] Test: largo → `TaskBoard` invariata (i test di `TaskBoard`
  esistenti).
- [ ] Implementa, giro: `pages/tasks`, `pages/task`. Commit.

### Task 5: My week per giorno

**File:**
- Crea: `pages/week/CompactWeekList.tsx`, con test accanto
- Modifica: `pages/week/MyWeekPage.tsx`, che nel compatto mostra
  `CompactWeekList` al posto di `WeekBoard` (anche nello scheletro, oggi
  `grid-cols-6`), e `pages/week/WeekBoard.tsx`, che esporta `SLOTS` e
  `toDay`

**Interfacce:**
- I sei gruppi di `SLOTS` sono «This week» e Mon–Fri. Il giorno di oggi è
  in vista all'apertura.
- Ogni riga ha un `RowMoreMenu` «Sposta a…» con i sei posti, che chiama
  `setDay.mutate({ taskId, week, day: toDay(slot) })`.
- Il reparto, che oggi sta nel `title`, nel compatto è scritto sotto il
  titolo della riga.

**Passi:**
- [ ] Test (Review 3): una task senza giorno e una di un giorno passato.
  Per entrambe il menu offre 6 posti con quello attuale segnato, e
  scegliere «Wed» chiama `setDay` con il giorno giusto.
- [ ] Test: la riga mostra il reparto come testo.
- [ ] Implementa, giro: `pages/week`, `pages/home`. Commit.

### Task 6: Home e il suo editor

**File:**
- Modifica: `pages/home/HomePage.tsx`:
  - la testata va a capo, con la legenda dei reparti sotto il titolo;
  - padding `compact:px-4`.
- Modifica: i blocchi con griglie fisse (`blocks/ReleasesBlock.tsx`,
  `blocks/WaitingCustomersBlock.tsx`, `blocks/MilestonesBlock.tsx`,
  `MyWeekBlock.tsx`). Nel compatto diventano righe a scheda: il dato
  principale in grande, due dati sotto.
- Modifica: `pages/home/HomeEditor.tsx`: nel compatto, su ogni riga, due
  bottoni «Sposta su» e «Sposta giù» da 44 px, che usano lo stesso
  `arrayMove`. Sono disabilitati ai bordi. Il trascinamento resta.
- Modifica: `apps/desktop/scripts/check-compact.mjs`, che toglie `/home`
  da `KNOWN_WIDE`.
- Test: `pages/home/HomeEditor.test.tsx`, `pages/home/HomePage.test.tsx`

**Passi:**
- [ ] Test: nel compatto, «Sposta giù» sul primo blocco lo porta secondo
  e salva lo stesso ordine che darebbe il trascinamento. Sul primo blocco
  «Sposta su» è disabilitato. Da largo i bottoni non ci sono.
- [ ] Test: nel compatto ogni blocco a griglia rende righe senza la classe
  della griglia fissa (sonda su `data-row-layout="card"`).
- [ ] Implementa, giro: `pages/home`, `pages/week`. Commit.

### Task 7: Task e richieste nel dettaglio

**File:**
- Modifica: `pages/task/TaskDetail.tsx` (`grid-cols-[88px_1fr]`),
  `pages/task/TaskHeader.tsx` e `pages/task/WorkStory.tsx`, che nel
  compatto mettono etichetta e valore uno sopra l'altro
- Modifica: i chevron solo-hover di `TaskHeader.tsx:46` e
  `pages/tasks/pickers.tsx:274` (`compact:opacity-100`)
- Modifica: `TaskMoreMenu.tsx:240`, che diventa `compact:w-auto`
- Modifica: `pages/requests/RequestDetail.tsx` (`grid-cols-[88px_…]`) e
  `pages/requests/RequestsPage.tsx`: le righe sono già a container query,
  e si controlla che a 390 px restino titolo, stato e un dato
- Test: `pages/task/TaskDetail.test.tsx`,
  `pages/requests/RequestDetail.test.tsx`

**Passi:**
- [ ] Test: nel compatto la griglia dei campi del dettaglio è a una
  colonna (sonda sulla classe) e lo stato si cambia dal suo menu. Il
  menu esiste già; si verifica che sia raggiungibile senza hover, cioè
  che il controllo non abbia `opacity-0` nel compatto.
- [ ] Stesso controllo per la richiesta.
- [ ] Implementa, giro: `pages/task`, `pages/tasks`, `pages/requests`.
  Commit.

### Task 8: Posta

**File:**
- Modifica: `pages/mail/MailPage.tsx`:
  - nel compatto l'elenco è il primo livello (già oggi sotto i 1400 px si
    vede elenco o conversazione);
  - padding `compact:px-4` (vale anche per `ReadingPane`);
  - in testa all'elenco un **selettore** con le voci della colonna della
    Posta (All mail, Important, caselle, progetti), che sostituisce il ▾.
- Modifica: `pages/mail/ReadingPane.tsx`, `MessageView.tsx` («Save to
  Drive» visibile nel compatto) e `Composer.tsx`:
  - nel compatto la risposta si apre in un **foglio a tutto schermo** con
    la stessa forma di `Dialog`: ‹ in testa, che chiude passando dalla
    conferma della bozza di oggi, e Invia;
  - `RecipientField` e `ComposeAttachments` perdono `min-w`/`max-w` fissi.
- Modifica: `layout/compact/CompactContextSheet.tsx`: `contextSheetOf`
  non restituisce più `mail`.
- Test: `pages/mail/MailPage.test.tsx`, `pages/mail/Composer.test.tsx`,
  `layout/compact/CompactContextSheet.test.tsx`

**Interfacce:**
- `export function useMailColumnEntries(): MailColumnEntry[]` — le voci
  della colonna di oggi, estratte da `MailColumn`, usate da colonna e
  selettore (lo stesso schema di `useProjectSectionEntries` della tappa 1).
- Le card delle proposte (`MailProposalCard`) non cambiano forma: si
  controlla solo che stiano nei 358 px (Review 5, Task 11).

**Passi:**
- [ ] Test: nel compatto `/mail` mostra il selettore con le stesse voci
  della colonna, nello stesso ordine; sceglierne una naviga. Il ▾ non c'è.
- [ ] Test: «Reply» nel compatto apre il foglio (`data-sheet="fullscreen"`).
  ‹ con testo scritto chiede conferma, ‹ senza testo chiude. Invia manda
  come oggi.
- [ ] Test: largo → composer in linea come oggi.
- [ ] Implementa, giro: `pages/mail`, `layout/compact`, `src/renderer/i18n`.
  Commit.

### Task 9: Chat

**File:**
- Modifica: `pages/chat/ChatPage.tsx`: nel compatto `/chat` mostra
  l'elenco dei canali, cioè il contenuto di `ChatColumn` a tutto schermo,
  con «New channel» visibile. Da lì si entra in `/chat/$channelId`, e ‹
  torna all'elenco. Vale anche per `/p/$code/chat`.
- Modifica: `pages/chat/MessageItem.tsx`, `MessageMenu.tsx`,
  `Reactions.tsx` e `ClaudeReply.tsx`:
  - nel compatto le azioni del messaggio stanno in un `RowMoreMenu` sempre
    visibile;
  - «aggiungi reazione» è visibile;
  - l'ora dei messaggi raggruppati è sempre visibile;
  - il selettore di emoji diventa `compact:w-full`.
- Modifica: `pages/chat/ChatSearch.tsx`, che toglie `w-[280px]` nel
  compatto.
- Modifica: `layout/compact/CompactContextSheet.tsx`: niente più `chat`
  né `/p/:code/chat`.
- I thread sono già fullscreen (tappa 1); si controlla soltanto.
- Test: `pages/chat/ChatPage.test.tsx`, `pages/chat/MessageItem.test.tsx`,
  `layout/compact/CompactContextSheet.test.tsx`

**Interfacce:**
- `ChatColumn` esporta il suo corpo come `ChannelDirectory`, montato sia
  dalla colonna sia dalla pagina compatta. È lo stesso componente, non
  una copia.
- `compactParentOf("/chat/abc")` resta `/chat`. Già oggi è così: si
  verifica.

**Passi:**
- [ ] Test: nel compatto `/chat` elenca gli stessi canali della colonna;
  un tocco apre il canale; il ▾ non c'è.
- [ ] Test: nel compatto ogni messaggio ha il «⋯» con le stesse azioni
  della barra a hover di oggi (rispondi nel thread, reazione, modifica ed
  elimina se è proprio).
- [ ] Implementa, giro: `pages/chat`, `layout/compact`,
  `src/renderer/i18n`. Commit.

### Task 10: Overview, Claude e una campanella sola

**File:**
- Modifica: `pages/overview/OverviewPage.tsx` (`compact:px-4`),
  `ProgressSection.tsx`, `ProjectTimeline.tsx` e `StalledSection.tsx`, che
  nel compatto diventano righe a scheda come nel Task 6.
- Modifica: `pages/claude/ClaudePage.tsx` e `ConversationList.tsx`:
  - le righe a scheda perdono le colonne fisse (`w-[104/200/72/132/168px]`);
  - il pannello laterale della conversazione (`w-[360px]`) nel compatto
    usa `DetailPanel` fullscreen;
  - i popover da 320 px diventano `compact:w-[calc(100vw-32px)]`;
  - `contextSheetOf` non restituisce più `claude` (le voci della colonna
    vanno in un selettore come per la Posta, se ne ha; altrimenti basta
    l'elenco).
- Modifica: `layout/compact/CompactShell.tsx` e `ProjectSectionPills.tsx`
  (campanella):
  - la testata del progetto non mostra più `ProjectBell`;
  - le iscrizioni agli avvisi del progetto si aprono da un «⋯ Progetto»
    in testa, cioè `ProjectAlerts` con la variante `trigger="more"`, che
    mostra lo stesso menu di oggi da un'icona ⋯.
  - Resta una sola campanella, quella delle notifiche.
- Modifica: `layout/ProjectAlerts.tsx`, che riceve la prop
  `trigger?: "bell" | "more"`.
- Test: `pages/overview/OverviewPage.test.tsx`,
  `pages/claude/ClaudePage.test.tsx`,
  `layout/compact/ProjectSectionPills.test.tsx`,
  `layout/ProjectAlerts.test.tsx`

**Passi:**
- [ ] Test: nel compatto su `/p/STW/overview` c'è un solo bottone con
  l'etichetta delle notifiche nella testata, mentre il «⋯» del progetto
  apre lo stesso menu di iscrizioni di oggi. Da largo `ProjectAlerts` è
  ancora la campanella nella colonna.
- [ ] Test: nel compatto le righe di `ConversationList` non hanno colonne
  fisse (sonda `data-row-layout="card"`) e il pannello laterale è
  `data-mode="fullscreen"`.
- [ ] Implementa, giro: `pages/overview`, `pages/claude`, `layout`,
  `layout/compact`, `src/renderer/i18n`. Commit.

### Task 11: check:compact allargato e documentazione

**File:**
- Modifica: `apps/desktop/scripts/check-compact.mjs`
- Modifica: `apps/desktop/README.md`, `docs/plans/integrazione-registro-rimandi.md`
  e la sezione delle tappe del design (cosa è fatto)

**Le aggiunte allo script:**
- **Rotte nuove, con id presi dal seme:**
  - `/home?view=week`
  - `/p/STW/tasks?view=board`
  - `/p/STW/requests?request=<id>`
  - una mail aperta (`/mail/<threadId>` con una proposta, Review 5)
  - un canale (`/chat/<channelId>`) e un thread aperto (`?thread=<id>`)
  - `/claude/<id>`
  - `/p/STW/chat/<channelId>`
- **Fogli aperti con un clic:** la risposta a una mail e Claude dalla
  testata.
- **Controllo nuovo che fa fallire:** ogni campo visibile (`input`
  scrivibile, `textarea`, `[contenteditable=true]`) con
  `getComputedStyle().fontSize < 16` viene stampato e fa fallire la rotta.
- **Indicatore** (non fa fallire): gli elementi con `opacity: 0` che sono
  bottoni.
- `KNOWN_WIDE` resta solo con le rotte delle tappe 3–5.

**Passi:**
- [ ] Lancia lo script con `preview:web` acceso: tutte le rotte della tappa
  passano.
- [ ] Prepara gli screenshot a 390×844 di:
  - Home e Home in modifica;
  - My week;
  - Tasks;
  - una task aperta e una richiesta aperta;
  - Posta: elenco, conversazione con proposta, foglio di risposta;
  - Chat: canali, canale, thread;
  - Overview;
  - Claude: elenco, conversazione e riquadro.

  Vanno a 46.
- [ ] Registro: chiudi le voci di Home, campanelle, Pro Max e Claude-soglia.
  Restringi la voce delle colonne provvisorie a quelle rimaste (Calendario,
  Drive, Automazioni, Preferenze, Admin, Docs e Settings del progetto).
- [ ] Commit, PR verso main, numero e riassunto a 46.

## Fuori da questa tappa (restano nel registro)

- **L'azione principale dei dialoghi in testa al foglio.** Vuole una prop
  dichiarata dai chiamanti: la propongo per la tappa 5, che tocca la
  maggior parte dei dialoghi di configurazione.
- **Lo stato locale delle pagine quando si attraversa la soglia.** Con il
  Task 1 si salvano Claude e i fogli globali. La pagina si rimonta ancora,
  ma l'indirizzo e il pannello aperto restano.

## Come è andata (scostamenti dal piano, 11–12 dic)

Decisi in esecuzione o dopo la review indipendente della #209:

- **Task 3:** `RowMoreMenu` prende `groups` (gruppi con intestazione), non
  voci con separatori.
- **Task 4:** al posto di `moveTask` c'è `statusPatchFor(task, column)`,
  condiviso da board e «⋯», con gli stessi annunci (`board-announcer`). La
  barra delle azioni multiple NON resta raggiungibile: la selezione era solo
  Maiusc/⌘ + clic nell'elenco, che il compatto sostituisce. «Group by» e
  «Lanes» sono nascosti nel compatto (lì non fanno nulla); la selezione
  multipla al tocco è nel registro dei rimandi.
- **Task 5:** `CompactWeek` sta in `WeekBoard.tsx` (un file a sé avrebbe
  importato `WeekBoard`, che importa lui). Il menu dei giorni dice «Sposta
  a…», quello degli stati «Sposta in…».
- **Task 7:** la colonna delle etichette da 88 px resta (a 390 px ci sta);
  i campi sono bersagli da 44 px e la freccia è sempre visibile. Il chevron
  di `pickers.tsx:274` non è toccato: è dell'elenco largo, che nel compatto
  non c'è.
- **Task 8:** niente `useMailColumnEntries`: i filtri già in testa
  all'elenco (importanza, progetto, nessun progetto) fanno da selettore,
  più la scelta della casella con più caselle; «Clear filters» azzera anche
  la casella. La risposta prende il posto della conversazione (la forma che
  la Posta ha già sotto i 1400 px), non un foglio nuovo. Approvato da 46.
- **Task 2:** la regola dei 16 px esclude `text-lg` e oltre e le misure
  arbitrarie da `text-[16px]` a `text-[48px]` (il titolo dei Docs è
  `text-[28px]`).
- **Task 11:** `check:compact` ha anche il caso dei tre messaggi corti
  raggruppati (il «⋯» non sborda sul messaggio dopo) e non salta più il
  controllo della barra in basso quando una pagina mette da sé il fuoco in
  un campo.

