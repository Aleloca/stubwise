# Il sito comodo dal telefono, tappa 5: configurare — piano

> **Per chi esegue:** un task alla volta, test prima del codice
> (superpowers:test-driven-development), commit a fine task. I passi usano le
> caselle (`- [ ]`).

**Obiettivo:** sotto i 900 px si usano davvero Preferenze, Admin, Settings
del progetto, Cassaforte (`/vault`, Credentials del progetto, la pagina a sé
`vault.html`) e le pagine d'ingresso. È l'ultima tappa: `check:compact`
misura i 44 px e fa fallire su **tutte** le rotte e su tutti i fogli, e
`KNOWN_WIDE` sparisce perché non resta niente di largo.

**Architettura:**
- Si riusano i pezzi delle tappe 1–4: `useCompact`, la variante `compact:`,
  `RowMoreMenu`, `DetailPanel` a tutto schermo, `data-scroll-x`, la regola
  dei 16 px, gli stili condivisi con `compact:min-h-11 compact:min-w-11`
  e `check:compact`.
- Nessuna azione nuova, nessuna logica toccata. Cassaforte e ingresso
  cambiano **solo classi** (layout e misure). Le due cose che toccano un
  comportamento sono qui sotto, in «Decisioni chieste», e non si fanno
  senza un sì.
- Le tabelle diventano schede (regola 6), come nelle tappe 2–4.

**Stack:** come le tappe 1–4.

**Spec:** `docs/plans/2026-12-10-web-mobile-design.md`, «Le schermate»
(Preferenze, Admin, Settings; Login & co.; Cassaforte) e le regole del
formato compatto. Registro: `docs/plans/integrazione-registro-rimandi.md`,
sezione «Il sito comodo dal telefono».

## Cosa ho trovato a 390×844 (sopralluogo del 14 dic, prototipo, come Roberta)

Ho misurato ogni sezione e ogni dettaglio raggiungibile: scorrimento di
lato, campi sotto i 16 px, bottoni sotto i 44 px.

- **Nessuna rotta di Preferenze, Admin e Settings scorre di lato**, e
  nessun campo è sotto i 16 px: la tappa 1 ha già dato la larghezza. Il
  lavoro è sui bersagli e su tre righe a colonne che a 390 px si schiacciano.
- **Preferenze**
  - Notifiche: 553 bersagli sotto i 44 px. Gli interruttori App/Phone sono
    32×18 senza etichetta collegata; Expand all / Collapse all sono a 32;
    il «⋯» del progetto è a 32.
  - Security: Rename e «⋯» delle passkey e Sign out delle sessioni a 28.
  - Claude Code: i quattro Copy a 47×28.
  - Account, Tokens, Look: reggono (Change email… a 32).
