# Il sito comodo dal telefono, tappa 3: pianificare — piano

> **Per chi esegue:** un task alla volta, test prima del codice
> (superpowers:test-driven-development), commit a fine task. I passi usano le
> caselle (`- [ ]`).

**Obiettivo:** sotto i 900 px si pianifica davvero, nelle due Planning
(personale `/planning` e di progetto `/p/:code/planning`) e nel Calendario.
Si sceglie dove va una task e si crea o sposta un evento con un tocco, mai
trascinando. Valgono le 9 regole del formato compatto.

**Architettura:**
- Si riusano i pezzi delle tappe 1 e 2: `useCompact`, `compact:`,
  `RowMoreMenu`, `DetailPanel` fullscreen e `check:compact`. I campi sono
  già a 16 px per la regola unica.
- Planning: nel compatto c'è una vista a sé, `CompactPlanning`, una
  settimana alla volta (vedi la decisione A). Usa gli stessi dati e la
  stessa `plan()` della griglia: `usePlanTask` con Annulla, i rifiuti del
  server e «Try again».
- Calendario: nel compatto la vista giorno è quella d'ingresso, il mese è un
  selettore, e lo spostamento passa da «Move to…» (`MoveToDialog`, che c'è
  già) e dall'editor (`EventEditor`, che sposta già cambiando data e ora).

**Stack:** come le tappe 1 e 2.

**Spec:** `docs/plans/2026-12-10-web-mobile-design.md`, «Le schermate»
(Planning, Calendario) e le regole del formato compatto.

## Due punti del design che non reggono contro il codice: da decidere

**A. La Planning non ha giorni.** La griglia è persone × **settimane**: si
pianifica il `plannedWeek` della task, e il giorno esiste solo come
sistemazione personale in My week (`useSetDay`). «Un giorno alla volta»
vorrebbe dire inventare un dato che il modello non ha.
- Proposta (consigliata): nel compatto **una settimana alla volta**.
  - In testa un selettore delle settimane (corrente e 7 dopo, come il menu
    «Plan» di oggi), a pillole che scorrono di lato dentro il loro riquadro
    (`data-scroll-x`), con ‹ › e «This week».
  - Sotto, le persone una sotto l'altra: nome, barra del carico di quella
    settimana e le sue task come righe a scheda.
  - «To plan» è un elenco a sé, aperto da un bottone in testa con il
    conteggio.
  - Ogni task ha «⋯ → Plan for…», che apre il menu di oggi (`PlanMenu`:
    prima la persona, poi la settimana, più «Back to To plan») come foglio a
    tutto schermo.
- Alternativa: aggiungere i giorni alla Planning. È un cambio di modello e
  di prodotto, fuori da questa tappa.

**B. Il Calendario non ha una vista agenda.** Ci sono giorno, settimana e
mese.
- Proposta (consigliata): nel compatto si parte dalla **vista giorno**.
  - Il mese si sceglie con `MiniMonth` in un foglio, aperto dalla data nel
    titolo della barra degli strumenti.
  - Settimana e mese restano raggiungibili: la settimana a 390 px sta (7
    colonne da 49 px, strette ma senza scorrimento), il mese pure.
- Alternativa: una vista agenda nuova (elenco degli eventi giorno per
  giorno). È più lavoro; la propongo per dopo, se dal telefono vero la
  vista giorno non basta.

## Vincoli globali

- **Sopra i 900 px niente cambia.** I test esistenti restano verdi. Ogni
  forma nuova sta dietro `useCompact()` o `compact:`.
- **Mutazioni:** quelle di oggi, niente API nuove.
  - Planning: `usePlanTask` tramite la `plan()` di `PlanningPage`, con
    Annulla e `planRefusalOf`.
  - Calendario: `useMoveEvent`, `applyEdits`, `useCreateEvent` e
    `SeriesScopeDialog` per le serie.
- **Stringhe:** quelle nuove vanno in tutte le locali, e nel giro entra
  `src/renderer/i18n`.
- **Test:** da `apps/desktop`, con i percorsi letterali; dopo un fix si
  lancia il file intero. Lint e test in catena prima del push, commit con
  percorsi espliciti.
- **`check:compact`:** fa fallire scorrimento di lato, barra mancante,
  campi sotto i 16 px e fogli rotti. Le due Planning escono da
  `KNOWN_WIDE`.

## Da guardare in review

1. **Planning, una task pianificata dal «⋯» per una settimana non in
   vista:** la task sparisce dalla settimana mostrata e un messaggio lo
   dice, con «Undo» come nella griglia. Undo la riporta → test nel Task 2.
