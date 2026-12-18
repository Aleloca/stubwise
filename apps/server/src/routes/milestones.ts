import {
  customFieldValueEntrySchema,
  MAX_CUSTOM_VALUES_PATCH,
  milestoneCountsSchema,
  milestoneDraftSchema,
  milestonePatchSchema,
  milestoneSchema,
  milestoneWithCountsSchema,
  ticketStatusSchema,
} from "@stubwise/shared";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { routePermissions } from "../auth/access.js";
import { fromBody, fromMilestone, fromQuery } from "../auth/project-resolvers.js";
import type { Db } from "@stubwise/db";
import { milestones, tickets, ticketStatusSql } from "@stubwise/db";
import { apiError } from "../errors.js";
import { authErrorResponses, errorSchema, isUniqueViolation } from "./shared.js";
import { createMilestone, deleteMilestone } from "../services/milestones.js";
import { customFieldValuesForMilestones, CustomFieldValueError, valueErrorMessage, writeFieldValuesTx, type ValueViewer } from "../services/custom-field-values.js";
import { registerPersonMask } from "../services/people-known.js";
import { driveFoldersOfMilestones } from "../drive/milestone-folders.js";

/** Le persone nelle risposte dei traguardi (Sviluppo prodotti, fetta 1d): chi ha scritto un valore o una bozza, l'autore di una voce della storia. */
export const MILESTONE_PERSON_KEYS: ReadonlySet<string> = new Set(["updatedById", "byId", "authorId"]);

/**
 * Stato terminale "completato" di un ticket ai fini dell'avanzamento di una
 * milestone: "done". È lo stato che indica lavoro concluso (la PR è mergiata /
 * il fix è completato); "closed" è invece una chiusura amministrativa (es.
 * non-faremo) e NON conta come completato.
 */
const COMPLETED_STATUS = "done" satisfies z.infer<typeof ticketStatusSchema>;

/**
 * Schemi di richiesta e risposta: vivono in `@stubwise/shared`, così la web app
 * ne deriva i propri tipi invece di riscriverli. È la ragione per cui la
 * creazione dalla UI aveva potuto divergere dal body atteso dal server senza
 * che nulla se ne accorgesse.
 */
/**
 * Sviluppo prodotti, fetta 4.1 (P1, decisione del maintainer): `customFields` facoltativo, i
 * valori dei campi del traguardo scritti nella STESSA transazione della
 * creazione (come `PATCH …/fields`: lock, persone e aziende, storia), così
 * l'inizio «traguardo creato» delle automazioni li vede sempre. Additivo.
 */
const createMilestoneBodySchema = milestoneDraftSchema.extend({
  customFields: z
    .array(customFieldValueEntrySchema)
    .max(MAX_CUSTOM_VALUES_PATCH)
    .refine((v) => new Set(v.map((e) => e.key)).size === v.length, { message: "keys must be distinct" })
    .optional(),
});
const updateMilestoneBodySchema = milestonePatchSchema;

const listMilestonesQuerySchema = z.object({ projectId: z.uuid() });
const idParamsSchema = z.object({ id: z.uuid() });

type MilestoneRow = typeof milestones.$inferSelect;
type Counts = z.infer<typeof milestoneCountsSchema>;

/** Counts a zero, con tutti gli stati ticket presenti nel byStatus. */
function emptyCounts(): Counts {
  const byStatus = Object.fromEntries(
    ticketStatusSchema.options.map((s) => [s, 0]),
  ) as Counts["byStatus"];
  return { total: 0, completed: 0, byStatus };
}

/** Proiezione pubblica senza avanzamento né valori dei campi (il polso dei progetti la usa così). */
export function toPublicMilestone(row: MilestoneRow): Omit<z.infer<typeof milestoneSchema>, "customFields"> {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    dueDate: row.dueDate?.toISOString() ?? null,
    status: row.status,
    closedAt: row.closedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    automationCreated: row.automationRunId !== null,
    // Sviluppo prodotti, fetta 5: null qui; OGNI rotta che restituisce un traguardo esistente la deriva
    // con `driveFoldersOfMilestones` (dettaglio, elenco, modifica, il prossimo del polso). Un traguardo appena creato non ne ha.
    driveFolder: null,
  };
}

