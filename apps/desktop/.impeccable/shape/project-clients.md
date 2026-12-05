# Shape — I clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026)

Design: `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md` §3. Piano:
`docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-2-clienti.md`, Task 7.

## 1. Lavoro e pubblico

Il team di un progetto tiene i suoi clienti (aziende): per sapere per chi è
un lavoro, filtrarlo, e trovare subito la cartella del cliente nel Drive. Non
è il committente del progetto (`clientName`), e i clienti non entrano in
Stubwise: è tutto interno.

## 2. Dove sta

- **Progetto → Settings → Clients**, voce rientrata dopo Members.
- **Il campo «Client»**: nell'intestazione della task (dopo Milestone… nella
  stessa fila dei campi a menu), in «New task» (solo se il progetto ha
  clienti), nella barra delle azioni in blocco (solo con task di un
  progetto), in Metadata della richiesta.
- **Il filtro**: il criterio «Client» della barra dei filtri delle task (solo
  con un progetto: i clienti sono di un progetto), con «No client»; nella
  pagina Requests un menu «Client: All» accanto a «Status».
- **Il segno**: il nome del cliente in `text-xs` `ink-muted` accanto al titolo
  della riga (task e richiesta); «(archived)» se archiviato. Nel Drive la
  cartella radice di un cliente porta un'etichetta piatta «Client» (o
  «Archived client»).

## 3. La sezione

- Testata del frame delle impostazioni: h1 «Clients», l'intro («Only the
  team sees them»), a destra **New client** (primario) per chi gestisce.
- Un interruttore **Show archived** sopra l'elenco.
- Elenco a righe con filetto: nome (600), «Archived» `ink-faint` se lo è;
  sotto «Responsible: …» e, solo per chi gestisce, i contatti separati da
  «·». A destra **Open folder** (`#/p/<CODE>/drive?dir=<rootFolderId>`),
  **Edit**, **Archive** (questi due solo per chi gestisce).
- Senza `project.settings.manage`: la riga «View only» delle impostazioni, e
  niente contatti (il server non li manda).
- Vuoto: «No clients yet.».

## 4. Il dialogo

Nome (120), responsabile (un membro del progetto, o «No one»), contatti:
tipo (Email / Domain) + valore + **Add contact**; ogni contatto con
**Remove**. Creando, i contatti partono col cliente; modificando si scrivono
subito uno per uno. Gli errori sotto i campi, in parole:
`public_domain` → «A public email domain doesn't identify a company: it would
give this client everyone's mail.», `invalid_contact`, `contact_exists`,
`name_taken`, `responsible_not_member`, `client_archived`.

## 5. Archiviare

Conferma («Archive Acme Srl?»: non verrà più proposto; cartella, contatti e
voci che lo hanno restano), bottone pieno di pericolo. Niente «riattiva» in
v1 (registro dei rimandi).

## 6. Testi chiave (en / it)

| dove | en | it |
|---|---|---|
| sezione | Clients · New client · Show archived · Archived · Open folder · Edit · Archive · No clients yet. | Clienti · Nuovo cliente · Mostra archiviati · Archiviato · Apri la cartella · Modifica · Archivia · Ancora nessun cliente. |
| campo | Client · No client · {{name}} (archived) | Cliente · Nessun cliente · {{name}} (archiviato) |
| cartella | Client · Archived client | Cliente · Cliente archiviato |
