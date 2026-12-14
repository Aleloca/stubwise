# @stubwise/desktop

L'interfaccia nuova di Stubwise (Electron + React 19 + Vite): un renderer
solo, tre build. Nato come prototipo cliccabile **completo** (aree 1–11,
provate a mano dal maintainer ed entrate in `main` con la PR #122, 9 nov
2026); dall'integrazione dell'area 2 (fetta 1, stesso giorno,
`docs/plans/2026-11-09-integrazione-area2-task-design.md`) gira anche
contro il server vero:

| Build | Dati | Dove | Login |
|---|---|---|---|
| `prototype` | finti, in memoria | `dev`, `preview:web`, i test | nessuno («View as») |
| `app` desktop | server vero | Electron, dmg firmato e notarizzato (`package:mac`) o locale non firmato (`package:mac:unsigned`) | dal browser di sistema |
| `app` web | server vero | alla radice dell'istanza (`/`, da R1), servita da caddy | cookie di sessione del browser |

Il modo lo sceglie `STUBWISE_BUILD` (default `prototype`): `vite.backend.ts`
risolve `@backend/api` e `@backend/clock` sull'implementazione finta
(`src/renderer/data/api.ts`, `data/seed/dates.ts`) o su quella vera
(`src/renderer/data/backend/real/`, sopra `@stubwise/api-client`). Nelle
build «app» le aree non ancora integrate restano nella navigazione «in
arrivo» (`data/integration.ts`).

Il prototipo **è la specifica** dell'app vera: ogni pagina è definita fino in
fondo, con dati finti realistici. Chi lo sviluppa davvero (server, API) parte
da qui: `apps/mobile` NON è un riferimento per questa app (`PRODUCT.md`), e il
web vecchio (`apps/web`) è stato cancellato con il ritiro (R1).

## Avvio

```
pnpm --filter @stubwise/desktop dev          # finestra Electron
pnpm --filter @stubwise/desktop preview:web  # il solo renderer in un browser (http://localhost:5174)
pnpm --filter @stubwise/desktop test         # ~6700 test, 6–8 minuti
pnpm --filter @stubwise/desktop typecheck

# Build «app» (server vero)
STUBWISE_BUILD=app pnpm --filter @stubwise/desktop dev   # Electron contro l'istanza scelta al primo avvio
pnpm --filter @stubwise/desktop build:web                # l'app per la radice dell'istanza (in dist-web/), come in Dockerfile.caddy
node apps/desktop/scripts/check-no-seed.mjs apps/desktop/dist-web   # nessun dato del seed nel bundle
pnpm --filter @stubwise/desktop package:mac              # .dmg firmato e notarizzato in release/ (identità e chiave App Store Connect da env)
pnpm --filter @stubwise/desktop package:mac:unsigned     # .dmg locale non firmato, cassaforte dal desktop spenta
```

`package:mac` builda in modo «app» e impacchetta con `electron-builder.yml`
(firma Developer ID con hardened runtime, notarizzazione, fuse: il perché e le
variabili stanno nel commento in testa al file; niente auto-update), e il protocollo
`stubwise://` registrato nel pacchetto. Al primo avvio si sceglie l'indirizzo
dell'istanza; il **login passa dal browser di sistema** (passkey compresa):
l'app apre `<istanza>/#/desktop-login` con un challenge PKCE (i Mac di prima
di R1 aprono `/app/#/desktop-login`, che Caddy porta alla radice), il browser
dopo il login e «Allow» riapre l'app con `stubwise://auth?code=…&state=…`, e
il main scambia il codice col suo token (`src/main/browserLogin.ts`,
`POST /api/auth/desktop-exchange`). Il token sta nel Keychain
(`safeStorage`, `src/main/session.ts`) e non arriva mai al renderer.

Electron scarica il suo binario all'install: `electron` sta in
`pnpm.onlyBuiltDependencies` nel `package.json` della radice. Se
`node_modules/electron/dist` manca, lancia `node node_modules/electron/install.js`
da `apps/desktop`. In CI il binario non si scarica (`ELECTRON_SKIP_BINARY_DOWNLOAD`):
i test girano in happy-dom, nel job «Test resto».