- **Admin**
  - People, Departments, Plugins, Webhooks, Servers, Repositories: reggono.
  - **Roles**: la riga è una griglia a colonne fisse e il **nome del ruolo
    sparisce** (si legge «Preset36 permissions»). I «⋯» sono a 28, «49
    memberships» a 18.
  - **AI → Providers**: la riga del provider si sovrappone (stato, test,
    percentuali una sopra l'altra) e le tab Providers · Models · Automation ·
    Budget & language · Usage sono tagliate a destra senza scorrere. Maniglie,
    «⋯» e interruttori a 28–32.
  - Person detail: «⋯» a 32, Show all / Link a git email / Link a 28.
  - Who can: le due tab a 28 e i due selettori a 27.
  - Changelog: «Made with Claude» a 28, «Show details» a 18.
  - Git accounts, Google, Plugin detail: «⋯» a 28.
  - Webhook detail: gli interruttori degli eventi a 32×18 (23 in tutto).
  - Storage, API keys: un interruttore a 32×18.
  - `/admin/servers/SRV-*`: regge (sistemato con la tappa 4).
- **Settings del progetto**
  - Members, Usage, Repositories, Plugins, Archive, AI: reggono. In Usage i
    totali a tre colonne si troncano («22,791,…»).
  - Statuses: «Move» a 32 e la famiglia a 32.
  - Integration: i quattro Copy a 47×28.
  - Automations, General, Clients, API keys: interruttori a 32×18.
  - Changelog: «Made with Claude» a 28.
- **Cassaforte `/vault`** e **Credentials** (`/p/ACQ/credentials`): le
  righe hanno colonne fisse (progetto · nome · utente · URL) e la pagina
  scorre a 741 px (677 nel progetto). Le pillole dei progetti sono a 32 e i
  nomi sono link a 20. Il dettaglio (`?credential=`) è già a tutto schermo
  e si legge. Ha ‹ e anche «Close», come sul Mac.
- **`vault.html`** (provata con le risposte del server simulate: non
  attivata, senza chiave, chiave confermata × setup, recover, pair,
  passkeys): una colonna da 432 px, niente scorre e i campi sono a 16. I
  bottoni sono a 32 di altezza e i link in fondo (Back to Stubwise ·
  Credential vault · Use the recovery kit · Passkeys) sono a 18.
- **Ingresso** (login dopo «Sign out», reset password, invito, login
  desktop, ritorno da Google, cambio email): colonna singola, niente sotto
  i 44 px fuori dal riquadro «Prototype only», campi a 16. Da coprire nel
  controllo anche il passo del secondo fattore e un invito valido.
- **Il ▾ del titolo** (`CompactContextSheet`) è ancora la strada per le
  sezioni di Preferenze, Admin e Settings.
- **Le tappe 1–3 con i 44 px severi**: girando `check:compact` con la
  misura dei 44 px ovunque, falliscono **35 controlli**. In breve:
  - Home: azioni della proposta a 28, «Hide what Stubwise read» a 16, righe
    delle task nei riquadri a 18–20, le tab Assigned/Delegated/Following a
    28.
  - Posta: Refresh a 16; Reply / Reply all / Forward / «⋯» a 32; allegati a
    18–28. Nel foglio di risposta: tipo, mittente, Cc e × dei destinatari a
    18–24.
  - Chat: le righe dei canali a 28, New channel a 24, reazioni a 24, la
    testata del canale a 32–34.
  - Calendario: ‹ › a 32, Day/Week/Month a 26, i giorni del mese a 24, gli
    eventi della giornata a 18–36. Nell'editor: durata, progetto e promemoria
    a 36, × dei partecipanti a 20.
  - Claude: chip a 28, suggerimenti a 40, i tre strumenti del compositore a
    32.
  - Projects e Filters: filtri a 32, Pin/Unpin a 32.
  - Tasks: List/Board/Timeline e Add a filter a 28, titolo e taglia della
    task aperta.
  - Overview, Planning, Requests: righe-link delle task a 18–20, Status a
    32.
  - Editor della Home: «Move» a 32.
  - **Più un difetto dello script**: con un foglio aperto (Claude, palette)
    misura anche la pagina sotto, quindi «Claude dalla testata» e «palette»
    falliscono per i bottoni della Home.

## Decisioni chieste (le porti tu all'utente)

### A. L'azione principale dei dialoghi in testa al foglio

**Oggi.** Nel compatto ogni `Dialog` è un foglio a tutto schermo: ‹ in
testa chiude, il piede (Cancel · azione) sta in fondo e resta a vista mentre
il corpo scorre. Il chiamante passa il piede come contenuto libero (104
file usano `Dialog`).

**Il problema vero** non è la posizione in sé ma la tastiera. Il foglio è
`fixed inset-0`: con la tastiera di iOS aperta il piede finisce sotto la
tastiera, e per salvare bisogna chiuderla. Nei moduli di configurazione
(nome, email, URL, chiave) è il caso normale.

**Le strade:**

1. **Azione in testa (la proposta del design).** Nel compatto ‹ a sinistra
   e l'azione principale a destra nella testata, come i fogli di iOS
   (Annulla · Fine).
   - Pro: sempre a vista, tastiera o no; è il gesto che chi usa un iPhone
     si aspetta.
   - Contro: `Dialog` non sa qual è l'azione principale. Serve una prop
     (`primaryAction: { label, onClick, disabled, busy, tone }`) e ogni
     chiamante va riscritto. Sono 104 file: farlo solo nei dialoghi di
     configurazione lascia due comportamenti diversi nell'app. Lo stato del
     bottone (disattivo, in corso, pericoloso) sta oggi nel piede di ogni
     chiamante e andrebbe spostato. Sul Mac l'azione resta in fondo, quindi
     ogni dialogo ha due posti in cui disegnarla. Rischio alto di dialoghi
     dimenticati per strada.
2. **Il piede segue la tastiera (consiglio questa).** Nessuna prop: nel
   compatto `Dialog` prende l'altezza da `visualViewport` (lo legge già
   `useSoftKeyboard`). Con la tastiera aperta il foglio si accorcia e il
   piede resta appena sopra la tastiera.
   - Pro: un solo file e nessun chiamante toccato. Vale per tutti i 104
     dialoghi, anche quelli futuri. Sul Mac non cambia niente.
   - Contro: l'azione resta in fondo, non in testa come in iOS. Su un
     modulo lungo, a tastiera aperta resta poco spazio per il corpo (il
     corpo scorre già da solo). Su Safari di iPhone si prova solo dal
     telefono vero: Playwright non apre la tastiera.
