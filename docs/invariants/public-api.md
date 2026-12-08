# API pubblica: compatibilità (7 dic 2026)

Fetta 2 di «API pubbliche» (design
`docs/plans/2026-12-07-api-pubbliche-design.md`, piano
`docs/plans/2026-12-07-api-pubbliche-piano-2-compatibilita.md`). Superficie
`apps/server/src/api/public-surface.ts`, spec pubblica
`apps/server/src/api/public-openapi.ts`, deprecazioni
`apps/server/src/api/deprecation.ts`, diff `apps/server/src/api/contract-diff.ts`,
script `apps/server/scripts/api-contract.ts`, copia congelata
`docs/api/openapi-public.json` ed elenco delle modifiche `docs/api/changes.json`,
guida `apps/docs/src/content/docs/api/`.

## La superficie pubblica la decide `isPublicRoute`, e ogni sua rotta ha uno schema di risposta

- Pubblica = azione MCP senza `config.api.internal` (fetta 1,
  `docs/invariants/api-keys.md`). Il `transform` di swagger
  (`publicSwaggerTransform`) marca quelle operazioni con `x-stubwise-public` e
  un tag (il prefisso dell'azione MCP); `buildPublicOpenApi` taglia la spec a
  quelle, e solo quelle entrano nella copia congelata e nella guida.
- `apps/server/src/api/public-contract.test.ts`: ogni rotta pubblica ha uno
  schema di risposta — un JSON 2xx, un 204, un rimando `3xx`, o un file
  (`schema.produces` + `FILE_BODY`, `apps/server/src/api/file-response.ts`).
  Nessuno schema 2xx è vuoto: una parte che l'API non descrive si dichiara
  con `opaque("<Nome>")` (`@stubwise/shared`), che nella spec diventa
  `x-stubwise-opaque` e resta fuori dalla promessa.
- Uno schema Zod ricorsivo ha un `id` (`.meta({ id })`): swagger lo mette in
  `components.schemas` (`jsonSchemaTransformObject`) e il `$ref` si risolve.
  Senza, il ciclo diventa `#/components/schemas/schema0` senza definizione e
  la guida non si builda (test «ogni $ref … ha la sua definizione» in
  `public-openapi.test.ts`).

## Solo cambi additivi; si rompe solo ciò che era deprecato con sunset passato

- Additivo: operazione, parametro o campo di richiesta opzionale nuovo, campo
  di risposta nuovo, valore di enum nuovo. Il resto rompe: togliere
  (operazione, parametro, campo, valore), rendere obbligatorio in richiesta,
  togliere da `required` in risposta, cambiare un tipo in modo stretto, e un
  VINCOLO (`constrained`: `format`, `pattern`, lunghezze, limiti, un enum che
  compare) che in richiesta stringe o in risposta allarga.
- Il diff segue i `$ref` su `components.schemas` (uno schema ricorsivo si apre
  una volta per cammino) e scende nei valori di un record
  (`additionalProperties`, `a{}`) e negli elementi di una tupla
  (`prefixItems`, `a[0]`).
- Una rottura è permessa solo se nella spec di PRIMA il nodo (o un suo
  antenato, fino all'operazione) porta un `x-sunset` già passato. I marcatori:
  `deprecatedField`, `deprecatedEnumValues` (`x-deprecated-values`),
  `becomesRequired`, e per un'operazione intera `config.deprecation` con
  `scope: "route"`.
- Un sunset nuovo sta ad almeno **3 mesi dal giorno in cui è accettato**
  (`deprecationViolations`): oggi per `api:snapshot`, la data della voce di
  `changes.json` che la nomina nel controllo sulla base (contarli da oggi la
  farebbe diventare rossa il giorno dopo). Non da `since`: una deprecazione
  retrodatata non accorcia il preavviso.
  `routeDeprecation` controlla anche `sunset ≥ since + 3 mesi`.
- Il controllo in CI (job `check`, «Contratto dell'API pubblica») confronta
  anche la base della PR con la copia committata: una copia ritoccata a mano
  non passa. Si saltano SOLO se la base non ha la copia: un ref che non si
  risolve (un `BASE_SHA` vuoto, un commit non scaricato) fa fallire
  (`gitShow`, `git cat-file -e`), e `gitShow` legge con un `maxBuffer` grande
  (con quello di default, 1 MB, la copia sembrava assente e i controlli si
  saltavano in verde).
- **Limiti dichiarati**: un'unione (`anyOf`/`oneOf`) si confronta sui rami
  INSIEME (proprietà, tipi e valori di tutti i rami), quindi spostare un campo
  da un ramo all'altro non si vede, e i vincoli di un nodo-unione non si
  confrontano; l'interno di un nodo opaco non si apre;
  i parametri di percorso si identificano per posizione (rinominarli non è un
  cambio); entrano nel diff solo le risposte 2xx.

## La copia congelata si aggiorna SOLO con `pnpm api:snapshot`, e l'elenco delle modifiche nasce con lei

- `pnpm api:snapshot` rifiuta un cambio non permesso e non scrive nulla;
  altrimenti riscrive la copia (`canonicalJson`: chiavi ordinate) e aggiunge
  una voce a `changes.json` con la data e i cambi. La `note` della voce è
  l'UNICA parte scritta a mano.
- Mai a mano la copia né i cambi di una voce: il controllo sulla base vuole
  che ogni cambio fra la base e la copia sia nominato da una voce NUOVA
  (`uncoveredChanges`; una voce vecchia con lo stesso `where` non basta).
- Un cambio a uno schema pubblico (descrizioni comprese) senza la copia
  rigenerata fa rosso il passo di CI: si rilancia `pnpm api:snapshot` e si
  committa `docs/api`.
- La guida (`apps/docs`) legge la copia, non il codice: il prebuild la copia
  in `src/generated/` e in `public/openapi.json`.

## Uno schema di risposta nuovo filtra: si scrive dal tipo del servizio e si prova con `STUBWISE_STRICT_RESPONSES=1`

- Il serializer di Zod TOGLIE i campi che lo schema non dichiara: uno schema
  scritto a memoria fa sparire in silenzio un campo che il client leggeva.
  Lo schema si scrive dal tipo che il servizio restituisce (con la parità dei
  tipi dove c'è), e i test delle rotte toccate si lanciano con
  `STUBWISE_STRICT_RESPONSES=1`: col serializer rigoroso
  (`apps/server/src/api/strict-serializer.ts`) un campo filtrato è un errore.
- `STUBWISE_STRICT_RESPONSES` è solo dei test e delle verifiche: MAI in
  `.env` né in produzione.

## Ogni errore ha `code` e `message`; `FST_ERR_VALIDATION` non si rinomina

- Il gestore d'errori di `app.ts` dà a un errore `< 500` senza codice quello
  del suo stato (`fallbackErrorCode`), risponde ai 500 con `internal_error`
  (mai il messaggio interno) e a una rotta inesistente con `route_not_found`.
- La validazione resta `FST_ERR_VALIDATION` col `message` `body/<campo> …`:
  l'app lo legge per nome (`app.test.ts`). Il `code` è stabile, il `message`
  no: la guida lo dice.

## Deprecare un campo vuol dire dichiarare `config.deprecation` sulle rotte che lo portano

- Gli header `Deprecation`/`Sunset` (`deprecationHeaders`, hook `onSend`)
  partono da `config.deprecation`, non dagli schemi: un campo marcato senza
  la dichiarazione sulla rotta non avviserebbe nessuno.
- `public-contract.test.ts` lo tiene: per ogni rotta pubblica il sunset più
  vicino fra gli schemi (parametri, corpo, risposte, `x-deprecated-values`)
  è quello di `config.deprecation` (`scope: "fields"` se la rotta resta), e
  ogni `config.deprecation` passa `routeDeprecation`.