## Provarlo a mano

- **I dati sono in memoria**: riavviare l'app li azzera tutti.
- Si entra come **Giulia Ferri** (Project Lead), che però non è membro di
  tutti i progetti. Per vedere un'altra persona: ⌘K → «View as». Le persone
  delle prove: **Laura Costa** (Project Lead di ACQ, che ha le 9 pagine di
  prodotto), **Marco Bellini** (Developer), **Sara Montanari** (Contributor,
  sola lettura). VRD ha lo spazio di prodotto vuoto, apposta.
- L'esito delle prove a mano del maintainer è in
  `docs/ossatura-follow-ups.md` (sezione «Esiti»).

## Dove stanno le decisioni

Ogni scelta di prodotto è del maintainer, presa con una domanda a scelta
multipla e scritta con la sua data. Prima di cambiare una pagina, leggi:

| Cosa | Dove |
|---|---|
| Prodotto, utenti, tono | `PRODUCT.md` |
| Stile visivo e componenti | `DESIGN.md`; direction contract in `.impeccable/surfaces/src-renderer.md` |
| Design di un'area (con le «Decisioni del maintainer») | `docs/plans/2026-1x-xx-desktop-<area>-design.md` alla radice del repo |
| Piano di un'area (cosa è stato costruito, task per task) | `docs/plans/2026-1x-xx-desktop-<area>-plan.md` |
| Regole di una schermata (stati, testi, tasti) | `.impeccable/shape/<schermata>.md` (59 file) |
| Decisioni prese strada facendo, minori aperti, limiti scelti | `docs/ossatura-follow-ups.md`, una sezione per area |
| Cosa corrisponde al web, e cosa no di proposito | `docs/areaN-parity.md` |

Le aree: 1 ossatura · 2 task · 3 Claude · 4 chat · 5 docs e Drive · 6 posta e
calendario · 7 automazioni · 8 rilasci, assistenza e server (8a, 8b) · 9
amministrazione (9a, 9b, 9c) · 10 integrazione di Claude (10a, 10b) · 11
documentazione di prodotto (11a, 11b).

## Regole fisse

- Ogni testo esiste in `en` e in `it` (`src/renderer/i18n/locales/`); i test
  lo controllano.
- Il carattere a spaziatura fissa si usa solo col token `font-code` (eccezione
  dichiarata per il codice); `font-mono` è il sans.
- Il controllo design di Impeccable (`.impeccable/config.json` di questa
  cartella) gira sulle modifiche alla UI: un'eccezione si aggiunge lì, con il
  motivo, mai a tutto il progetto.
- I permessi vengono da `@stubwise/shared`: un permesso nuovo lì va messo in un
  gruppo (`domain/access/actions.ts`) con nome e frase nelle due lingue, o i
  test falliscono.

## Il formato compatto (dal telefono)