3. **Lasciare com'è** e chiudere la voce del registro come limite
   accettato.
   - Pro: zero lavoro.
   - Contro: resta il «chiudi la tastiera per salvare».

**La mia proposta: la 2.** Risolve il problema per tutti i dialoghi
cambiando un solo file. Se dal telefono vero l'azione in fondo non basta,
la 1 resta possibile dopo e parte dai dialoghi di configurazione. La 2 la
metto come Task 8, da fare solo col tuo sì. Senza un sì il Task 8 non si
fa e la voce resta nel registro.

### B. Il ‹ della credenziale torna indietro nella cronologia

Il registro rimanda alla tappa 5 «Chiusura che torna indietro:
credenziali». `?credential=` e `?pending=` oggi chiudono col proprio
`setSearch`. `useCloseToParent` li farebbe chiudere col «indietro», come gli
altri pannelli. Tocca solo la navigazione (nessuna chiave, nessun
permesso), ma è un cambio di comportamento in un file della Cassaforte, e
la tua regola dice «solo layout». **Propongo di farlo**, con un test per
`?credential=` e uno per `?pending=` (Task 5, passo opzionale). Se dici no,
la voce resta nel registro.

## Vincoli globali

- Sopra i 900 px non cambia niente: ogni classe nuova ha la variante
  `compact:`, oppure sta dietro `useCompact()`.
