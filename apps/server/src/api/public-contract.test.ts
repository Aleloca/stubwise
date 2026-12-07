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
 * Il contratto dell'API pubblica (fetta 2 di «API pubbliche», Task 2 e 8):
 * ogni rotta pubblica ha uno schema di risposta, senza eccezioni. Senza, la
 * regola di compatibilità non si può verificare. (L'elenco delle rotte che lo
 * aspettavano, `PENDING_RESPONSE_SCHEMA`, si è svuotato coi Task 3–8 ed è
 * stato tolto.)
 */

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
      .filter((r) => !hasResponseSchema(r.operation))
      .map((r) => r.key)
      .sort();
    expect(missing).toEqual([]);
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
