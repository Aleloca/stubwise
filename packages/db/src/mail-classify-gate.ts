import { sql, type SQL } from "drizzle-orm";
import { emailMessages, googleAccounts } from "./schema.js";

/**
 * La CASELLA di un messaggio accetta proposte (2 dic 2026), in UN posto: le
 * proposte accese, la casella non disattivata e il taglio `proposals_since` —
 * né la posta letta prima di riaccendere le proposte (`created_at`), né
 * quella RICEVUTA prima della prima connessione della casella
 * (`received_at`, revisione della #164).
 *
 * La usano il claim della classificazione (`apps/worker/src/google/
 * classify-v2.ts`) e «Repropose» di un messaggio fallito (`apps/server/src/
 * routes/me-mail.ts`): una rotta che rimettesse in coda un messaggio che il
 * worker non sceglie più lo lascerebbe `new` per sempre, senza avviso né
 * pulsante. Va usata in una query su `email_messages` (il riferimento alla
 * riga è correlato).
 */
export function mailboxTakesProposals(): SQL {
  return sql`exists (select 1 from ${googleAccounts} where ${googleAccounts.id} = ${emailMessages.accountId}
    and ${googleAccounts.proposalsEnabled} and ${googleAccounts.disabledAt} is null
    and (${googleAccounts.proposalsSince} is null or (${emailMessages.createdAt} >= ${googleAccounts.proposalsSince} and ${emailMessages.receivedAt} >= ${googleAccounts.proposalsSince})))`;
}
