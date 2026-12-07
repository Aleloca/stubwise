# Shape — Le chiavi API (API pubbliche, fetta 1, 7 dic 2026)

Design: `docs/plans/2026-12-07-api-pubbliche-design.md` («Le chiavi API»).
Piano: `docs/plans/2026-12-07-api-pubbliche-piano-1-chiavi.md`, Task 9.

## 1. Lavoro e pubblico

Chi integra Stubwise con una dashboard o un servizio proprio crea una chiave
che non è di nessuno, con un perimetro di progetti e un ruolo. La usa SOLO
da un server. Chi gestisce le impostazioni di un progetto vede (e crea) le
chiavi del suo progetto; chi ha `api_keys.manage` le vede tutte.

## 2. Dove sta

- **Amministrazione → API keys** (gruppo istanza, dopo Outgoing webhooks),
  con `api_keys.manage`. Si crea su «tutti i progetti» o su un elenco, con
  un ruolo d'istanza facoltativo.
- **Progetto → Settings → API keys** (dopo Integration), con
  `project.settings.manage`: le chiavi che toccano il progetto, comprese
  quelle su «tutti». La creazione ha il progetto già scelto, niente «tutti»
  né ruolo d'istanza.

## 3. L'elenco

- Testata della pagina: h1 «API keys», l'intro (una chiave non è di
  nessuno; solo da un server), a destra **New API key** (primario).
- Interruttore **Show revoked** sopra l'elenco.
- Righe con filetto: nome (600); «Revoked» o «View only» `ink-faint`
  accanto. Sotto: il perimetro («All projects» o i codici, «+N you can't
  see»); poi in `ink-muted`, separati da «·»: ruolo di progetto, ruolo
  d'istanza (solo nell'Amministrazione), tetto al minuto, ultimo uso o
  «Never used», scadenza. In `text-xs` `ink-faint`: «Created by … on …».
- A destra **Edit**, **Regenerate**, **Revoke** (quiet), solo se il server
  dice `canManage`; senza, nessun bottone e «View only».
- Vuoto: «No API keys yet.».

## 4. Il dialogo (crea e modifica)

Nome (80); Progetti (radio «All projects, including future ones» /
«Selected projects» con le caselle dei progetti visibili; nel progetto il
codice e il nome, fissi; un perimetro con progetti invisibili non si tocca);
Project role; Instance role («None», mai un ruolo con full admin); Requests
a minute (1–6000); Expires on (data, vuoto = non scade). Creare chiede la
riconferma, poi il segreto nello stesso dialogo (`SecretOnce`) con
«You won't see it again: copy it now.» / «Non lo vedrai più: copialo ora.»
e come usarlo (`Authorization: Bearer …`). «Done» lo chiude per sempre.
Modificare manda solo i campi cambiati.

## 5. Rigenera e revoca

- Rigenera: conferma («The current secret stops working right away»),
  riconferma, poi il segreto nuovo una volta.
- Revoca: conferma, bottone pieno di pericolo; la riga esce dall'elenco
  attivo e resta sotto «Show revoked».

## 6. Errori

Sotto il modulo, in parole: `escalation` nomina i permessi che mancano;
`full_admin_not_allowed` «A key can't be an instance administrator: choose
a project role for all projects.»; `empty_perimeter`, `invalid_expiry`,
`revoked`, `forbidden`.

## 7. Il registro

Una voce scritta con una chiave dice «Key <nome>» / «Chiave <nome>»
(`actorName`): non è una persona, e il suo nome non si nasconde.