/** Proiezione pubblica con avanzamento. */
function toPublicMilestoneWithCounts(
  row: MilestoneRow,
  counts: Counts,
  customFields: z.infer<typeof milestoneWithCountsSchema>["customFields"],
  driveFolder: z.infer<typeof milestoneWithCountsSchema>["driveFolder"] = null,
): z.infer<typeof milestoneWithCountsSchema> {
  return { ...toPublicMilestone(row), customFields, counts, driveFolder };
}

/** I valori dei campi di UN traguardo (Sviluppo prodotti, fetta 1d, D7). */
async function fieldsOf(db: Db, viewer: ValueViewer, id: string) {
  return (await customFieldValuesForMilestones(db, viewer, [id])).get(id) ?? [];
}

/**
 * I ticket che contano nell'avanzamento per chi guarda: la regola di
 * `tickets.view_all` (senza, solo quelli che ha chiesto lui), come
 * nell'elenco dei ticket — un conteggio non dice quanti ticket altrui ci sono.
 * `undefined` = tutti.
 */
export function countedTickets(request: FastifyRequest): SQL | undefined {
  return routePermissions(request).has("tickets.view_all")
    ? undefined
    : eq(tickets.requestedByUserId, request.user!.id);
}

/**
 * Avanzamento di UNA milestone, con una sola aggregazione SQL sui ticket della
 * milestone raggruppati per stato. Usato dal dettaglio e dal PATCH.
 */
async function countsForMilestone(
  db: Db,
  milestoneId: string,
  counted: SQL | undefined,
): Promise<Counts> {
  const rows = await db
    .select({ status: ticketStatusSql, count: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.milestoneId, milestoneId), counted))
    .groupBy(ticketStatusSql);
  const counts = emptyCounts();
  for (const row of rows) {
    counts.byStatus[row.status] = row.count;
    counts.total += row.count;
    if (row.status === COMPLETED_STATUS) counts.completed = row.count;
  }
  return counts;
}

/**
 * Carica una milestone e il suo avanzamento. Restituisce null se la milestone
 * non esiste (i chiamanti traducono in 404).
 */
export async function loadMilestoneWithCounts(
  db: Db,
  viewer: ValueViewer,
  id: string,
  counted: SQL | undefined,
): Promise<z.infer<typeof milestoneWithCountsSchema> | null> {
  const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
  if (!row) return null;
  const counts = await countsForMilestone(db, id, counted);
  return toPublicMilestoneWithCounts(row, counts, await fieldsOf(db, viewer, id), (await driveFoldersOfMilestones(db, [id])).get(id) ?? null);
}

/**
 * I traguardi di un progetto con l'avanzamento, i valori dei campi e la
 * cartella, come `GET /api/milestones?projectId=` (anche per la lettura in
 * blocco, Sviluppo prodotti, fetta 7).
 */