- Ciò che il Mac non fa, non lo fa neanche il telefono.
- Cassaforte (`pages/vault/`, `vaultPage/`) e ingresso (`pages/entry/`):
  solo classi. Nessun cambio a richieste, worker, stati, testi o
  permessi. `vaultPage/architecture.test.ts` resta verde (la pagina a sé non
  importa niente dell'app: le misure si scrivono lì, non si importano).
- I 44 px: `compact:min-h-11` / `compact:min-w-11` (il `min-*` batte `h-*`
  senza variante). Un interruttore si tocca anche dalla sua etichetta con
  `label for`: se ce l'ha basta quella (regola già nello script).
- I test happy-dom non misurano il CSS: le misure le fa `check:compact`.
  Nei test di comportamento non si asserisce una classe di misura.
- Macchina carica: `--no-file-parallelism`, pochi file per volta; mai
  `ArchivedHidden.test.tsx`.

## Da guardare in review

1. Un interruttore da 44 px **senza** etichetta collegata: a 390 px una
   riga di Notifiche ne ha due (App, Phone) più la descrizione. Le due
   colonne devono restare allineate sotto le intestazioni App / Phone.
2. La riga del ruolo e quella del provider a schede: il nome deve restare
   leggibile anche con «Legacy Member» o «Backup Max» (nomi lunghi del
   seme).
3. Le schede della Cassaforte: la credenziale senza URL, o senza utente,
   non lascia un buco.
4. Le pagine d'ingresso dentro `check:compact`: senza barra in basso (lì
   non c'è), ma con le aree sicure: il logo non sta sotto la tacca.
5. I fogli misurati da soli: col foglio aperto lo script non deve più
   contare i bottoni della pagina sotto, ma deve contare quelli del foglio.

---

## Task 1: `check:compact` severo ovunque, con le rotte della tappa 5

**File:**
- Modifica: `apps/desktop/scripts/check-compact.mjs`

**Cosa:**
- Togli `STRICT_TARGETS` e `KNOWN_WIDE`: ogni rotta e ogni foglio misura i
  44 px e fallisce.
- Dichiarazione per gli elementi piccoli legittimi: `data-touch-exempt`
  (come `data-scroll-x` per lo scorrimento). L'unico uso previsto: i blocchi
  degli eventi nella griglia oraria del Calendario (giorno e settimana), la
  cui altezza **è** la durata. Ogni uso porta un commento col perché.
- Nei fogli misura solo il foglio in cima (l'ultimo `[role=dialog]`,
  `[role=menu]`, `[data-mode=fullscreen]` o `#claude-panel` aperto), non la
  pagina sotto.
- Rotte della tappa 5 in `ROUTES_AS` (Roberta): le 6 sezioni di Preferenze;
  le 15 sezioni di Admin più `people/p-giulia`, `people/invites/inv-1`,
  `roles/role-developer`, `plugins/plg-superpowers`, `webhooks/wh-seed`,
  `servers/SRV-1`; le 13 sezioni di Settings (AUD, ACQ, STW, MKX, come nei
  test); `/vault`, `/vault?credential=cred-acq-aruba`, `/vault?pending=1`,
  `/p/ACQ/credentials`, `/p/ACQ/credentials?credential=cred-acq-stripe`; e
  `/preferences`, `/admin`, `/p/AUD/settings` (il primo livello, Task 3).
- **Ingresso**, un blocco a sé (senza `main[data-zone=work]` né barra in
  basso): «Sign out» da Altro, poi login, il passo del secondo fattore
  (password e codice dal riquadro del prototipo), un invito valido
  («pending» dal riquadro), reset non valido, `desktop-login`,
  `desktop-google`, `email-change`. Misura: scorrimento, 16 px, 44 px (fuori
  da `[data-prototype-only]`) e il logo sotto `env(safe-area-inset-top)`.
- **`vault.html`**, un blocco a sé: `context.route("**/api/**")` con le tre
  risposte del sopralluogo (`/api/auth/me`, `/api/vault/status`,
  `/api/me/security`; tutto il resto 404), per tre stati × quattro pagine.
  Misura come l'ingresso; i link della navigazione in fondo contano come
  bottoni.
- Screenshot nuovi in `SHOTS_OF`: preferenze-notifiche, admin-persone,
  admin-ruoli, admin-ai, impostazioni, impostazioni-consumi, cassaforte,
  credenziale, login, secondo-fattore, vault-html-setup.

- [ ] **Passo 1:** script modificato, lanciato contro `preview:web`.
  Atteso: **rosso**, con l'elenco del sopralluogo qui sopra (è la prova che
  la misura c'è). Salva l'uscita nel workspace.
- [ ] **Passo 2:** commit dello script (rosso dichiarato nel messaggio: lo
  rendono verde i Task 2–7).

## Task 2: le tappe 1–3 a 44 px

**File** (quelli che la misura indica; elenco di partenza):
- Stili condivisi prima: i bottoni-link delle righe task (`TaskLink` o
  equivalente usato da Home, Overview, Planning, Requests), il segmentato
  (`List/Board/Timeline`, `Day/Week/Month`), i bottoni-icona da 32 della
  testata di Posta, Chat e Calendario.
- Poi per schermata: `pages/home/*` (proposte, tab dei riquadri, editor
  Move), `pages/mail/*` (barra Reply, allegati, Refresh, foglio di
  risposta), `pages/chat/*` (righe dei canali, testata, reazioni),
  `pages/calendar/*` (‹ ›, giorni del mese, dialogo dell'evento),
  `pages/claude/*` (chip, suggerimenti, strumenti del compositore),
  `pages/projects/*` e `pages/filters/*` (Pin), `pages/tasks/*` e
  `pages/task/*` (titolo, taglia).
- `data-touch-exempt` sui blocchi orari del Calendario (vedi Task 1).

**Come:** come nella tappa 4. `compact:min-h-11 compact:min-w-11` sugli
stili; le righe-link diventano alte 44 (la riga intera è il bersaglio). I
chip senza etichetta collegata li allarga il bottone, non il disegno
(`compact:min-h-11` con la pastiglia centrata).

- [ ] **Passo 1:** per ogni gruppo, la rotta di `check:compact` rossa (dal
  Task 1), poi il fix, poi la rotta verde.
- [ ] **Passo 2:** i file di test delle schermate toccate, interi, a pochi
  per volta (`--no-file-parallelism`).
- [ ] **Passo 3:** confronto degli screenshot delle tappe 1–3 prima e dopo:
  nessun layout rotto. Commit.

## Task 3: Preferenze, Admin e Settings — le sezioni come primo livello

**File:**
- Modifica: `router.tsx` (`PreferencesLanding`, l'indice di Admin, il
  `Navigate` di `/p/$code/settings`): nel compatto mostrano l'elenco delle
  sezioni invece di saltare alla prima. Sopra i 900 px saltano come oggi.
- Crea: `layout/compact/CompactSectionList.tsx`: le voci della colonna di
  oggi (le stesse di `PersonalColumn` / `ProjectColumn`, con gli stessi
  permessi), a righe da 44 px. Riusa i loro elenchi: nessuna voce nuova.
- Modifica: `layout/compact/CompactContextSheet.tsx` (`WITH_COLUMN` perde
  `preferences` e `admin`; la regola del progetto perde `settings`) e
  `layout/compact/compactRoutes.ts` (`/preferences/x` → `/preferences`,
  `/admin/x` → `/admin`, `/p/C/settings/x` → `/p/C/settings`; il
  `/p/C/settings` nudo → `/projects`, come oggi le pillole).
- Test: `layout/compact/compactRoutes.test.ts` (la tabella), nuovo
  `layout/compact/CompactSectionList.test.tsx`.

**Test (prima):**
- `compactParentOf("/admin/roles") === "/admin"`,
  `compactParentOf("/preferences/look") === "/preferences"`,
  `compactParentOf("/p/AUD/settings/members") === "/p/AUD/settings"`.
- Compatto, `/admin` come Roberta: un link per sezione visibile (People …
  Repositories), nessun ▾ nel titolo; tocco su Roles → `/admin/roles`.
- Compatto, `/p/AUD/settings` come Giulia: solo le sezioni che vede (le
  stesse della colonna).
- Largo, `/preferences`: va a `/preferences/notifications` come oggi.

## Task 4: Preferenze, Admin e Settings — bersagli e righe

**File:** quelli del sopralluogo:
- `pages/preferences/`: `NotificationsSection`, `SubscriptionRow`,
  `GroupMenu`, `SecuritySection`, `ClaudeCodeSection`, `AccountSection`.
- `pages/admin/`: `RolesPage`, `RoleEditor`, `PersonDetail`, `WhoCanPage`,
  `ChangeEntry`, `ai/ProvidersPanel`, `ai/AiPage`, `integrations/*`.
- `pages/settings/`: `ProjectStatusesSettings`, `IntegrationSettings`,
  `AutomationSettings`, `GeneralSettings`, `ClientsSettings`,
  `ApiKeysSettings`, `UsageSettings`.

**Cosa:**
- Interruttori: un'area di tocco da 44 attorno al disegno da 32×18, oppure
  la riga come `label` dove c'è un solo interruttore (Webhook, Storage,
  Automations).
- Roles: la riga a scheda (nome in grande; «Preset · N permissions · N
  people» sotto; «⋯» da 44 a destra). Il «49 memberships ▾» diventa una
  riga da 44 sotto.
- AI → Providers: la riga a scheda (numero e nome; tipo e stato sotto;
  Test e «⋯» da 44). L'ordine si cambia già dal «⋯» (Move up / Move
  down ci sono), quindi nel compatto la maniglia di trascinamento si
  toglie, come nel costruttore della tappa 4. Le tab in un riquadro
  `data-scroll-x` a 44.
