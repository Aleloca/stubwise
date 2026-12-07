import { inArray, sql } from "drizzle-orm";
import { dataEvents, type Db } from "@stubwise/db";
import { DATA_EVENT_RETENTION_DAYS, WEBHOOK_DELIVERY_RETENTION_DAYS } from "@stubwise/shared";

/**
 * Lo SMISTAMENTO degli eventi sui dati verso i webhook delle chiavi API (fetta
 * 3 di «API pubbliche», 7 dic 2026; invariante `docs/invariants/api-webhooks.md`).
 * Legge `data_events` non ancora smistati (il cursore dei webhook è
 * `dispatched_at`, non un numero: un cursore numerico perderebbe le righe di
 * una transazione che committa DOPO una più giovane) e crea una consegna per
 * ogni webhook acceso che vuole il tipo, la cui chiave è viva e copre il
 * progetto. Il filtro dei PERMESSI no: si valuta all'invio, a ogni tentativo.
 */

/** Il lock del giro: un solo smistamento alla volta (come il consumatore delle automazioni). */
export const FANOUT_LOCK_KEY = 7_207_101;
export const FANOUT_BATCH = 200;

export interface FanOutDeps {
  db: Db;
  log?: (msg: string) => void;
}

/** Un giro: smista al più {@link FANOUT_BATCH} eventi e pota il vecchio. Restituisce gli eventi smistati. */
export async function fanOutDataEvents(deps: FanOutDeps): Promise<number> {
  const { db } = deps;
  return db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(${FANOUT_LOCK_KEY}) as ok`);
    if (!lock?.ok) return 0;
    const events = await tx.execute<{ id: string }>(sql`
      select id from data_events
      where dispatched_at is null
      order by txid, occurred_at
      limit ${FANOUT_BATCH}
      for update skip locked
    `);
    for (const { id } of events) {
      // Un `*.updated` che trova, per quel webhook e quell'oggetto, una consegna
      // dello stesso tipo ancora mai tentata non ne crea un'altra: `data` si
      // costruisce all'invio e porterebbe lo stesso stato. I suoi `changes` si
      // uniscono a quelli della consegna in attesa. Un RINVIO manuale
      // (`resend_of`) non conta: ripete una consegna passata così com'era, e un
      // evento nuovo che ci si unisse sparirebbe dentro di lui.
      await tx.execute(sql`
        update api_key_webhook_deliveries d
        set event_payload = jsonb_set(d.event_payload, '{changes}', (
          select coalesce(to_jsonb(array_agg(distinct c)), '[]'::jsonb)
          from jsonb_array_elements_text(coalesce(d.event_payload -> 'changes', '[]'::jsonb) || coalesce(e.payload -> 'changes', '[]'::jsonb)) as c
        ))
        from data_events e
        where e.id = ${id} and e.type like '%.updated'
          and d.object_id = e.object_id and d.event_type = e.type
          and d.status = 'pending' and d.attempts = 0 and d.event_id <> e.id
          and d.resend_of is null
      `);
      await tx.execute(sql`
        insert into api_key_webhook_deliveries (webhook_id, event_id, event_type, project_id, object_id, event_payload, occurred_at)
        select w.id, e.id, e.type, e.project_id, e.object_id, e.payload, e.occurred_at
        from data_events e
        join api_key_webhooks w on w.enabled and e.type = any (w.events)
        join api_keys k on k.id = w.api_key_id
        where e.id = ${id}
          and k.revoked_at is null
          and (k.expires_at is null or k.expires_at > now())
          and (k.all_projects or exists (select 1 from api_key_projects p where p.api_key_id = k.id and p.project_id = e.project_id))
          and not (e.type like '%.updated' and exists (
            select 1 from api_key_webhook_deliveries d
            where d.webhook_id = w.id and d.object_id = e.object_id and d.event_type = e.type and d.status = 'pending' and d.attempts = 0
              and d.resend_of is null
          ))
        on conflict do nothing
      `);
    }
    if (events.length > 0) {
      await tx.update(dataEvents).set({ dispatchedAt: sql`now()` }).where(inArray(dataEvents.id, events.map((e) => e.id)));
    }
    // La potatura: gli eventi smistati da più di 7 giorni, le consegne chiuse da più di 30.
    await tx.execute(sql`delete from data_events where dispatched_at < now() - make_interval(days => ${DATA_EVENT_RETENTION_DAYS})`);
    await tx.execute(sql`delete from api_key_webhook_deliveries where status <> 'pending' and created_at < now() - make_interval(days => ${WEBHOOK_DELIVERY_RETENTION_DAYS})`);
    if (events.length > 0) deps.log?.(`[key-webhooks] smistati ${events.length} eventi`);
    return events.length;
  });
}