2. **Planning, un rifiuto del server** (ad esempio la persona non è nel
   progetto): stesso messaggio della griglia, e la task resta dov'era →
   test nel Task 2.
3. **Planning di progetto con righe in sola lettura** (chi non ha
   `planning.others`): sulle task degli altri non c'è il «⋯», sulle proprie
   sì → test nel Task 2.
4. **Calendario, spostare un evento di una serie:** «Move to…» chiede «solo
   questo o tutta la serie» come il trascinamento → test nel Task 4.
5. **Calendario, evento aperto da un link (`?event=`) e poi ‹:** si torna
   alla vista del giorno, non fuori dall'app. Chiudere torna indietro come
   gli altri pannelli (`useCloseToParent`) → test nel Task 4.

---

### Task 1: La settimana compatta della Planning (sola lettura)

**File:**
- Crea: `pages/planning/CompactPlanning.tsx` e il suo test
- Modifica: `pages/planning/PlanningPage.tsx`. Nel compatto monta
  `CompactPlanning` al posto di `Unplanned` + `PeopleGrid`; testata con
  `compact:pl-4` e i margini da telefono.
- Modifica: `apps/desktop/scripts/check-compact.mjs`, che toglie `/planning`
  e `/p/STW/planning` da `KNOWN_WIDE`.

**Interfacce:**
- `CompactPlanning` riceve dalla pagina ciò che oggi passa a griglia e
  pool:
  - le persone (righe) e i loro carichi;
  - le task per persona e settimana;
  - il pool;
  - la settimana scelta (stato della pagina, lo stesso `offset`);
  - `openPlanMenu`, `onOpen`;
  - le regole di sola lettura (`planBlock` e `can`).
- Il selettore delle settimane:
  - un `nav` di pillole da 44 px dentro un riquadro `data-scroll-x`;
  - la scelta attiva è portata in vista;
  - ‹ è spento prima della settimana corrente, come oggi.
- Una persona è un blocco: intestazione (nome e barra del carico, la stessa
  `LoadBar`) e righe a scheda (codice, titolo, taglia; un tocco apre la task
  con `?task=`).

**Passi:**
- [ ] Test: nel compatto `/planning` (Giulia) mostra un blocco per persona
  della settimana corrente, nello stesso ordine delle righe della griglia,
  e nessuna `[data-planning-grid]`.
- [ ] Test: scegliere la settimana dopo cambia le task mostrate, come la
  colonna della griglia per quella settimana.
- [ ] Test: largo, la griglia di sempre.
- [ ] Implementa e commit.

### Task 2: «To plan» e «Plan for…» col tocco

**File:**
- Modifica: `pages/planning/CompactPlanning.tsx`, `PlanMenu.tsx` (nel
  compatto è un foglio a tutto schermo: `fixed inset-0`, aree sicure,
  righe da 44 px) e `PlanningPage.tsx`, che passa `plan()` già con Annulla
  e rifiuti.
- Test: `pages/planning/CompactPlanning.test.tsx`

**Interfacce:**
- In testa c'è un bottone «To plan (N)» che apre l'elenco del pool a tutto
  schermo (`DetailPanel` fullscreen, ‹ per tornare), con gli stessi gruppi
  di `Unplanned`.
- Ogni riga, nel pool e nelle persone, ha un `RowMoreMenu` con «Plan for…»,
  che apre `PlanMenu` per quella task. Nelle righe pianificate c'è anche
  «Back to To plan».
- Il «⋯» non c'è dove la griglia non permetterebbe di trascinare: stessa
  regola di `PlanChip` (`editable`).

**Passi:**
- [ ] Test (Review 1): «⋯ → Plan for… → Laura → W44» chiama `usePlanTask`
  con quella persona e quella settimana. La riga esce dalla settimana in
  vista, il messaggio ha «Undo», e Undo la riporta.
- [ ] Test (Review 2): con `failNext("planTask")`, o con un rifiuto del
  server finto, compare lo stesso messaggio della griglia e la riga resta.
- [ ] Test (Review 3): progetto, chi non ha `planning.others` vede il «⋯»
  solo sulle proprie task.
- [ ] Test: «To plan (N)» apre l'elenco; «Plan for…» da lì pianifica.
- [ ] Implementa, giro (`pages/planning`, `pages/week`,
  `src/renderer/i18n`), commit.

### Task 3: Calendario, la vista giorno e il mese come selettore

