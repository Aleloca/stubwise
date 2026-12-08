import { z } from "zod";

/**
 * Il corpo di una risposta che è un file (fetta 2 di «API pubbliche», Scelta
 * 6): la rotta dichiara `schema.produces: ["<mime>"]` e `200: FILE_BODY`.
 * `@fastify/swagger` lo mette sotto il MIME giusto con `format: binary`, e un
 * Buffer passa senza serializzazione.
 */
export const FILE_BODY = z.string().meta({ format: "binary" });
