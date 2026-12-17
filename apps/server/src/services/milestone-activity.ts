import { milestoneEvents, type Db } from "@stubwise/db";
import type { SessionUser } from "../auth/session.js";
import type { MilestoneActivityEntryView } from "@stubwise/shared";
import { asc, eq, getTableColumns } from "drizzle-orm";
import { customFieldChangeReader } from "./custom-field-history.js";
import { viaAppNameSql, viaAppOf } from "./via-oauth-app.js";

/**
 * La storia di un traguardo (Sviluppo prodotti, fetta 1d, D5 decisa da 46): oggi solo i cambi
 * del CONFERMATO dei campi personalizzati, resi A LETTURA come quelli della
 * task (`customFieldChangeReader`). L'autore lo maschera la rotta, una persona
 * di un campo il lettore (1e, D6).
 */
export async function milestoneActivity(db: Db, milestoneId: string, viewer: Pick<SessionUser, "id" | "instancePermissions">): Promise<MilestoneActivityEntryView[]> {
  const rows = await db
    .select({ ...getTableColumns(milestoneEvents), viaAppName: viaAppNameSql(milestoneEvents.viaOAuthAppId) })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  const payloadOf = (r: (typeof rows)[number]) => (r.payload ?? {}) as Record<string, unknown>;
  const field = await customFieldChangeReader(db, rows.map(payloadOf), viewer);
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
      viaApp: viaAppOf(r.viaOAuthAppId, r.viaAppName, r.actorId !== null),
    };
  });
}
