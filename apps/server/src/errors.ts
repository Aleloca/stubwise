import type { FastifyReply } from "fastify";

/**
 * Invia una risposta di errore user-facing standard: `{ code, message }` con
 * `code` stabile (snake_case, indipendente dalla lingua, pensato per la UI)
 * e `message` in inglese come fallback leggibile. Gli errori di validazione
 * Zod hanno `code: "FST_ERR_VALIDATION"` (generato da Fastify, letto per nome
 * dall'app: non si rinomina) e il `message` che dice il campo («body/email …»).
 * Gli altri errori senza codice lo ricevono dall'error handler
 * (`fallbackErrorCode`), il 500 è `internal_error`, una rotta inesistente
 * `route_not_found`.
 */
export function apiError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(status).send({ code, message });
}
