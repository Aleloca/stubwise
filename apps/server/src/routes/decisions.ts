import { registerPersonMask } from "../services/people-known.js";
import { decisionRequestViewSchema } from "@stubwise/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { apiError } from "../errors.js";
import { answerDecision, getDecision, listDecisions, withdrawDecision, type CloseResult } from "../services/decisions.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * `/api/decisions` (integrazione area 2, fetta 1): elenco, risposta e ritiro
 * delle richieste di decisione. Chiedere sta sotto la task
 * (`POST /api/tasks/:ticketId/decisions`). Una decisione di una task che chi
 * guarda non vede risponde 404 come una che non esiste.
 */

const idParamsSchema = z.object({ id: z.uuid() });

function sendClose(reply: FastifyReply, result: CloseResult) {
  if (result.ok) return result.decision;
  switch (result.error) {
    case "not_found":
      return apiError(reply, 404, "not_found", "Not found");
    case "forbidden":
      return apiError(reply, 403, "forbidden", "Only the person asked can answer, only the asker can withdraw");
    case "decision_closed":
      return apiError(reply, 409, "decision_closed", "The decision request is already closed");
    case "option_out_of_range":
      return apiError(reply, 400, "option_out_of_range", "No such option");
  }
}

/** Le chiavi persona delle richieste di decisione (registro, A11 r.1414); le usa anche la lettura in blocco. */
export const DECISION_PERSON_KEYS: ReadonlySet<string> = new Set(["askedById", "askedOfId", "byId"]);

export async function decisionRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  // Registro, A11 r.1414: chi guarda non riceve l'id di chi non conosce.
  registerPersonMask(app, DECISION_PERSON_KEYS);

  app.get(
    "/",
    {
      config: { access: { kind: "user" }, mcp: { action: "decisions.list", summary: "Le richieste di decisione fra persone, con domanda e opzioni, filtrabili per progetto, per task, per chi deve decidere (`askedOfId=me`) e per aperte o chiuse.", effect: "read", note: "Si risponde col tool `answer_decision_request`." } },
      schema: {
        querystring: z.object({
          /** Sviluppo prodotti, fetta 7: le richieste delle task di un progetto. Additivo. */
          projectId: z.uuid().optional(),
          taskId: z.uuid().optional(),
          askedOfId: z.union([z.uuid(), z.literal("me")]).optional(),
          open: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
        }),
        response: { 200: z.array(decisionRequestViewSchema), ...authErrorResponses },
      },
    },
    async (request) => listDecisions(app.db, request.user!, request.query),
  );

  // Sviluppo prodotti, fetta 7: una richiesta per id, la resa dei webhook `decision_request.*`.
  // Una richiesta di una task che chi guarda non vede è 404, come l'elenco.
  app.get(
    "/:id",
    {
      config: { access: { kind: "user" }, mcp: { action: "decisions.get", summary: "Una richiesta di decisione per id: domanda, opzioni, risposta o ritiro.", effect: "read", note: "Si risponde col tool `answer_decision_request`." } },
      schema: { params: idParamsSchema, response: { 200: decisionRequestViewSchema, 404: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => (await getDecision(app.db, request.user!, request.params.id)) ?? apiError(reply, 404, "not_found", "Not found"),
  );

  const closeResponses = {
    200: decisionRequestViewSchema,
    400: errorSchema,
    404: errorSchema,
    409: errorSchema,
    ...authErrorResponses,
  };

  app.post(
    "/:id/answer",
    {
      config: { access: { kind: "user" }, mcp: { action: "decisions.answer", summary: "Risponde a una richiesta di decisione fatta a te su una task.", effect: "write", tool: "answer_decision_request" } },
      schema: {
        params: idParamsSchema,
        body: z.union([
          z.object({ optionIndex: z.number().int().min(0).max(7) }),
          z.object({ text: z.string().trim().min(1).max(2000) }),
        ]),
        response: closeResponses,
      },
    },
    async (request, reply) => sendClose(reply, await answerDecision(app.db, request.user!, request.params.id, request.body)),
  );

  app.post(
    "/:id/withdraw",
    {
      config: { access: { kind: "user" }, mcp: { action: "decisions.withdraw", summary: "Ritira una richiesta di decisione che hai fatto tu.", effect: "write", tool: "answer_decision_request" } },
      schema: { params: idParamsSchema, response: closeResponses },
    },
    async (request, reply) => sendClose(reply, await withdrawDecision(app.db, request.user!, request.params.id)),
  );
}
