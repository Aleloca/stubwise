# Clienti di progetto e cartelle del Drive — design (4 dic 2026)

> **Nota del 4 dic 2026.** Il portale clienti è stato tolto dal maintainer;
> restano clienti di progetto e cartelle del Drive. Questo design nasceva
> come «Portale clienti del Drive» (accesso dei clienti alla loro cartella da
> un dominio del progetto, con magic link): quella parte non si fa, e non è
> un rimando (registro dei rimandi, sezione «Clienti e cartelle del Drive»).

Stato: **approvato** dal maintainer il 4 dic 2026 (comprese le «scelte di
Claude»), poi ridotto da lui lo stesso giorno allo scopo qui sotto.
Brainstorming col maintainer del 4 dic 2026. Le scelte segnate *(scelta di
Claude)* non le ha prese il maintainer: sono proposte approvate leggendo.

## Perché

Oggi i file che arrivano dai clienti di un progetto (contratti, fatture,
materiali) finiscono nel Drive del progetto tutti allo stesso livello, senza
un ordine: il Drive non ha cartelle, e il progetto non sa chi sono i suoi
clienti. Il maintainer vuole due cose:

- **i file dei clienti ordinati in cartelle nel Drive**, una per cliente,
  con le sottocartelle che servono al team;
- **i clienti come concetto del progetto**, da indicare su task e richieste
  per sapere per chi è un lavoro e filtrare.

Successo: in un progetto come CAL il team crea il cliente «Acme», trova
subito la sua cartella «Clienti/Acme» nel Drive, ci carica e ordina i file,
e sulle task e sulle richieste di Acme mette l'etichetta «Acme» per
filtrarle.

## Obiettivi

1. **Cartelle nel Drive.** Il Drive di progetto guadagna cartelle e
   sottocartelle: si naviga, si carica nella cartella aperta, si spostano
   file e cartelle.
2. **Clienti dentro il progetto.** Ogni progetto ha i suoi clienti (aziende),
   ciascuno con nome, un responsabile interno, i suoi contatti (email e
   domini) e una cartella nel Drive. Nessuna anagrafica globale dei clienti.
3. **Cliente sulle voci di progetto, solo interno.** Task e voci di backlog
   possono indicare per quale cliente sono: etichetta e filtro per il team.

## Non obiettivi (di questo giro)

- Qualunque accesso dei clienti a Stubwise: i clienti e le loro cartelle
  li vede e li usa solo il team (vedi la nota in cima).
- Anagrafica globale dei clienti condivisa fra progetti.
- Usare i contatti di un cliente per qualcosa: oggi sono solo anagrafica.
- Cartelle Google collegate dentro l'albero delle cartelle.
- Quote di spazio per cliente.

## Anti-obiettivi (fallimento anche se "funziona")

- Un contatto di un cliente (email o dominio) visibile a chi non gestisce il
  progetto, o scritto nel registro delle modifiche che ogni membro legge.
- Una task o una richiesta che porta il cliente di un altro progetto.
- Una cartella di un altro progetto usata come destinazione di un
  caricamento o di uno spostamento.
- Un ciclo nell'albero delle cartelle.

## Decisioni del maintainer (4 dic 2026)

- Clienti **per progetto**, più persone per cliente.
- Sottocartelle sì.
- Il cliente sulle task serve solo internamente.
- **Il committente del progetto** (`projects.client_name`, `kind`/template
  «client») **resta una cosa distinta** dai clienti di progetto: nessuna
  migrazione, nessun legame fra i due.
- **Dentro il team i file dei clienti li vede ogni membro del progetto**, come
  il resto del Drive (ricerca e chat comprese): nessuna regola di visibilità
  per cartella.

Decise il 4 dic 2026, con la riduzione dello scopo (nota in cima):

- **Il nome di un file è unico per cartella**, non più nel progetto.
- **Email e domini restano sul cliente come anagrafica dei contatti**: oggi
  nessuno li usa; in futuro potranno servire a riconoscere la posta.
- **Alla creazione di un cliente nasce in automatico la sua cartella** sotto
  «Clienti», segnata come cartella del cliente.

## Forma proposta

### 1. Modello

- **`project_clients`**: `id`, `project_id`, `name`, `responsible_user_id`
  (nullable, `ON DELETE SET NULL`), `root_folder_id` (la sua cartella),
  `archived_at`, `created_by_user_id`, timestamp. Nome unico fra i clienti
  vivi del progetto.
- **`project_client_contacts`**: `client_id`, `kind` (`email` | `domain`),
  `value` normalizzato (trim, minuscolo; dominio senza `@`). Unicità per
  `(client_id, kind, value)`. La stessa email o lo stesso dominio **può**
  stare su più clienti dello stesso progetto.
