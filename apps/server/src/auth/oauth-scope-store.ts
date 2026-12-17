import { runWithOAuthScopeStore } from "@stubwise/db";
import type { FastifyInstance } from "fastify";

/**
 * «Accedi con Stubwise» (fetta 6): apre lo store dello scope OAuth per OGNI
 * richiesta, con `run` dentro `onRequest` e il resto del ciclo della richiesta
 * nella sua callback (la stessa forma di `registerViaClientStore`, che arriva
 * fino all'handler). `requireAuth` lo riempie col token di un'app; senza, lo
 * scope resta `null` e gli helper non restringono niente. MAI `enterWith`:
 * dentro un hook di Fastify il suo contesto può non arrivare all'handler (un
 * test sul sorgente lo vieta).
 */
export function registerOAuthScopeStore(app: FastifyInstance): void {
  app.addHook("onRequest", (_request, _reply, done) => {
    runWithOAuthScopeStore(done);
  });
}
