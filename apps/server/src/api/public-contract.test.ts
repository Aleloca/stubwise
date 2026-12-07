import { opaque } from "@stubwise/shared";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "../app.js";
import { createRouteCollector } from "../mcp/catalog.js";
import { isPublicRoute } from "./public-surface.js";

/**
 * Il contratto dell'API pubblica (fetta 2 di «API pubbliche», Task 2): ogni
 * rotta pubblica ha uno schema di risposta. Senza, la regola di
 * compatibilità non si può verificare. `PENDING_RESPONSE_SCHEMA` è l'elenco
 * CHIUSO di quelle che lo aspettano ancora: i Task 3–8 lo svuotano, il Task 8
 * lo elimina. Può solo accorciarsi (secondo test).
 */
export const PENDING_RESPONSE_SCHEMA: ReadonlySet<string> = new Set([
  // Task 3: rilasci e PR (`routes/release.ts`).
  "GET /api/projects/:projectId/releases",
  "GET /api/projects/:projectId/pulls",
  "POST /api/repositories/:repositoryId/pulls/:prNumber/analysis-only",
  "DELETE /api/repositories/:repositoryId/pulls/:prNumber/analysis-only",
  "GET /api/repositories/:repositoryId/pulls/:prNumber/release-notes",
  "PUT /api/repositories/:repositoryId/pulls/:prNumber/release-notes",
  "GET /api/releases/:code",
  "POST /api/releases/:code/fix",
  // Task 4: Support (`routes/support.ts`).
  "GET /api/projects/:projectId/support/conversations",
  "GET /api/support/conversations/by-code/:code",
  "GET /api/support/conversations/by-code/:code/preview",
  "GET /api/support/search",
  "POST /api/support/conversations/by-code/:code/not-concluded",
  "POST /api/support/conversations/by-code/:code/replies",
  "POST /api/support/conversations/by-code/:code/request",
  // Task 5: automazioni, definizioni (`routes/automations.ts`).
  "DELETE /api/automations/:code/draft",
  "GET /api/automation-origin",
  "GET /api/automations",
  "GET /api/automations/:code",
  "GET /api/automations/:code/examples",
  "GET /api/automations/:code/test/client-project",
  "GET /api/projects/:projectId/automations",
  "PATCH /api/automations/:code",
  "POST /api/automations",
  "POST /api/automations/:code/activate",
  "POST /api/automations/:code/check",
  "POST /api/automations/:code/duplicate",
  "POST /api/automations/:code/pause",
  "POST /api/automations/:code/publish",
  "POST /api/automations/:code/test/claude",
  "POST /api/automations/:code/test/estimate",
  "POST /api/automations/:code/tested",
  "PUT /api/automations/:code/draft",
  // Task 6: automazioni, esecuzioni (`routes/automations.ts`).
  "GET /api/automation-runs",
  "GET /api/automations/:code/runs/:n",
  "POST /api/automations/:code/runs",
  "POST /api/automations/:code/runs/:n/approve",
  "POST /api/automations/:code/runs/:n/cancel",
  "POST /api/automations/:code/runs/:n/project",
  "POST /api/automations/:code/runs/:n/reject",
  "POST /api/automations/:code/runs/:n/retry",
  "POST /api/automations/:code/runs/:n/skip",
  // Task 7: sorgenti delle automazioni e collegamenti dei clienti (`routes/automation-sources.ts`).
  "DELETE /api/client-links/:key",
  "GET /api/automation-sources",
  "GET /api/automation-sources/:id/events",
  "GET /api/client-links",
  "GET /api/client-links/suggestions",
  "PATCH /api/automation-sources/:id",
  "PATCH /api/automation-sources/:id/fields/:key",
  "POST /api/automation-sources/:id/example/preview",
  "PUT /api/automation-sources/:id/example",
  "PUT /api/client-links/:key",
  // Task 8: file (un 200 col file, anche dietro un 304).
  "GET /api/product-pages/:id/images/:imageId",
  "GET /api/repositories/:id/graph/html",
  "GET /api/repositories/:id/graph/json",
  "GET /api/repositories/:id/graph/report",
  "GET /api/repositories/:repositoryId/docs/export",
  "GET /api/users/:id/avatar",
]);

type Operation = { responses?: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }> };
type Spec = { paths: Record<string, Record<string, Operation>> };

const specPath = (url: string) => url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

