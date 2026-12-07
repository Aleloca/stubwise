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
import { routeDeprecation } from "./deprecation.js";
import type { FastifyContextConfig } from "fastify";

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
  const routes: { key: string; operation: Operation | undefined; config: FastifyContextConfig | undefined }[] = [];
  for (const r of collector.routes()) {
    if (!isPublicRoute(r.config)) continue;
    const url = r.url.length > 1 ? r.url.replace(/\/$/, "") : r.url;
    for (const method of Array.isArray(r.method) ? r.method : [r.method]) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      const key = `${method} ${url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push({ key, operation: spec.paths[specPath(url)]?.[method.toLowerCase()], config: r.config });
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

  /** Tutti gli `x-sunset` di un nodo e dei suoi figli (anche quelli di `x-deprecated-values`). */
  function sunsets(node: unknown, out: string[] = []): string[] {
    if (Array.isArray(node)) for (const n of node) sunsets(n, out);
    else if (node !== null && typeof node === "object") {
      const o = node as Record<string, unknown>;
      if (typeof o["x-sunset"] === "string") out.push(o["x-sunset"]);
      const values = o["x-deprecated-values"];
      if (values && typeof values === "object") for (const v of Object.values(values as Record<string, { sunset?: string }>)) if (typeof v.sunset === "string") out.push(v.sunset);
      for (const v of Object.values(o)) sunsets(v, out);
    }
    return out;
  }

  it("una rotta pubblica il cui schema porta x-sunset dichiara config.deprecation con il sunset più vicino", () => {
    const wrong = routes
      .map((r) => {
        const all = sunsets(r.operation);
        const nearest = all.length > 0 ? [...all].sort()[0] : undefined;
        const declared = r.config?.deprecation?.sunset;
        return nearest === declared ? null : `${r.key}: nello schema ${nearest ?? "nessuno"}, dichiarato ${declared ?? "nessuno"}`;
      })
      .filter((x): x is string => x !== null);
    expect(wrong).toEqual([]);
  });

  it("ogni config.deprecation passa routeDeprecation", () => {
    const bad = routes
      .filter((r) => r.config?.deprecation)
      .flatMap((r) => {
        try {
          routeDeprecation(r.config!.deprecation!);
          return [];
        } catch (error) {
          return [`${r.key}: ${(error as Error).message}`];
        }
      });
    expect(bad).toEqual([]);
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
