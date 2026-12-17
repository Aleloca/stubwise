import type { FetchImpl } from "@stubwise/google";
import { projectDriveSettingsPatchSchema, projectDriveSettingsSchema, type ProjectPermission } from "@stubwise/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { fromParam } from "../auth/project-resolvers.js";
import type { RouteAccess } from "../auth/access.js";
import { getDriveSettings, updateDriveSettings } from "../drive/milestone-folders.js";
import { DriveError } from "../drive/service.js";
import { apiError } from "../errors.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * Sviluppo prodotti, fetta 5: il Drive per traguardo. Tutte rotte del PROGETTO
 * (`onProject`): col token di un'app passano allo scope come ogni rotta di
 * progetto (D3), e non toccano la casella di nessuno. Le cartelle le crea il
 * service account dell'istanza.
 */

const onProject = (permission: ProjectPermission | "member"): RouteAccess => ({ kind: "project", permission, project: fromParam("projectId") });
const errors = { ...authErrorResponses, 400: errorSchema, 404: errorSchema, 409: errorSchema, 502: errorSchema };
const projectParams = z.object({ projectId: z.uuid() });

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DriveError) return apiError(reply, error.status, error.code, error.message);
    throw error;
  }
}

export async function driveMilestoneRoutes(instance: FastifyInstance, opts: { fetchImpl?: FetchImpl }): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const deps = () => ({ db: app.db, encryptionKey: app.encryptionKey, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });

  app.get(
    "/projects/:projectId/drive/settings",
    {
      config: {
        access: onProject("member"),
        mcp: { action: "drive.settings", summary: "La cartella madre del Drive di un progetto e il modello delle sottocartelle dei traguardi, e se l'istanza ha il service account.", effect: "read" },
      },
      schema: { params: projectParams, response: { 200: projectDriveSettingsSchema, ...errors } },
    },
    async (request) => getDriveSettings(app.db, request.params.projectId),
  );

  app.put(
    "/projects/:projectId/drive/settings",
    {
      config: {
        access: onProject("project.settings.manage"),
        mcp: {
          action: "drive.updateSettings",
          summary: "Cambia la cartella madre (il link di una cartella di un Drive condiviso, o null) e il modello delle sottocartelle dei traguardi di un progetto.",
          effect: "write",
          note: "La madre si verifica col service account dell'istanza: deve stare in un Drive condiviso in cui è «Gestore contenuti». Al più 20 sottocartelle, un livello, senza «/».",
        },
      },
      schema: { params: projectParams, body: projectDriveSettingsPatchSchema, response: { 200: projectDriveSettingsSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateDriveSettings(deps(), request.user!, request.params.projectId, request.body)),
  );
}