- **`drive_folders`**: `id`, `project_id`, `parent_id` (null = radice del
  Drive), `name`, `client_id` (valorizzato solo sulla cartella radice di un
  cliente), autore (`created_by`, un utente), `deleted_at` (lapide),
  timestamp. Nome unico fra le sorelle vive.
- **`drive_files.folder_id`** (nullable: null = radice del Drive, come oggi
  per tutti i file esistenti — nessun backfill). Il nome di un file caricato
  è unico fra i file vivi della stessa cartella.
- **`tickets.client_id`** e **`backlog_items.client_id`** (nullable, FK con
  `ON DELETE SET NULL`), solo uso interno.

### 2. Il Drive interno con le cartelle

- La pagina Drive del progetto (`#/p/:code/drive`) diventa navigabile per
  cartelle: percorso (briciole), creare/rinominare/spostare/eliminare
  cartelle, spostare file fra cartelle, caricare dentro la cartella corrente.
- La ricerca e i filtri esistenti restano globali sul progetto, con il
  percorso mostrato sul risultato.
- Le cartelle dei clienti sono riconoscibili (segno «cliente») e nascono
  sotto una cartella radice «Clienti» (decisione del maintainer); si possono
  spostare *(scelta di Claude)*.
- Permessi interni sulle cartelle: crearle e spostarci file vuole
  `drive.upload`; rinominare/spostare/eliminare una cartella altrui o
  contenente file altrui vuole `drive.manage` *(scelta di Claude, stessa
  regola dei file di oggi)*. Eliminare una cartella non vuota è rifiutato
  *(scelta di Claude: niente eliminazioni ricorsive in v1)*.
- **Cartelle Google collegate** *(scelta di Claude)*: in v1 restano come
  oggi, fuori dall'albero (un nodo speciale alla radice, coi loro file
  sincronizzati), e la sincronizzazione non cambia. I riferimenti Google e i
  file sincronizzati non si spostano nelle cartelle: solo i file caricati
  hanno `folder_id`.

### 3. I clienti nel progetto

- Sezione «Clienti» nelle impostazioni del progetto: elenco, crea, modifica,
  archivia. Permesso: `project.settings.manage` *(scelta di Claude; il piano
  conferma che non serve un permesso `clients.manage` separato)*.
- Per ogni cliente: nome, responsabile (un membro del progetto), contatti
  (email e domini), cartella (creata insieme al cliente, vedi le decisioni).
- **I contatti sono anagrafica**: si scrivono e si leggono, nessun codice li
  usa. Li vede solo chi ha `project.settings.manage`, perché sono dati di
  persone esterne al team; l'elenco dei clienti, senza contatti, lo vede ogni
  membro (serve al campo delle task).
- **Domini pubblici rifiutati**: un contatto per dominio su `gmail.com`,
  `outlook.com`, `icloud.com` ecc. attribuirebbe a quel cliente la posta di
  chiunque. Elenco chiuso di provider pubblici rifiutati con un messaggio
  chiaro *(scelta di Claude)*. Un contatto per email su un dominio pubblico
  è ammesso: è una persona sola.
- Archiviare un cliente lo toglie dalle scelte del campo «Cliente»; la
  cartella resta nel Drive, e le voci che già lo avevano lo tengono.
- Su task e voci di backlog: un campo «Cliente» (scelta fra i clienti vivi
  del progetto), un filtro nelle liste, il segno sulla riga.

## Vincoli che il design rispetta (dagli invarianti)

- **Registro delle rotte** (`docs/invariants/permissions.md`): ogni rotta
  dichiara `config.access`; le rotte nuove sono azioni del catalogo (parità
  MCP).
- **404, non 403**: una cartella o un cliente di un altro progetto, o un
  progetto che chi chiama non vede, risponde come inesistente.
- **Il binario in streaming**, lapidi e codici `<PRJ>-F<n>` del Drive
  (`docs/invariants/drive.md`) restano come oggi.
- **Registro delle modifiche** (`docs/invariants/change-log.md`): ogni
  scrittura della sezione Clienti lascia una voce, senza il valore dei
  contatti.
- **Cambi additivi** agli schemi di risposta (CLAUDE.md): i campi nuovi
  (`client`, `driveFolderId`, `driveFolderPath`) nascono con un default.

## Lasciato a chi costruisce

- **Prototipo** *(scelta di Claude)*: come per le altre aree, cartelle,
  clienti e campo cliente su task/backlog si fanno su entrambi i livelli dati
  del desktop, finto e vero, con seme e test, perché il prototipo resta la
  specifica.
- Forma esatta degli indici.
- Le fette: 1) cartelle nel Drive interno, 2) clienti nel progetto + cliente
  su task/backlog.

## Da verificare nel piano

- Che l'MCP resti alla pari (memoria «MCP con parità totale»): clienti,
  cartelle e campo cliente su task/backlog anche via MCP.
- Che il deploy-log abbia la voce: migrazioni, ordine, rollback.
