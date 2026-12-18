import type { FetchImpl } from "@stubwise/google";
import { milestoneDriveFolderSchema, projectDriveSettingsPatchSchema, projectDriveSettingsSchema, type ProjectPermission } from "@stubwise/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { fromParam } from "../auth/project-resolvers.js";
import type { RouteAccess } from "../auth/access.js";
import { createFolderForMilestone, getDriveSettings, setMilestoneFolder, unsetMilestoneFolder, updateDriveSettings, viaOf } from "../drive/milestone-folders.js";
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
const milestoneParams = z.object({ projectId: z.uuid(), milestoneId: z.uuid() });
const createdSchema = z.object({ folder: milestoneDriveFolderSchema, existing: z.boolean() });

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

  app.post(
    "/projects/:projectId/milestones/:milestoneId/drive-folder",
    {
      config: {
        access: onProject("drive.manage"),
        mcp: {
          action: "drive.createMilestoneFolder",
          summary: "Crea su Google la cartella di un traguardo, con le sottocartelle del modello, dentro la cartella madre del progetto, e la collega al traguardo.",
          effect: "write",
          note: "La crea il service account dell'istanza, mai la casella di qualcuno. Un traguardo che ha già la cartella la restituisce (`existing`). Serve la madre nelle impostazioni Drive del progetto.",
        },
      },
      schema: { params: milestoneParams, response: { 201: createdSchema, 200: createdSchema, ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => {
        const r = await createFolderForMilestone(deps(), request.user!, viaOf(request.user!), request.params.projectId, request.params.milestoneId);
        return reply.code(r.existing ? 200 : 201).send(r);
      }),
  );

  app.put(
    "/projects/:projectId/milestones/:milestoneId/drive-folder",
    {
      config: {
        access: onProject("drive.manage"),
        mcp: {
          action: "drive.setMilestoneFolder",
          summary: "Lega a un traguardo una cartella Google già collegata al progetto, anche spostandola da un altro traguardo.",
          effect: "write",
          note: "Una cartella per traguardo: se il traguardo ne ha già una risponde 409.",
        },
      },
      schema: { params: milestoneParams, body: z.object({ folderLinkId: z.uuid() }), response: { 200: milestoneDriveFolderSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => setMilestoneFolder(app.db, request.user!, request.params.projectId, request.params.milestoneId, request.body.folderLinkId)),
  );

  app.delete(
    "/projects/:projectId/milestones/:milestoneId/drive-folder",
    {
      config: {
        access: onProject("drive.manage"),
        mcp: {
          action: "drive.unsetMilestoneFolder",
          summary: "Slega la cartella Google da un traguardo: resta collegata al progetto, e su Google non cambia niente.",
          effect: "destructive",
        },
      },
      schema: { params: milestoneParams, response: { 204: z.null(), ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => {
        await unsetMilestoneFolder(app.db, request.user!, request.params.projectId, request.params.milestoneId);
        return reply.code(204).send(null);
      }),
  );
}