async function surface() {
  const collector = createRouteCollector();
  const app = buildApp({ onRoute: collector.hook });
  await app.ready();
  const spec = app.swagger() as unknown as Spec;
  await app.close();
  const seen = new Set<string>();
  const routes: { key: string; operation: Operation | undefined }[] = [];
  for (const r of collector.routes()) {
    if (!isPublicRoute(r.config)) continue;
    const url = r.url.length > 1 ? r.url.replace(/\/$/, "") : r.url;
    for (const method of Array.isArray(r.method) ? r.method : [r.method]) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      const key = `${method} ${url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push({ key, operation: spec.paths[specPath(url)]?.[method.toLowerCase()] });
    }
  }
  return routes;
}

/** Una risposta che descrive ciò che la rotta manda: 204, un 3xx, un JSON 2xx con schema, o un file. */
function hasResponseSchema(op: Operation | undefined): boolean {
  const responses = op?.responses ?? {};
  return Object.entries(responses).some(([status, r]) => {
    // Un rimando (non un 304: chi risponde «non cambiato» manda il file con un 200, che va dichiarato).
    if (status === "204" || /^30[12378]$/.test(status)) return true;
    if (!/^20[012]$/.test(status)) return false;
    const content = r.content ?? {};
    if (content["application/json"]?.schema) return true;
    return Object.entries(content).some(([mime, c]) => mime !== "application/json" && c.schema?.format === "binary");
  });
}

const META_ONLY = new Set(["description", "title", "$schema"]);

/** I sotto-schemi vuoti (nessuna chiave oltre la descrizione) e non dichiarati opachi, coi loro percorsi. */
function emptySchemas(schema: unknown, at: string, out: string[]): void {
  if (!schema || typeof schema !== "object") return;
  const s = schema as Record<string, unknown>;
  const keys = Object.keys(s).filter((k) => !META_ONLY.has(k));
  if (keys.length === 0) return void out.push(at || "(radice)");
  if ("x-stubwise-opaque" in s) return;
  for (const [name, sub] of Object.entries((s.properties as Record<string, unknown>) ?? {})) emptySchemas(sub, `${at}.${name}`, out);
  if (s.items) emptySchemas(s.items, `${at}[]`, out);
  for (const k of ["anyOf", "oneOf", "allOf"] as const)
    for (const [i, sub] of ((s[k] as unknown[]) ?? []).entries()) emptySchemas(sub, `${at}|${k}${i}`, out);
}

describe("il contratto pubblico: gli schemi di risposta", async () => {
  const routes = await surface();

  it("ogni rotta pubblica ha uno schema di risposta: JSON 2xx, 204, 3xx o un file", () => {
    const missing = routes
      .filter((r) => !PENDING_RESPONSE_SCHEMA.has(r.key) && !hasResponseSchema(r.operation))
      .map((r) => r.key)
      .sort();
    expect(missing).toEqual([]);
  });

  it("nessuna voce di PENDING_RESPONSE_SCHEMA ha già uno schema, o non è più pubblica", () => {
    const byKey = new Map(routes.map((r) => [r.key, r]));
    const stale = [...PENDING_RESPONSE_SCHEMA].filter((k) => !byKey.has(k) || hasResponseSchema(byKey.get(k)!.operation));
    expect(stale).toEqual([]);
  });

  it("nessuno schema 2xx pubblico è vuoto, salvo un campo opaco", () => {
    const empty: string[] = [];
    for (const r of routes)
      for (const [status, res] of Object.entries(r.operation?.responses ?? {})) {
        if (!/^20[012]$/.test(status)) continue;
        const schema = res.content?.["application/json"]?.schema;
        if (schema) {
          const at: string[] = [];
          emptySchemas(schema, "", at);
          empty.push(...at.map((p) => `${r.key} ${status}:${p}`));
        }
      }
    expect(empty).toEqual([]);
  });
});

describe("opaque()", () => {
  it("arriva nella spec col suo nome", async () => {
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(swagger, { openapi: { info: { title: "t", version: "1" } }, transform: jsonSchemaTransform });
    app.get("/flow", { schema: { response: { 200: z.object({ flow: opaque<{ q: 1 }>("Flow") }) } } }, async () => ({ flow: { q: 1 as const } }));
    await app.ready();
    const spec = app.swagger() as unknown as Spec;
    const schema = spec.paths["/flow"]!.get!.responses!["200"]!.content!["application/json"]!.schema!;
    expect((schema.properties as Record<string, unknown>).flow).toMatchObject({ "x-stubwise-opaque": "Flow" });
    expect((await app.inject({ method: "GET", url: "/flow" })).json()).toEqual({ flow: { q: 1 } });
  });
});
