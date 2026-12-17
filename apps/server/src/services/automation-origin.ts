import { automationRuns, automations, type Db } from "@stubwise/db";
import type { DecisionAutomation } from "@stubwise/shared";
import { eq, inArray } from "drizzle-orm";

/**
 * L'automazione e il numero di ogni esecuzione data (sviluppo prodotti, fetta 4.2,
 * D10–D11), in UNA query: l'origine di una decisione chiesta o di una voce
 * registrata da un'automazione si DERIVA a lettura, mai scritta nell'evento.
 * Un'esecuzione che non c'è più non compare (la lettura dice null).
 */
export async function automationOriginsOf(db: Db, runIds: readonly (string | null | undefined)[]): Promise<Map<string, DecisionAutomation>> {
  const ids = [...new Set(runIds.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))];
  const out = new Map<string, DecisionAutomation>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ runId: automationRuns.id, n: automationRuns.n, automationId: automations.id, code: automations.code })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(inArray(automationRuns.id, ids));
  for (const r of rows) out.set(r.runId, { automationId: r.automationId, code: r.code, runNumber: r.n });
  return out;
}

/** L'esecuzione di una voce `automation` del registro, da `source_ref` (D11). */
export const runIdOfDecisionRef = (sourceRef: unknown): string | null => {
  const id = (sourceRef as { automationRunId?: unknown } | null)?.automationRunId;
  return typeof id === "string" ? id : null;
};
