import { oauthCodes, oauthGrants, oauthTokens, type Db } from "@stubwise/db";
import { and, eq, inArray, isNull } from "drizzle-orm";

/**
 * «Accedi con Stubwise» (fetta 6): reset e cambio della password, azzeramento
 * del secondo fattore, disattivazione. I token OAuth della persona cadono e i
 * codici aperti spariscono (un codice emesso con la password di prima non
 * diventa un token dopo). Il CONSENSO resta: rientrando nell'app la persona non
 * rivede la schermata. Un modulo a sé, senza dipendenze dalle rotte, perché lo
 * chiamano `revokeMobilePats`, `resetSecondFactor` e la disattivazione.
 */
export async function revokeUserOAuthTokens(db: Pick<Db, "select" | "update" | "delete">, userId: string): Promise<void> {
  const grants = db.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.userId, userId));
  await db.update(oauthTokens).set({ revokedAt: new Date() }).where(and(inArray(oauthTokens.grantId, grants), isNull(oauthTokens.revokedAt)));
  await db.delete(oauthCodes).where(eq(oauthCodes.userId, userId));
}
