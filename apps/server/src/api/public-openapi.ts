import type { RouteOptions } from "fastify";
import { jsonSchemaTransform } from "fastify-type-provider-zod";
import { isMcpAction } from "../mcp/route-mcp.js";
import { isPublicRoute } from "./public-surface.js";

/**
 * La spec PUBBLICA dell'API (fetta 2 di «API pubbliche», 7 dic 2026): la spec
 * intera di `@fastify/swagger`, tagliata alle operazioni della superficie
 * pubblica (`isPublicRoute`, fetta 1). È quella che si congela in
 * `docs/api/openapi-public.json` e che la guida documenta.
 */

export type OpenApiDoc = {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, unknown>>;
  components?: Record<string, unknown>;
  security?: unknown[];
  tags?: unknown[];
};

const PUBLIC_MARKER = "x-stubwise-public";
const METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/**
 * Il `transform` di `@fastify/swagger`: lo schema Zod in JSON Schema, il
 * percorso senza lo slash finale, e per una rotta pubblica il marcatore
 * `x-stubwise-public` e il tag (il prefisso della sua azione MCP); per una rotta
 * deprecata (`config.deprecation.scope = "route"`) `deprecated`, `x-deprecated-since`, `x-sunset`.
 */
export function publicSwaggerTransform(input: Parameters<typeof jsonSchemaTransform>[0] & { route: RouteOptions }): { schema: Record<string, unknown>; url: string } {
  const { schema, url } = jsonSchemaTransform(input);
  const out = { ...(schema as Record<string, unknown>) };
  const config = input.route.config;
  if (isPublicRoute(config) && isMcpAction(config?.mcp)) {
    out[PUBLIC_MARKER] = true;
    out.tags = [config.mcp.action.split(".")[0]!];
  }
  const d = config?.deprecation;
  if (d?.scope === "route") Object.assign(out, { deprecated: true, "x-deprecated-since": d.since, "x-sunset": d.sunset });
  return { schema: out, url: url.length > 1 ? url.replace(/\/$/, "") : url };
}

/** Solo le operazioni pubbliche, senza il marcatore, con lo schema di sicurezza `bearer`. */
export function buildPublicOpenApi(full: OpenApiDoc): OpenApiDoc {
  const paths: OpenApiDoc["paths"] = {};
  for (const [path, item] of Object.entries(full.paths)) {
    const kept: Record<string, unknown> = {};
    for (const [method, op] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const operation = op as Record<string, unknown>;
      if (operation[PUBLIC_MARKER] !== true) continue;
      const { [PUBLIC_MARKER]: _marker, ...rest } = operation;
      void _marker;
      kept[method] = rest;
    }
    if (Object.keys(kept).length > 0) paths[path] = kept;
  }
  const components = { ...(full.components ?? {}) } as Record<string, unknown>;
  components.securitySchemes = {
    ...((components.securitySchemes as Record<string, unknown>) ?? {}),
    bearer: { type: "http", scheme: "bearer", description: "API key (stw_key_…) or personal access token (stw_pat_…)" },
  };
  return { openapi: full.openapi, info: { title: "Stubwise public API", version: "1" }, paths, components, security: [{ bearer: [] }] };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** JSON con le chiavi ordinate ricorsivamente, rientro di 2 e `\n` finale (gli array restano in ordine). */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}