export async function listMilestonesWithCounts(
  db: Db,
  viewer: ValueViewer,
  projectId: string,
  counted: SQL | undefined,
): Promise<z.infer<typeof milestoneWithCountsSchema>[]> {
  const rows = await db
    .select()
    .from(milestones)
    .where(eq(milestones.projectId, projectId))
    // open prima di closed; poi dueDate asc con NULLS LAST; poi name.
    .orderBy(
      sql`case when ${milestones.status} = 'open' then 0 else 1 end`,
      sql`${milestones.dueDate} asc nulls last`,
      asc(milestones.name),
    );

  // UNA sola aggregazione per tutto il progetto: i counts di OGNI milestone
  // in una query (GROUP BY milestone_id, status), poi mappati in memoria.
  // Niente N+1.
  const aggRows = await db
    .select({
      milestoneId: tickets.milestoneId,
      status: ticketStatusSql,
      count: sql<number>`count(*)::int`,
    })
    .from(tickets)
    .where(
      and(
        eq(tickets.projectId, projectId),
        sql`${tickets.milestoneId} is not null`,
        counted,
      ),
    )
    .groupBy(tickets.milestoneId, ticketStatusSql);

  const countsByMilestone = new Map<string, Counts>();
  for (const row of aggRows) {
    if (row.milestoneId === null) continue;
    let counts = countsByMilestone.get(row.milestoneId);
    if (!counts) {
      counts = emptyCounts();
      countsByMilestone.set(row.milestoneId, counts);
    }
    counts.byStatus[row.status] = row.count;
    counts.total += row.count;
    if (row.status === COMPLETED_STATUS) counts.completed = row.count;
  }

  // I valori dei campi di TUTTI i traguardi in una query (D7), non una per traguardo.
  const fields = await customFieldValuesForMilestones(db, viewer, rows.map((r) => r.id));
  // Sviluppo prodotti, fetta 5: le cartelle Google dei traguardi, in una query.
  const folders = await driveFoldersOfMilestones(db, rows.map((r) => r.id));
  return rows.map((row) =>
    toPublicMilestoneWithCounts(row, countsByMilestone.get(row.id) ?? emptyCounts(), fields.get(row.id) ?? [], folders.get(row.id) ?? null),
  );
}

/**
 * Route delle milestone, registrate sotto /api/milestones. Leggerle basta
 * essere membri del progetto; crearle, modificarle e cancellarle è
 * pianificare i ticket (`tickets.edit`), lavoro quotidiano e non un
 * privilegio di chi gestisce il progetto.
 */