Sotto i 900 px di larghezza il renderer mostra il **guscio compatto** invece
di binario e colonna: testata (‹, titolo, Claude, ricerca, campanella),
pagina a tutta larghezza, barra in basso (Home, Posta, Chat, Progetti,
Altro). Le regole (bersagli da 44 px, niente solo hover/trascinamento/
tastiera, la pagina non scorre di lato, aree sicure…) e le tappe stanno nel
design `docs/plans/2026-12-10-web-mobile-design.md`; la tappa 1 (il guscio)
nel piano `docs/plans/2026-12-10-web-mobile-tappa1-plan.md`, la tappa 2 (Home,
Posta, Chat, Tasks e My week, task e richieste, Overview, Claude) in
`docs/plans/2026-12-11-web-mobile-tappa2-plan.md`, la tappa 3 (le due
Planning, una settimana alla volta, e il Calendario, dal giorno) in
`docs/plans/2026-12-11-web-mobile-tappa3-plan.md`, la tappa 4 (Docs con
l'editor a blocchi al tocco, Drive, Releases, Support, Servers, Automazioni
col costruttore) in `docs/plans/2026-12-11-web-mobile-tappa4-plan.md`, la
tappa 5 (Preferenze, Admin, Settings, Cassaforte con `vault.html`, ingresso)
in `docs/plans/2026-12-14-web-mobile-tappa5-plan.md`.
`check:compact` sceglie la persona del «vedi come» dalla pagina Altro per
le rotte che Giulia non vede (`ROUTES_AS` e `as` nei fogli), e dalla tappa 5
fallisce su OGNI rotta e foglio se un bottone o un link visibile è sotto i
44 × 44 px, o un campo (input, select, textarea) è più basso di 44: la
misura vera, che happy-dom non sa fare. Restano fuori i link e i bottoni in
una frase (inline o dentro un `<p>`) e una casella con la sua etichetta. Con un foglio aperto misura solo il
foglio; un «link allungato» (`after:absolute after:inset-0`) conta per la
riga che copre; un elemento la cui misura È il dato (i blocchi orari del
Calendario, alti quanto la durata) si dichiara con `data-touch-exempt`, e
solo lì.
Gli stili condivisi dei bottoni (`tasks/controls.tsx`, `task/parts.tsx`,
`claude/conversation/parts.tsx`) hanno `compact:min-h-11 compact:min-w-11`.

- La soglia è UNA: `COMPACT_QUERY` in `src/renderer/layout/compact.ts`, e la
  variante Tailwind `compact:` in `styles/index.css` con la stessa media (un
  test le tiene d'accordo). Electron ha `minWidth: 1024`: nel Mac non scatta.
- `AppLayout` sceglie fra il guscio largo e `layout/compact/CompactShell`; gli
  host (pannelli, dialoghi, palette…) stanno in `layout/Hosts.tsx`, gli stessi
  per tutt'e due. Quelli globali (`GlobalHosts`: Claude, dialoghi, palette,
  notifiche) stanno FUORI dai due gusci: ruotare il telefono non li smonta.
- Campi di scrittura a 16 px: una regola sola in `styles/index.css` (blocco
  `campi-16px`, fuori dai layer, solo sotto la soglia). Un campo nuovo non
  ha niente da fare; uno già da 16 px o più (`text-lg`, `text-xl`) non cambia.
- Trascinamento e azioni al passaggio del mouse hanno l'alternativa con un
  tocco nel «⋯» di riga (`layout/compact/RowMoreMenu`): Tasks e My week lo
  usano per spostare, la Chat per le azioni di un messaggio. Ciò che compare
  solo con `group-hover` prende `compact:opacity-100`.
- Un riquadro che scorre di lato apposta si dichiara con `data-scroll-x`, ed
  è posizionato (`styles/index.css`): un figlio assoluto, come uno
  `sr-only`, resta ritagliato invece di allargare la pagina del telefono.
- I pannelli di dettaglio prendono il modo da `usePanelMode` (`fullscreen` nel
  compatto); chiuderli passa da `useCloseToParent` (`layout/backToParent.ts`),
  che nel compatto torna indietro nella cronologia invece di aggiungere una voce.
