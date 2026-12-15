import { milestoneEvents, type Db } from "@stubwise/db";
import type { MilestoneActivityEntryView } from "@stubwise/shared";
import { asc, eq } from "drizzle-orm";
import { customFieldChangeReader } from "./custom-field-history.js";

/**
 * La storia di un traguardo (Wilco 1d, D5 decisa da 46): oggi solo i cambi
 * del CONFERMATO dei campi personalizzati, resi A LETTURA come quelli della
 * task (`customFieldChangeReader`). Le persone le maschera la rotta.
 */
export async function milestoneActivity(db: Db, milestoneId: string): Promise<MilestoneActivityEntryView[]> {
  const rows = await db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  const payloadOf = (r: (typeof rows)[number]) => (r.payload ?? {}) as Record<string, unknown>;
  const field = await customFieldChangeReader(db, rows.map(payloadOf));
  return rows.map((r) => {
    const payload = payloadOf(r);
    return {
      id: r.id,
      milestoneId,
      kind: "field_change" as const,
      authorId: r.actorId,
      at: r.createdAt.toISOString(),
      field: "customField",
      ...field.extras(payload),
      from: field.value(payload, "from"),
      to: field.value(payload, "to"),
      viaClaudeCode: r.actorId !== null && r.viaClient === "claude_code",
    };
  });
}
