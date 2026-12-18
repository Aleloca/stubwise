import { encrypt, instanceSettings, users } from "@stubwise/db";
import { parseServiceAccountKey, serviceAccountToken, type FetchImpl } from "@stubwise/google";
import { resetServiceAccountTokenCache } from "@stubwise/notifications";
import { googleServiceAccountKeySchema, googleServiceAccountSchema, type GoogleServiceAccount } from "@stubwise/shared";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { apiError } from "../errors.js";
import { recordChange } from "../services/change-log.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * IL SERVICE ACCOUNT GOOGLE DELL'ISTANZA (sviluppo prodotti, fetta 5, D5/D6).
 *
 * Crea e legge le cartelle dei traguardi nel Drive condiviso di cui è membro.
 * Lo gestisce chi ha `integrations.manage`, nella pagina delle Google Workspace.
 *
 * - **La chiave non esce mai**: la lettura dice solo se c'è, l'email
 *   dell'account e quando e da chi è stata impostata. Nessuna rotta la
 *   restituisce, nemmeno in parte.
 * - **Impostarla e toglierla chiede la riconferma** (`reauth`), come ogni
 *   segreto d'istanza: per questo le due rotte stanno fuori dal catalogo
 *   dell'MCP.
 * - **Prima di salvarla la si prova**: una chiave che Google rifiuta non si
 *   salva (`token_failed`).
 */

const ACCESS = { kind: "instance", permission: "integrations.manage" } as const;
const saObject = (email: string) => ({ type: "google_service_account", id: "instance", label: email });

export async function googleServiceAccountRoutes(instance: FastifyInstance, opts: { fetchImpl?: FetchImpl }): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  const view = async (): Promise<GoogleServiceAccount> => {
    const [row] = await app.db
      .select({ email: instanceSettings.googleSaEmail, at: instanceSettings.googleSaConfiguredAt, byId: users.id, byEmail: users.email })
      .from(instanceSettings)
      .leftJoin(users, eq(users.id, instanceSettings.googleSaConfiguredBy))
      .where(eq(instanceSettings.id, 1));
    if (!row?.email || !row.at) return { configured: false, email: null, configuredAt: null, configuredBy: null };
    return {
      configured: true,
      email: row.email,
      configuredAt: row.at.toISOString(),
      configuredBy: row.byId && row.byEmail ? { id: row.byId, email: row.byEmail } : null,
    };
  };

  app.get(
    "/",
    {
      config: {
        mcp: { action: "settings.googleServiceAccount", summary: "Il service account Google dell'istanza: se c'è, la sua email e quando è stato impostato. Mai la chiave.", effect: "read" },
        access: ACCESS,
      },
      schema: { response: { 200: googleServiceAccountSchema, ...authErrorResponses } },
    },
    async () => view(),
  );

  app.put(
    "/",
    {
      config: { access: ACCESS, reauth: true },
      schema: { body: googleServiceAccountKeySchema, response: { 200: googleServiceAccountSchema, 400: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      const parsed = parseServiceAccountKey(request.body.key);
      if (!parsed.ok) return apiError(reply, 400, "invalid_key", `The key is not a Google service account key (${parsed.error}).`);
      try {
        await serviceAccountToken({ key: parsed.key }, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
      } catch {
        return apiError(reply, 400, "token_failed", "Google did not accept this key.");
      }
      const email = parsed.key.clientEmail;
      await app.db.transaction(async (tx) => {
        const values = { googleSaKeyEncrypted: encrypt(request.body.key, app.encryptionKey), googleSaEmail: email, googleSaConfiguredAt: new Date(), googleSaConfiguredBy: request.user!.id };
        await tx.insert(instanceSettings).values({ id: 1, ...values }).onConflictDoUpdate({ target: instanceSettings.id, set: values });
        await recordChange(tx, { type: "google_service_account.configured", actor: request.user!, projectId: null, data: { object: saObject(email) } });
      });
      resetServiceAccountTokenCache();
      return view();
    },
  );

  app.delete(
    "/",
    {
      config: { access: ACCESS, reauth: true },
      schema: { response: { 204: z.null(), ...authErrorResponses } },
    },
    async (request, reply) => {
      await app.db.transaction(async (tx) => {
        const [old] = await tx
          .select({ email: instanceSettings.googleSaEmail })
          .from(instanceSettings)
          .where(sql`${instanceSettings.id} = 1 and ${instanceSettings.googleSaEmail} is not null`)
          .for("update");
        if (!old?.email) return;
        await tx
          .update(instanceSettings)
          .set({ googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null, googleSaConfiguredBy: null })
          .where(eq(instanceSettings.id, 1));
        await recordChange(tx, { type: "google_service_account.removed", actor: request.user!, projectId: null, data: { object: saObject(old.email) } });
      });
      resetServiceAccountTokenCache();
      return reply.code(204).send(null);
    },
  );
}