- Le colonne contestuali di oggi si aprono dal ▾ del titolo
  (`CompactContextSheet`), provvisoriamente: le tappe 2–5 ne fanno il primo
  livello di ogni sezione. Dalla tappa 2 Posta (filtri in testa all'elenco),
  Chat (`/chat` e `/p/CODE/chat` sono l'elenco dei canali) e Claude (gli
  elenchi sotto la casella nuova) non ce l'hanno più; dalla tappa 5
  nemmeno Preferenze, Admin e Settings del progetto (`/preferences`,
  `/admin`, `/p/CODE/settings` sono l'elenco delle sezioni). Restano Drive,
  Automazioni e Docs.
- Nel compatto `Dialog` prende altezza e posizione dal viewport visibile
  (`visualViewport`): con la tastiera aperta il piede resta sopra di lei.
- Provarlo: `pnpm preview:web` e la finestra del browser sotto i 900 px (o
  gli strumenti del browser in modalità telefono). Prima di una PR che tocca
  il compatto: `pnpm check:compact` (con `preview:web` acceso; `--base` per
  un'altra porta, `--shots <cartella>` per gli screenshot) apre ogni rotta a
  390×844 e fallisce se una pagina scorre di lato, manca la barra in basso o
  un campo visibile sta sotto i 16 px. Apre anche i fogli (risposta a una
  mail, Claude, palette, editor della Home, «To plan» e «Plan for…» della
  Planning, mese, editor, «Move to…» e «New meeting» del Calendario), con
  ogni foglio dentro i 390×844, e controlla a 1280 px che la regola dei 16
  px non tocchi i campi. Fallisce anche se la pagina intera si allarga o se
  un bottone, un link o un campo sta sotto i 44 px. Misura anche le pagine d'ingresso (login,
  secondo fattore, invito, link non validi) e `vault.html` (le risposte del
  server simulate, tre stati × quattro pagine). `--only <testo>` lancia solo
  le rotte e i fogli che lo contengono, `--classes` stampa le classi dei
  bottoni piccoli. Stampa per rotta, come indicatori, tutti i bersagli sotto i
  44 px (link compresi) e i bottoni visibili solo col mouse.

## Cosa è finto

Nella build `prototype`, tutto: i dati (task, progetti, chat, calendario,
automazioni, pagine di prodotto) sono fixture locali in
`src/renderer/data/seed/`, nessuna chiamata di rete, nessun server Stubwise.
Nelle build «app» il seed non c'è (`scripts/check-no-seed.mjs` fa fallire il
build se ne trova un nome), e le letture e scritture delle aree integrate
vanno al server; quelle delle aree non integrate rifiutano con
`NotIntegratedError` (`data/backend/real/stubs.generated.ts`, rigenerato con
`pnpm --filter @stubwise/desktop gen:stubs`).

Il preload espone `window.stubwise = { platform, setTheme, onMenu, saveFile,
api, instance, session, openWeb }`, sempre con funzioni strette (mai
`ipcRenderer` né canali scelti dal renderer, mai il token): `api.request`
passa una richiesta al main, che aggiunge il bearer; `instance` legge e
scrive l'indirizzo dell'istanza; `session` avvia e annulla il login dal
browser (`startBrowserLogin`, `cancelBrowserLogin`), ne riceve l'esito
(`onChanged`), fa logout e dice lo stato (`login` con password è deprecato e
risponde sempre `use_browser_login`); `openWeb` apre una pagina
dell'istanza nel browser. Il renderer non richiede alcuna API Electron per
renderizzare: nel browser (`preview:web`, la build web) `window.stubwise` manca.

## Sicurezza della finestra

`sandbox`, `contextIsolation`, niente `nodeIntegration`. In più (`src/main/index.ts`,
logica pura in `src/main/security.ts`):

- `setWindowOpenHandler` nega sempre; i link http(s) si aprono nel browser di
  sistema con `shell.openExternal`, ogni altro schema è scartato.
- `will-navigate` è bloccato salvo verso l'origine del dev server
  (`ELECTRON_RENDERER_URL`) o verso l'`index.html` impacchettato.
- CSP (`PRODUCTION_CSP`) iniettata come `<meta>` solo nel build (plugin in
  `electron.vite.config.ts`): il renderer impacchettato è `file://`, dove non
  ci sono header, e in dev HMR vuole script inline. `preview:web` non la usa.

## Screenshot per la revisione visiva

`node apps/desktop/scripts/capture.mjs` avvia (o riusa) `preview:web` e salva
le schermate in `.impeccable/review/` (ignorata da git). Serve Chromium di
Playwright (`pnpm exec playwright install chromium`).

La direzione visiva («Catalogo numerato») è nel direction contract di
`.impeccable/surfaces/src-renderer.md` e nello spec
`docs/plans/2026-10-23-desktop-ossatura-design.md`.
