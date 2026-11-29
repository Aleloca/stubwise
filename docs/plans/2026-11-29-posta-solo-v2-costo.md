# Posta solo v2: la misura del costo prima di accendere `MAIL_CLASSIFY_V2`

29 nov 2026. Riscrive il `cost.sql` citato dalla voce «Integrazione area 6,
fetta 2: la classificazione nuova» del deploy-log (il file non è mai entrato
nel repository). Tre query di **sola lettura**, da lanciare in produzione
(`docker compose exec postgres psql -U stubwise stubwise`), che rispondono a
una domanda: quanto costa classificare con la v2 TUTTA la posta, non solo
quella che oggi passa il cancello dell'ammissione.

Cosa cambia col flag acceso (verificato su `poller.ts` e `classify-v2.ts`):
col flag spento il cancello `admit()` tiene fuori una mail ricevuta (e la
scrive in `email_rejections`); col flag acceso il cancello NON gira, quindi
ogni mail ricevuta entra in `email_messages` e si classifica, una volta per
Message-ID, compresa la posta automatica (newsletter, notifiche: il golden
`mail-classify-v2` le porta a `low` senza azioni, ma il modello le legge).
Restano fuori dalla classificazione, come oggi, la posta MANDATA dalla
casella e il contesto dei thread (`admitted = false`), e le caselle senza
`proposals_enabled`. Quindi il costo di domani ≈ costo medio di una
classificazione di oggi × (email ammesse + email tenute fuori, di ogni motivo).

Le classificazioni stanno in `agent_runs` con `operation = 'mail_classify'`
e `phase` `email_classify` (posta) o `calendar_classify` (eventi): la riga la
scrive `classify.ts`, con `email_message_id` per la posta.

## 1. Le classificazioni degli ultimi 30 giorni, coi token e `cost_usd`

```sql
select phase,
       model,
       count(*)                                   as classificazioni,
       count(distinct email_message_id)           as email_distinte,
       sum(input_tokens)                          as input_tokens,
       sum(output_tokens)                         as output_tokens,
       sum(cache_read_tokens)                     as cache_read_tokens,
       sum(cache_creation_tokens)                 as cache_creation_tokens,
       round(sum(cost_usd), 4)                    as costo_usd,
       count(*) filter (where cost_usd is null)   as senza_costo,
       round(avg(cost_usd), 6)                    as costo_medio_usd,
       round(sum(cost_usd) / 30, 4)               as costo_al_giorno_usd
  from agent_runs
 where operation = 'mail_classify'
   and created_at > now() - interval '30 days'
 group by phase, model
 order by phase, costo_usd desc nulls last;
```

`senza_costo` > 0 vuol dire righe di un provider che non riporta il costo
(un account in abbonamento): per quelle vale la stima dai token, con le
tariffe della query «quanto avrebbe pesato la chat» della voce «Integrazione
area 6, fetta 3» del deploy-log.

## 2. Le email al giorno per casella (ammesse e no)

```sql
select date_trunc('day', m.received_at)::date        as giorno,
       a.email                                       as casella,
       count(*)                                      as email,
       count(*) filter (where m.admitted)            as ammesse,
       count(*) filter (where not m.admitted)        as contesto,
       count(*) filter (where m.classification_state = 'done')   as classificate,
       count(*) filter (where m.classification_state = 'failed') as fallite
  from email_messages m
  join google_accounts a on a.id = m.account_id
 where m.received_at > now() - interval '30 days'
   and m.kind = 'email'
 group by 1, 2
 order by 1 desc, 2;
```

`contesto` sono le email entrate solo come contesto (`admitted = false`: la
posta mandata dalla casella, il resto di un thread già noto): non si
classificano né oggi né con la v2, e NON vanno nella stima.

## 3. La posta tenuta fuori dall'ammissione

```sql
select date_trunc('day', r.rejected_at)::date   as giorno,
       a.email                                  as casella,
       r.reason                                 as motivo,
       count(*)                                 as email
  from email_rejections r
  join google_accounts a on a.id = r.account_id
 where r.rejected_at > now() - interval '30 days'
 group by 1, 2, 3
 order by 1 desc, 2, 3;
```

`motivo`: `no_match` (nessuna regola di progetto la prendeva), `denied_label`
(etichetta in lista d'esclusione), `automated` (mittente automatico). Con la
v2 diventano TUTTE classificazioni, `automated` compresa: è di solito la
parte più grossa, e per questo la query la tiene separata.

`email_rejections` è potata per data: se la finestra è più corta di 30
giorni, la media al giorno si calcola sui giorni che ci sono.

## La stima

Con i numeri delle tre query:

- `costo_medio_usd` (query 1, `email_classify`) = C;
- email al giorno che la v2 classificherà = media giornaliera di `ammesse`
  della query 2 + media giornaliera di tutte le righe della query 3 (ogni
  motivo) = N, per le sole caselle con `proposals_enabled`;
- costo al mese ≈ C × N × 30, da confrontare con
  `select monthly_budget_usd from instance_settings;` e da scrivere nella voce
  del deploy-log al posto della stima dichiarata (≈ 0,008 $ per email).

Il tetto giornaliero `GMAIL_MAX_PER_DAY`, il cooldown e il budget mensile
d'istanza restano i freni: se C × N supera il budget al giorno, si alza il
budget o si abbassa il tetto PRIMA di accendere.