- Usage: i totali in due colonne.
- Tutto il resto: le misure.

**Test:** per Roles e Providers un test di comportamento nel compatto (il
nome del ruolo è nel testo della riga; il «⋯» c'è e apre le voci di oggi).
Il resto lo misura `check:compact`.

## Task 5: Cassaforte e Credentials

**File:** `pages/vault/CredentialRows.tsx`, `VaultPage.tsx`,
`CredentialsSection.tsx`, `CredentialPanel.tsx`, `PendingAccess.tsx`,
`VaultBar.tsx`. Solo classi e la scelta riga/scheda con `useCompact()`.

**Cosa:**
- Le righe a scheda: nome in grande (tutta la riga è il bersaglio, 44+),
  sotto progetto · utente; l'URL nel dettaglio, come oggi.
- Pillole dei progetti, «Review», Edit / Close / Copy / Show del dettaglio
  a 44.
- Tolta `/vault` da `KNOWN_WIDE` (già sparita col Task 1).
- **Solo col sì alla decisione B:** `useCloseToParent` per `?credential=`
  e `?pending=`, con due test (‹ dopo l'apertura da elenco: si torna
  all'elenco con `history.back`; aperto da un link diretto: si va
  all'elenco con `replace`).

**Test:** `CredentialsSection` / `VaultPage` nel compatto: una scheda per
credenziale col nome, nessuna colonna URL; tocco → `?credential=`. Più i
file di test esistenti della cartella, interi.

## Task 6: `vault.html`

**File:** `vaultPage/ui.tsx` e le pagine che hanno bottoni propri
(`SetupPage`, `RecoverPage`, `PasskeysPage`, `PairPage`,
`RecoveryKitPanel`, `App.tsx` per la navigazione in fondo).

**Cosa:** bottoni a 44 e link della navigazione a 44 di altezza (in
colonna sotto i 900, a riga sopra, come oggi); padding con le aree sicure.
Nessun import dall'app (la variante `compact:` è CSS, quindi va bene).

**Test:** `vaultPage/architecture.test.ts` e `vaultPage.test.tsx` verdi.
Le misure le fa il blocco `vault.html` del Task 1.

## Task 7: ingresso

**File:** `pages/entry/parts.tsx` e, se la misura lo chiede,
`SecondFactorStep.tsx`, `EnrollAtLoginStep.tsx`, `SetupPage.tsx`.

**Cosa:** quello che il blocco «ingresso» del Task 1 trova (oggi: niente
nel login; da vedere secondo fattore e invito valido). Aree sicure in
testa.

**Test:** `Entry.test.tsx`, `ResetPassword.test.tsx` interi.

## Task 8 (solo col sì alla decisione A, strada 2): il piede sopra la tastiera

**File:** `tasks-ui/Dialog.tsx`, `layout/compact/useSoftKeyboard.ts`
(se serve esporre l'altezza), test accanto a `Dialog`.

**Cosa:** nel compatto la superficie del foglio ha `height` =
`visualViewport.height` e `top` = `visualViewport.offsetTop` (aggiornati su
`resize` e `scroll` di `visualViewport`), invece di `inset-0`. Sopra i 900
px nessun cambio.

**Test (prima):** con `visualViewport` finto a 500 di altezza, il foglio ha
`style.height` 500 px; senza `visualViewport` resta `inset-0`; largo:
nessuno stile di altezza.

## Task 9: registro, README, PR

- Registro: chiuse «Le colonne contestuali sono provvisorie» per
  Preferenze, Admin e Settings (restano Drive, Automazioni e Docs, col ▾);
  chiuse «Pagine larghe» e «I 44 px bloccano solo sulle rotte della tappa
  4»; «Dialoghi» chiusa o aggiornata secondo la decisione A;
  «Credenziali» secondo la B. Nuove voci per ciò che resta (per esempio
  `data-touch-exempt` del Calendario).
- README del desktop: la riga della tappa 5 e `check:compact` severo
  ovunque, coi blocchi ingresso e `vault.html`.
- PR con gli screenshot a 390×844 (ramo degli asset come nella tappa 4).

## Fuori da questa tappa

- Il ▾ di Drive, Automazioni e Docs: non è configurazione, resta come
  nella tappa 4 (voce del registro).
- `check:compact` in CI: resta a mano prima della PR (voce del registro).