**File:**
- Modifica: `pages/calendar/CalendarPage.tsx`. Nel compatto la vista di
  partenza è `day`, se l'indirizzo non dice altro. La vista che si sceglie
  resta nell'indirizzo come oggi.
- Modifica: `pages/calendar/calendarParams.ts`. `resolveCalendar` prende il
  default per formato; `calendarSearch` non scrive la vista quando è quella
  di partenza del formato.
- Modifica: `pages/calendar/CalendarToolbar.tsx`:
  - nel compatto la data del titolo è un bottone che apre `MiniMonth` in un
    foglio; scegliere un giorno ci naviga e chiude il foglio;
  - le altre parti della barra: bersagli da 44 px e margini da telefono.
- Modifica: `layout/compact/CompactContextSheet.tsx`, che toglie
  `calendar` (la colonna del Calendario era il ▾).
- Test: `pages/calendar/Calendar.test.tsx` (o un `CalendarCompact.test.tsx`
  nuovo)

**Passi:**
- [ ] Test: nel compatto `/calendar` è in vista giorno su oggi; largo resta
  in vista settimana.
- [ ] Test: il titolo apre il mese; toccare il 27 porta a
  `?date=2026-10-27` e chiude il foglio; il ▾ non c'è.
- [ ] Implementa, giro, commit.

### Task 4: Calendario, creare e spostare senza trascinare

**File:**
- Modifica: `pages/calendar/CalendarGrid.tsx`. Nel compatto il «⋯» del
  blocco è sempre visibile e da 44 px, anche sui blocchi sotto i 30 minuti
  (`compact:opacity-100`). Se il blocco è troppo basso, il «⋯» va nel
  dettaglio (vedi sotto).
- Modifica: `pages/calendar/EventDetail.tsx`. Accanto a «Edit» c'è «Move
  to…», che apre `MoveToDialog`. Così si sposta dal dettaglio, che nel
  compatto è a tutto schermo.
- Modifica: `pages/calendar/CalendarPage.tsx`. La chiusura del dettaglio
  passa da `useCloseToParent` nel compatto (era nel registro, per la tappa
  3); largo resta il `setSearch` di oggi, con il ritorno del fuoco.
- Modifica: `pages/calendar/EventEditor.tsx` e `MoveToDialog.tsx`, che nel
  compatto perdono le larghezze fisse dei campi (`w-40`, `w-28`, `w-32`,
  `w-[140px]`, `w-36`). Sono già fogli grazie a `Dialog`.
- Il «New meeting» della barra c'è già ed è da 44 px: si crea da lì, senza
  disegnare sulla griglia.

**Passi:**
- [ ] Test: nel compatto, dal dettaglio di `ev-aud-go-live-sofia`, «Move
  to…» con un orario nuovo chiama `useMoveEvent` e l'evento cambia posto.
  Annulla lo riporta.
- [ ] Test (Review 4): per un evento di una serie «Move to…» passa da
  `SeriesScopeDialog`.
- [ ] Test (Review 5): aperto da `/calendar?event=…` come prima voce, ‹ →
  `/calendar` in vista giorno di quel giorno, nessuna voce aggiunta. Aperto
  dalla vista giorno → `history.back()`.
- [ ] Test: «New meeting» nel compatto apre l'editor a tutto schermo, e i
  campi data e ora non hanno larghezze fisse.
- [ ] Implementa, giro (`pages/calendar`, `layout`), commit.

### Task 5: check:compact, registro, screenshot

**File:** `apps/desktop/scripts/check-compact.mjs`, `apps/desktop/README.md`,
`docs/plans/integrazione-registro-rimandi.md`, la sezione delle tappe del
design.

**Le aggiunte allo script:**
- Rotte nuove: `/calendar?view=day`, `/calendar?event=ev-aud-go-live-sofia`
  e `/calendar?view=month`.
- Fogli:
  - l'editor dell'evento («Edit» dal dettaglio);
  - «Move to…»;
  - «New meeting»;
  - il mese della barra;
  - «To plan» e «Plan for…» nella Planning.
- Le due Planning fuori da `KNOWN_WIDE`.

**Passi:**
- [ ] `check:compact` verde, con `preview:web` acceso.
- [ ] Screenshot a 390×844: Planning personale e di progetto, «To plan»,
  «Plan for…», Calendario giorno, mese aperto, evento aperto, editor e
  «Move to…».
- [ ] Registro: chiudi «Pagine larghe» per le Planning e «Chiusura che
  torna indietro: Calendario». Aggiungi quello che resta (ad esempio la
  vista agenda, se B resta com'è).
- [ ] PR verso main, numero e screenshot a 46.
