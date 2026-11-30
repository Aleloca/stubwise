import { and, eq, inArray, isNotNull, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client.js";
import { emailProposalRecipients, notifications } from "./schema.js";

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Chiude TUTTE le card di una proposta della posta che non è più da decidere
 * (superata da un messaggio nuovo del thread, o risolta: chiusure automatiche,
 * design §4): quelle dei destinatari di una condivisa
 * (`email_proposal_recipients`), quella del proprietario di una di prima
 * (`proposal_notification_id`) e le copie di chi l'aveva ricevuta PASSATA
 * (`google.proposal_handed`, anche rinviate: torneranno, e non devono).
 *
 * Stava in `apps/worker/src/google/classify-v2.ts`; è qui perché la usano due
 * scrittori — la classificazione (superate) e `closures.ts` (risolte) — e il
 * package `db` non può importare dal worker. Restituisce gli id delle card
 * chiuse ADESSO (non quelle già gestite): «Riapri» le rimette aperte.
 */
export async function closeProposalCards(
  db: DbOrTx,
  proposal: { id: string; proposalNotificationId: string | null },
  now: Date | SQL,
): Promise<string[]> {
  const shared = await db
    .select({ notificationId: emailProposalRecipients.notificationId })
    .from(emailProposalRecipients)
    .where(and(eq(emailProposalRecipients.proposalId, proposal.id), isNotNull(emailProposalRecipients.notificationId)));
  const ids = [...shared.map((r) => r.notificationId!), ...(proposal.proposalNotificationId ? [proposal.proposalNotificationId] : [])];
  const closed: string[] = [];
  if (ids.length > 0) {
    const rows = await db
      .update(notifications)
      .set({ status: "handled", handledAt: now, snoozedUntil: null })
      .where(and(inArray(notifications.id, ids), ne(notifications.status, "handled")))
      .returning({ id: notifications.id });
    closed.push(...rows.map((r) => r.id));
  }
  const handed = await db
    .update(notifications)
    .set({ status: "handled", handledAt: now, snoozedUntil: null })
    .where(
      and(
        eq(notifications.kind, "google.proposal_handed"),
        sql`${notifications.event}->>'proposalId' = ${proposal.id}`,
        ne(notifications.status, "handled"),
      ),
    )
    .returning({ id: notifications.id });
  closed.push(...handed.map((r) => r.id));
  return closed;
}