export async function milestoneRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  // Registro, A11 r.1414: chi guarda non riceve l'id di chi non conosce.
  registerPersonMask(app, MILESTONE_PERSON_KEYS);

  app.post(
    "/",
    {
      config: { access: { kind: "project", permission: "tickets.edit", project: fromBody("projectId") }, mcp: { action: "milestones.create", summary: "Crea un traguardo in un progetto (nome, data).", effect: "write" } },
      schema: {
        body: createMilestoneBodySchema,
        response: {
          201: milestoneSchema,
          400: errorSchema,
          404: errorSchema,
          409: errorSchema,
          ...authErrorResponses,
        },
      },
    },
    async (request, reply) => {
      // La mutazione vive in `services/milestones.ts`: qui resta solo la
      // traduzione degli errori tipizzati in risposte HTTP.
      const { customFields, ...draft } = request.body;
      let result: Awaited<ReturnType<typeof createMilestone>>;
      try {
        result = await app.db.transaction(async (tx) => {
          const r = await createMilestone(tx, draft);
          if (r.ok && customFields && customFields.length > 0) {
            await writeFieldValuesTx(tx, request.user!.id, { kind: "milestone", id: r.milestone.id }, customFields);
          }
          return r;
        });
      } catch (error) {
        // Un valore che non va: niente traguardo (tutto o niente, come la PATCH dei campi).
        if (error instanceof CustomFieldValueError) return apiError(reply, 400, error.code, valueErrorMessage(error));
        throw error;
      }
      if (!result.ok) {
        if (result.error === "project_not_found") {
          return apiError(reply, 404, "project_not_found", "Project not found");
        }
        if (result.error === "repository_not_in_project") {
          return apiError(
            reply,
            400,
            "repository_not_in_project",
            "Repository not found in this project",
          );
        }
        return apiError(
          reply,
          409,
          "milestone_exists",
          "A milestone with this name already exists in the project",
        );
      }
      // Un traguardo appena nato ha i valori scritti con lui (P1), o nessuno.
      const fields = customFields && customFields.length > 0 ? await fieldsOf(app.db, request.user!, result.milestone.id) : [];
      return await reply.code(201).send({ ...toPublicMilestone(result.milestone), customFields: fields });
    },
  );

  app.get(
    "/",
    {
      config: { access: { kind: "project", permission: "member", project: fromQuery("projectId") }, mcp: { action: "milestones.list", summary: "I traguardi di un progetto, con date e avanzamento.", effect: "read" } },
      schema: {
        querystring: listMilestonesQuerySchema,
        response: { 200: z.array(milestoneWithCountsSchema), 400: errorSchema, ...authErrorResponses },
      },
    },
    async (request) => listMilestonesWithCounts(app.db, request.user!, request.query.projectId, countedTickets(request)),
  );

  app.get(
    "/:id",
    {
      config: { access: { kind: "project", permission: "member", project: fromMilestone("id") }, mcp: { action: "milestones.get", summary: "Il dettaglio di un traguardo.", effect: "read" } },
      schema: {
        params: idParamsSchema,
        response: { 200: milestoneWithCountsSchema, 404: errorSchema, ...authErrorResponses },
      },
    },
    async (request, reply) => {
      const result = await loadMilestoneWithCounts(app.db, request.user!, request.params.id, countedTickets(request));
      if (!result) return apiError(reply, 404, "milestone_not_found", "Milestone not found");
      return result;
    },
  );

  app.patch(
    "/:id",
    {
      config: { access: { kind: "project", permission: "tickets.edit", project: fromMilestone("id") }, mcp: { action: "milestones.update", summary: "Modifica un traguardo (nome, data, stato).", effect: "write" } },
      schema: {
        params: idParamsSchema,
        body: updateMilestoneBodySchema,
        response: {
          200: milestoneWithCountsSchema,
          400: errorSchema,
          404: errorSchema,
          409: errorSchema,
          ...authErrorResponses,
        },
      },
    },
    async (request, reply) => {
      const { name, description, dueDate, status } = request.body;

      const updates: Partial<typeof milestones.$inferInsert> = {};
      if (name !== undefined) updates.name = name;
      if (description !== undefined) updates.description = description;
      if (dueDate !== undefined) updates.dueDate = dueDate === null ? null : new Date(dueDate);
      if (status !== undefined) {
        updates.status = status;
        // `closedAt` lo governa il passaggio di stato, non il client: chiudere
        // la data la mette, riaprire la toglie. Una PATCH che non tocca
        // `status` non ci mette mano. Non è idempotente sul valore — richiudere
        // una milestone già chiusa riscrive la data — ma la seconda chiusura è
        // comunque l'ultima, e non esiste uno stato "chiusa senza data".
        updates.closedAt = status === "closed" ? new Date() : null;
      }

      if (Object.keys(updates).length === 0) {
        return apiError(reply, 400, "no_fields", "Provide at least one field to update");
      }

      const id = request.params.id;
      try {
        const updated = await app.db
          .update(milestones)
          .set(updates)
          .where(eq(milestones.id, id))
          .returning();
        if (updated.length === 0) {
          return apiError(reply, 404, "milestone_not_found", "Milestone not found");
        }
        const counts = await countsForMilestone(app.db, id, countedTickets(request));
        return toPublicMilestoneWithCounts(updated[0]!, counts, await fieldsOf(app.db, request.user!, id), (await driveFoldersOfMilestones(app.db, [id])).get(id) ?? null);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return apiError(reply, 409, "milestone_exists", "A milestone with this name already exists in the project");
        }
        throw error;
      }
    },
  );

  app.delete(
    "/:id",
    {
      config: { access: { kind: "project", permission: "tickets.edit", project: fromMilestone("id") }, mcp: { action: "milestones.delete", summary: "Elimina un traguardo; le task restano, senza traguardo.", effect: "destructive" } },
      schema: {
        params: idParamsSchema,
        response: { 204: z.null(), 404: errorSchema, ...authErrorResponses },
      },
    },
    async (request, reply) => {
      // I ticket assegnati alla milestone passano a milestone_id null via FK
      // (ON DELETE SET NULL): non vengono cancellati.
      if (!(await deleteMilestone(app.db, request.params.id))) {
        return apiError(reply, 404, "milestone_not_found", "Milestone not found");
      }
      return reply.code(204).send(null);
    },
  );
}
