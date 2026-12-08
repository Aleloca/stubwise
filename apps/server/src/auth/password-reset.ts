import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { passwordResetTokens, users } from "@stubwise/db";
import type { Db } from "@stubwise/db";
import { z } from "zod";
import { personObject, recordChange } from "../services/change-log.js";
import { hashServerKey } from "../routes/shared.js";

import { PASSWORD_RESET_TTL_MS } from "@stubwise/shared";

/** Validità di un link di reset: la costante sta in `@stubwise/shared` (la frase dell'app la usa). */
export { PASSWORD_RESET_TTL_MS };

/**
 * Policy della password alla CREAZIONE — setup, registrazione, reset, cambio
 * dal profilo. In un posto solo perché quattro copie del «min 8» sono quattro
 * occasioni di farle divergere. Il login non la applica (vedi `/login`).
 */
export const newPasswordSchema = z.string().min(8, "la password deve avere almeno 8 caratteri");

/**
 * Hash del token di reset come lo salva il DB: lo sha256 hex, lo stesso dei
 * PAT (`hashServerKey`). Il token in chiaro esiste solo nell'URL consegnato
 * all'admin, mai in tabella.
 */
export function hashResetToken(token: string): string {
  return hashServerKey(token);
}

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Cancella i link di reset NON usati di un utente. Li chiama chi ne emette uno
 * nuovo (in ogni momento c'è al più un link vivo) e chi cambia la password dal
 * profilo (un link emesso prima riscriverebbe una password che l'utente ha
 * appena scelto). Le righe già usate restano: sono la storia.
 */
export async function revokePendingResetTokens(db: DbOrTx, userId: string): Promise<void> {
  await db
    .delete(passwordResetTokens)
    .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
}

/**
 * Emette un link di reset per `userId`, annullando i precedenti, in UNA
 * transazione con la riga dell'utente bloccata (`FOR UPDATE`): due reset
 * concorrenti per lo stesso utente si serializzano e alla fine resta vivo un
 * solo link. Ritorna `null` se l'utente non esiste.
 */
export async function issuePasswordResetToken(
  db: Db,
  userId: string,
  actor: { id: string; email: string },
): Promise<{ token: string; expiresAt: Date } | null> {
  const createdByUserId = actor.id;
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: users.id, email: users.email, deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    // Una persona disattivata non riceve un link (review di F1, m6): non
    // entrerebbe, e la lettura del link ne rivelerebbe l'email.
    if (!target || target.deactivatedAt) return null;
    // Area 9, F2: la voce del registro nella transazione del link. Il token
    // non entra mai nella voce.
    await recordChange(tx, { type: "person.password_reset_link_created", actor, projectId: null, data: { object: personObject(target) } });
    await revokePendingResetTokens(tx, userId);
    await tx.insert(passwordResetTokens).values({
      userId,
      tokenHash: hashResetToken(token),
      expiresAt,
      createdByUserId,
    });
    return { token, expiresAt };
  });
}

/**
 * Il link VIVO (esiste, non usato, non scaduto) che corrisponde a `token`, con
 * l'email del suo utente; `null` in ogni altro caso, SENZA dire quale: chi
 * chiama risponde allo stesso modo a inesistente, scaduto e usato.
 */
export async function findLiveResetToken(
  db: Db,
  token: string,
): Promise<{ id: string; userId: string; email: string; expiresAt: Date } | null> {
  const [row] = await db
    .select({
      id: passwordResetTokens.id,
      userId: passwordResetTokens.userId,
      email: users.email,
      expiresAt: passwordResetTokens.expiresAt,
    })
    .from(passwordResetTokens)
    .innerJoin(users, eq(passwordResetTokens.userId, users.id))
    .where(
      and(
        eq(passwordResetTokens.tokenHash, hashResetToken(token)),
        // L'utente di sistema «Claude» non ha password da reimpostare (fetta 3e).
        eq(users.isAgent, false),
        eq(users.isApiKey, false),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, new Date()),
      ),
    );
  return row ?? null;
}
