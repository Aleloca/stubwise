import type { FastifyPluginAsync, FastifyPluginOptions, RouteOptions } from "fastify";
import { isMcpAction, type RouteMcp } from "../mcp/route-mcp.js";

/**
 * La superficie PUBBLICA dell'API (fetta 1 di «API pubbliche», 7 dic 2026;
 * design `docs/plans/2026-12-07-api-pubbliche-design.md`, § «L'API pubblica»):
 * le rotte che una chiave API può chiamare. Sono le AZIONI del catalogo MCP
 * (`config.mcp.action`) meno quelle che dichiarano `config.api.internal`, le
 * rotte della PERSONA che una chiave non usa in modo sensato. Una chiave su una
 * rotta non pubblica riceve `403 api_key_not_allowed` (`accessPreHandler`); i
 * PAT e le sessioni non ne risentono. La fetta 2 documenta e congela questa
 * superficie: una rotta che entra qui entra nel contratto.
 */

/** Perché una rotta è interna: elenco CHIUSO (`public-surface.test.ts`). */
/**
 * `vault` (review della #195): la cassaforte delle credenziali del team, cifrata
 * da capo a capo. Non sono le credenziali d'accesso a Stubwise (`credentials`:
 * PAT e chiavi API): sono segreti di terzi, e una chiave non li tocca mai.
 */
export const API_INTERNAL_REASONS = ["person", "mail_calendar", "notifications", "conversation", "credentials", "vault", "mcp_client"] as const;
export type ApiInternalReason = (typeof API_INTERNAL_REASONS)[number];

export interface RouteApi {
  internal: ApiInternalReason;
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** La rotta è INTERNA (non per le chiavi API) e il perché; assente = pubblica se è un'azione MCP. */
    api?: RouteApi;
  }
}

export function isPublicRoute(config: { mcp?: RouteMcp; api?: RouteApi } | undefined): boolean {
  return isMcpAction(config?.mcp) && config?.api === undefined;
}

/**
 * Un hook `onRoute` per i plugin INTERAMENTE interni: marca ogni sua azione,
 * senza sovrascrivere un `config.api` già dichiarato sulla rotta (la forma
 * dell'hook di `vaultRoutes`).
 */
export function markApiInternal(reason: ApiInternalReason): (route: RouteOptions) => void {
  return (route) => {
    // Solo le azioni: una rotta che non è un'azione MCP non è comunque pubblica (`isPublicRoute`).
    if (route.config?.api !== undefined || !isMcpAction(route.config?.mcp)) return;
    route.config = { ...(route.config ?? {}), api: { internal: reason } };
  };
}

/**
 * Un plugin INTERAMENTE interno, marcato dove si registra (`app.ts`):
 * `app.register(apiInternal("notifications", inboxRoutes), { prefix })`.
 * L'hook vale per tutte le rotte del plugin, che gira nello stesso scope.
 */
export function apiInternal<O extends FastifyPluginOptions>(reason: ApiInternalReason, plugin: FastifyPluginAsync<O>): FastifyPluginAsync<O> {
  return async (scope, opts) => {
    scope.addHook("onRoute", markApiInternal(reason));
    await plugin(scope, opts);
  };
}

/**
 * Hook `onRoute` della radice: una rotta che è superficie PROPRIA dell'MCP
 * (`config.mcp.owner: "mcp"`, i tool di Claude Code) è interna, `mcp_client`,
 * senza ridirlo: lo ha già dichiarato con `owner`.
 */
export function markMcpClientRoutes(route: RouteOptions): void {
  const mcp = route.config?.mcp;
  if (route.config?.api !== undefined || !isMcpAction(mcp) || mcp.owner !== "mcp") return;
  route.config = { ...route.config, api: { internal: "mcp_client" } };
}
