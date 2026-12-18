import { allowBlockedTransitions, requireBlockChecks } from "@stubwise/db";
import { asBlocked, blockedMessage, visibleBlockerCode } from "../services/task-blocks.js";
import { changedFields, recordChange } from "../services/change-log.js";
import { projectObject } from "../services/project-settings-log.js";
import { projectStatuses, projects, ticketEvents, tickets, type Db, ticketStatusSql } from "@stubwise/db";
import { projectStatusViewSchema, statusFamilySchema, type ProjectStatusView, type StatusFamily } from "@stubwise/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { ProjectPermission } from "@stubwise/shared";
import type { RouteAccess } from "../auth/access.js";
import { fromParam } from "../auth/project-resolvers.js";
import { apiError } from "../errors.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * Stati e soglie «ferma» del progetto (integrazione area 2, fetta 1):
 * Impostazioni del progetto → Stati, come nel prototipo. Lo stato vero di una
 * task è `tickets.status_id` (`docs/invariants/tasks.md`; l'enum
 * `tickets.status` non c'è più dalla 0245, R3), e qui si calcola il
 * `legacy_status` (il ruolo) di ogni stato, con la regola del Task 2.
 */

const onProject = (permission: ProjectPermission | "member"): RouteAccess => ({
  kind: "project",
  permission,
  project: fromParam("projectId"),
});

const paramsSchema = z.object({ projectId: z.uuid() });

const putBodySchema = z.object({
  statuses: z
    .array(
      z.object({
        id: z.uuid().optional(),
        name: z.string().trim().min(1).max(60),
        family: statusFamilySchema,
      }),
    )
    .min(1)
    .max(30),
  /** Stato eliminato → stato (rimasto) dove vanno le sue task. */
  reassign: z.record(z.uuid(), z.uuid()).default({}),
});

type LegacyStatus = "open" | "in_progress" | "in_review" | "done" | "closed";

/**
 * «todo → open; active: il primo → in_progress, gli altri → in_review;
 * closed: il primo → done, gli altri → closed».
 */
export function legacyStatusesFor(families: readonly StatusFamily[]): LegacyStatus[] {
  const seen = { todo: 0, active: 0, closed: 0 };
  return families.map((family) => {
    const nth = seen[family]++;
    if (family === "todo") return "open";
    if (family === "active") return nth === 0 ? "in_progress" : "in_review";
    return nth === 0 ? "done" : "closed";
  });
}

export async function listStatuses(db: Pick<Db, "select">, projectId: string): Promise<ProjectStatusView[]> {
  const rows = await db
    .select({
      id: projectStatuses.id,
      projectId: projectStatuses.projectId,
      name: projectStatuses.name,
      family: projectStatuses.family,
      position: projectStatuses.position,
    })
    .from(projectStatuses)
    .where(eq(projectStatuses.projectId, projectId))
    .orderBy(asc(projectStatuses.position));
  return rows;
}

export async function projectStatusRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/:projectId/statuses",
    {
      config: { access: onProject("member"), mcp: { action: "projects.statuses", summary: "Gli stati delle task di un progetto, con famiglia e soglie di fermo.", effect: "read" } },
      schema: {
        params: paramsSchema,
        response: { 200: z.array(projectStatusViewSchema), 404: errorSchema, ...authErrorResponses },
      },
    },
    async (request) => listStatuses(app.db, request.params.projectId),
  );

  app.put(
    "/:projectId/statuses",
    {
      config: { access: onProject("project.settings.manage"), mcp: { action: "projects.setStatuses", summary: "Sostituisce gli stati delle task di un progetto (serve `project.settings.manage`).", effect: "destructive", note: "Manda l'elenco completo: uno stato omesso si elimina, e le sue task vanno spostate con `reassign`." } },
      schema: {
        params: paramsSchema,
        body: putBodySchema,
        response: {
          200: z.array(projectStatusViewSchema),
          400: errorSchema,
          404: errorSchema,
          // Sviluppo prodotti, fetta 2 (B4): una task bloccata spostata in un'altra famiglia.
          409: errorSchema,
          ...authErrorResponses,
        },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      const { statuses, reassign } = request.body;

      // Almeno uno stato per famiglia: senza un `closed` una task non si
      // chiuderebbe, senza un `todo` non nascerebbe.
      for (const family of statusFamilySchema.options) {
        if (!statuses.some((s) => s.family === family)) {
          return apiError(reply, 400, "status_family_missing", `At least one ${family} status is required`);
        }
      }

      const legacy = legacyStatusesFor(statuses.map((s) => s.family));
      // Tutto nella transazione, con gli stati del progetto bloccati (`FOR
      // UPDATE`): il conteggio delle task da spostare e lo spostamento vedono
      // la stessa fotografia, e due salvataggi concorrenti si mettono in fila
      // invece di finire in un 500.
      const outcome = await app.db.transaction(async (tx) => {
        // Area 7: un'operazione di MASSA (il trasloco, il cambio di famiglia),
        // non il gesto su una task. Senza, ogni task chiusa così sarebbe un
        // `task_closed` e le automazioni partirebbero a decine
        // (`docs/invariants/automations.md`, le due GUC).
        await tx.execute(sql`select set_config('stubwise.automation_events', 'off', true)`);
        const current = (await tx.execute(sql`
          select "id", "name", "family", "legacy_status" from "project_statuses"
          where "project_id" = ${projectId} order by "position" for update
        `)) as unknown as { id: string; name: string; family: string; legacy_status: string }[];
        const currentById = new Map(current.map((c) => [c.id, c]));
        const keptIds = statuses.flatMap((st) => (st.id ? [st.id] : []));
        if (new Set(keptIds).size !== keptIds.length || keptIds.some((id) => !currentById.has(id))) {
          return { error: "status_not_found" as const };
        }
        const kept = new Set(keptIds);
        const removed = current.filter((c) => !kept.has(c.id)).map((c) => c.id);

        // Uno stato eliminato con delle task vuole dove spostarle, verso uno
        // stato che resta.
        const moving =
          removed.length > 0
            ? await tx
                .select({ id: tickets.id, statusId: tickets.statusId, status: ticketStatusSql })
                .from(tickets)
                .where(inArray(tickets.statusId, removed))
                .for("update")
            : [];
        for (const statusId of new Set(moving.map((m) => m.statusId))) {
          const target = reassign[statusId];
          if (!target) return { error: "status_reassign_missing" as const };
          if (!kept.has(target)) return { error: "status_reassign_invalid" as const };
        }

        // Prima gli stati (così un trasloco verso uno stato che cambia
        // famiglia legge già quella nuova), poi le task, poi gli eliminati.
        for (const [position, st] of statuses.entries()) {
          if (st.id) {
            await tx
              .update(projectStatuses)
              .set({ name: st.name, family: st.family, position, legacyStatus: legacy[position]! })
              .where(and(eq(projectStatuses.id, st.id), eq(projectStatuses.projectId, projectId)));
          } else {
            await tx
              .insert(projectStatuses)
              .values({ projectId, name: st.name, family: st.family, position, legacyStatus: legacy[position]! });
          }
        }

        // Il trasloco è un fatto di SISTEMA: in SQL (niente `$onUpdate` di
        // Drizzle, quindi `updated_at` resta quello del lavoro vero) e con lo
        // `status_changed` di oggi, senza attore.
        for (const statusId of new Set(moving.map((m) => m.statusId))) {
          const target = reassign[statusId]!;
          // Sviluppo prodotti, fetta 2 (D4; review della #220, B4): una rimappatura nella STESSA famiglia definisce il
          // flusso, non il progresso, e il blocco vero non la ferma; verso un'altra famiglia decide
          // il trigger (una task bloccata → 409 `blocked_by_open`). Il cambio di famiglia di uno
          // stato non tocca `status_id`: esente (docs/invariants/task-blocks.md).
          const sameFamily = currentById.get(statusId)?.family === statuses.find((st) => st.id === target)?.family;
          if (sameFamily) await allowBlockedTransitions(tx);
          else await requireBlockChecks(tx);
          const moved = (await tx.execute(sql`
            update "tickets" set "status_id" = ${target}
            where "status_id" = ${statusId}
            returning "id", stubwise_ticket_status("status_id", "triaged_at") as "status"
          `)) as unknown as { id: string; status: string }[];
          const before = new Map(moving.filter((m) => m.statusId === statusId).map((m) => [m.id, m.status]));
          if (moved.length > 0) {
            await tx.insert(ticketEvents).values(
              moved.map((m) => ({
                ticketId: m.id,
                actorId: null,
                kind: "status_changed" as const,
                payload: { from: before.get(m.id) ?? m.status, to: m.status, fromStatusId: statusId, toStatusId: target },
              })),
            );
          }
        }
        if (removed.length > 0) await tx.delete(projectStatuses).where(inArray(projectStatuses.id, removed));

        // Uno stato che cambia FAMIGLIA porta con sé le sue task: il trigger
        // `tickets_state` (0245, R3) scatta quando una task cambia stato, non
        // quando cambia lo stato stesso. Qui, solo per gli stati la cui
        // famiglia è cambiata davvero (una rinomina o un riordino non toccano
        // le task): `closed_at` dalla famiglia nuova (entrando in closed la
        // data di adesso, uscendone null), e il segno dello smistamento solo
        // dentro todo. Lo `status` mostrato è derivato e segue da sé.
        const changed = statuses.flatMap((st) => {
          const before = st.id ? currentById.get(st.id) : undefined;
          return before && before.family !== st.family ? [st.id!] : [];
        });
        if (changed.length > 0) {
          await tx.execute(sql`
            update "tickets" t
            set "closed_at" = case when s."family" = 'closed' then coalesce(t."closed_at", now()) else null end,
                "triaged_at" = case when s."family" = 'todo' then t."triaged_at" else null end
            from "project_statuses" s
            where t."status_id" = s."id" and ${inArray(sql`s."id"`, changed)}
              and ((s."family" = 'closed') <> (t."closed_at" is not null)
                or (s."family" <> 'todo' and t."triaged_at" is not null))
          `);
        }
        // Area 9, F5: i valori stabili del prototipo — l'elenco dei nomi
        // nell'ordine, e «nome:famiglia» dei soli stati rimasti che hanno
        // cambiato famiglia. Un salvataggio uguale non scrive.
        const moved = statuses.flatMap((st) => {
          const was = st.id ? currentById.get(st.id) : undefined;
          return was && was.family !== st.family ? [{ was, now: st }] : [];
        });
        const diff = changedFields(
          { statuses: current.map((c) => c.name), statusFamilies: moved.map((m) => `${m.was.name}:${m.was.family}`) },
          { statuses: statuses.map((st) => st.name), statusFamilies: moved.map((m) => `${m.now.name}:${m.now.family}`) },
        );
        if (diff) {
          const [project] = await tx.select({ id: projects.id, code: projects.code }).from(projects).where(eq(projects.id, projectId));
          await recordChange(tx, { type: "project.statuses_changed", actor: request.user!, projectId, data: { object: projectObject(project!), ...diff } });
        }
        return { error: null };
      }).catch((error: unknown) => {
        // Sviluppo prodotti, fetta 2 (B4): una task bloccata spostata in un'altra famiglia: decide il trigger.
        const blocked = asBlocked(error);
        if (blocked) return { error: "blocked_by_open" as const, blockerId: blocked.blockerId };
        throw error;
      });
      if (outcome.error === "blocked_by_open") {
        return apiError(reply, 409, "blocked_by_open", blockedMessage(await visibleBlockerCode(app.db, request.user!, outcome.blockerId)));
      }
      if (outcome.error === "status_not_found") {
        return apiError(reply, 400, "status_not_found", "A status does not belong to this project");
      }
      if (outcome.error === "status_reassign_missing") {
        return apiError(reply, 400, "status_reassign_missing", "Choose where the status's tasks go");
      }
      if (outcome.error === "status_reassign_invalid") {
        return apiError(reply, 400, "status_reassign_invalid", "Tasks can move only to a status that stays");
      }
      return listStatuses(app.db, projectId);
    },
  );

  app.put(
    "/:projectId/stall-thresholds",
    {
      config: { access: onProject("project.settings.manage"), mcp: { action: "projects.setStallThresholds", summary: "Imposta dopo quanti giorni una task si considera ferma, per stato.", effect: "write" } },
      schema: {
        params: paramsSchema,
        body: z.object({
          activeDays: z.number().int().min(1).max(90),
          todoDays: z.number().int().min(1).max(90),
        }),
        response: {
          200: z.object({ activeDays: z.number().int(), todoDays: z.number().int() }),
          404: errorSchema,
          ...authErrorResponses,
        },
      },
    },
    async (request, reply) => {
      const { activeDays, todoDays } = request.body;
      // Area 9, F5: la voce con `changedFields` (i numeri in stringa), nella transazione.
      const row = await app.db.transaction(async (tx) => {
        const [current] = await tx
          .select({ id: projects.id, code: projects.code, activeDays: projects.stallActiveDays, todoDays: projects.stallTodoDays })
          .from(projects)
          .where(eq(projects.id, request.params.projectId))
          .for("no key update");
        if (!current) return null;
        await tx.update(projects).set({ stallActiveDays: activeDays, stallTodoDays: todoDays }).where(eq(projects.id, current.id));
        const diff = changedFields(
          { activeDays: String(current.activeDays), todoDays: String(current.todoDays) },
          { activeDays: String(activeDays), todoDays: String(todoDays) },
        );
        if (diff) await recordChange(tx, { type: "project.stall_thresholds_changed", actor: request.user!, projectId: current.id, data: { object: projectObject(current), ...diff } });
        return { activeDays, todoDays };
      });
      if (!row) return apiError(reply, 404, "project_not_found", "Project not found");
      return row;
    },
  );
}
