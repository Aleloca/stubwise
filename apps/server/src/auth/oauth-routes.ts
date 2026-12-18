import type { RouteOptions } from "fastify";
import { isPublicRoute } from "../api/public-surface.js";
import type { RouteAccess } from "./access.js";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6; `docs/invariants/oauth.md`,
 * decisioni D10 e D11 dell'orchestratrice, review di sicurezza della #226).
 * Quali rotte raggiunge il token di un'app, FAIL-CLOSED:
 *
 * - fuori dalla superficie pubblica: mai (403 `oauth_not_allowed`);
 * - accesso `project`: sì, la decisione è `evaluateProjectAccess`, cioè gli
 *   helper con lo scope (livello 1 del test di registro);
 * - accesso `instance`: sì, ma il token non ha permessi d'istanza (403 dal gate);
 * - accesso `user`: SOLO se la rotta è in {@link OAUTH_USER_ROUTES} con
 *   `allow: true`. Una rotta `user` pubblica nuova è NEGATA finché non entra
 *   nell'elenco, e il test di registro (`oauth-routes.test.ts`) fallisce finché
 *   non la si classifica, col motivo.
 *
 * D10: il token non raggiunge mai il contenuto personale della persona (posta,
 * calendario, Google, sessioni senza progetto, conversazioni private, filtri
 * salvati): ciò che non sta in un progetto è fuori. D11: le automazioni si
 * leggono, ma non si creano, modificano, pubblicano, accendono né eseguono.
 * Le rotte miste (la ricerca, le sessioni degli agenti) restano permesse e il
 * servizio toglie col token la parte personale.
 */
export type OAuthRefusalCode = "oauth_not_allowed" | "oauth_personal_content" | "oauth_automation_not_allowed";

type Entry = { allow: true; why: string } | { allow: false; code: OAuthRefusalCode; why: string };

export const OAUTH_USER_ROUTES: Record<string, Entry> = {
  "GET /api/access/what-can": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/access/who-can": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/activity/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/activity/portfolio": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/admin/people": { allow: false, code: "oauth_not_allowed", why: "l'amministrazione di persone e ruoli non sta in un progetto" },
  "GET /api/admin/people/:id": { allow: false, code: "oauth_not_allowed", why: "l'amministrazione di persone e ruoli non sta in un progetto" },
  "GET /api/admin/roles": { allow: false, code: "oauth_not_allowed", why: "l'amministrazione di persone e ruoli non sta in un progetto" },
  "GET /api/agent-sessions/": { allow: true, why: "le sessioni di un progetto dello scope; quelle senza progetto le toglie il servizio (D10)" },
  "GET /api/agent-sessions/:id": { allow: true, why: "le sessioni di un progetto dello scope; quelle senza progetto le toglie il servizio (D10)" },
  "GET /api/agent-sessions/:id/events": { allow: true, why: "le sessioni di un progetto dello scope; quelle senza progetto le toglie il servizio (D10)" },
  "POST /api/agent-sessions/:id/messages": { allow: true, why: "le sessioni di un progetto dello scope; quelle senza progetto le toglie il servizio (D10)" },
  "GET /api/ai-usage/costs": { allow: false, code: "oauth_not_allowed", why: "impostazioni e consumi dell'istanza" },
  "GET /api/ai-usage/summary": { allow: false, code: "oauth_not_allowed", why: "impostazioni e consumi dell'istanza" },
  "GET /api/auth/me": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/automation-origin": { allow: true, why: "le automazioni si leggono (D11); le generali vogliono un permesso d'istanza, che il token non ha" },
  "GET /api/automation-runs": { allow: false, code: "oauth_personal_content", why: "D10: le esecuzioni e gli esempi portano la posta della casella del proprietario" },
  "GET /api/automation-sources": { allow: false, code: "oauth_not_allowed", why: "la tabella cliente → progetto e le sorgenti sono delle automazioni generali" },
  "GET /api/automations": { allow: true, why: "le automazioni si leggono (D11); le generali vogliono un permesso d'istanza, che il token non ha" },
  "POST /api/automations": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "GET /api/automations/:code": { allow: true, why: "le automazioni si leggono (D11); le generali vogliono un permesso d'istanza, che il token non ha" },
  "PATCH /api/automations/:code": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/activate": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/check": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "DELETE /api/automations/:code/draft": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "PUT /api/automations/:code/draft": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/duplicate": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "GET /api/automations/:code/examples": { allow: false, code: "oauth_personal_content", why: "D10: le esecuzioni e gli esempi portano la posta della casella del proprietario" },
  "POST /api/automations/:code/pause": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/publish": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "GET /api/automations/:code/runs/:n": { allow: false, code: "oauth_personal_content", why: "D10: le esecuzioni e gli esempi portano la posta della casella del proprietario" },
  "POST /api/automations/:code/runs/:n/approve": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs/:n/cancel": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs/:n/project": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs/:n/reject": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs/:n/retry": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/runs/:n/skip": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/test/claude": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "GET /api/automations/:code/test/client-project": { allow: false, code: "oauth_personal_content", why: "D10: le esecuzioni e gli esempi portano la posta della casella del proprietario" },
  "POST /api/automations/:code/test/estimate": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "POST /api/automations/:code/tested": { allow: false, code: "oauth_automation_not_allowed", why: "D11: col token le automazioni non si scrivono né si eseguono (il worker le esegue coi permessi pieni del proprietario)" },
  "GET /api/backlog/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/change-log": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/change-log/filters": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/client-links": { allow: false, code: "oauth_not_allowed", why: "la tabella cliente → progetto e le sorgenti sono delle automazioni generali" },
  "GET /api/closures/": { allow: false, code: "oauth_personal_content", why: "D10: le chiusure portano mittente, oggetto e testo della mail fonte, e agiscono sulle proposte della casella" },
  "POST /api/closures/:id/confirm": { allow: false, code: "oauth_personal_content", why: "D10: le chiusure portano mittente, oggetto e testo della mail fonte, e agiscono sulle proposte della casella" },
  "POST /api/closures/:id/dismiss": { allow: false, code: "oauth_personal_content", why: "D10: le chiusure portano mittente, oggetto e testo della mail fonte, e agiscono sulle proposte della casella" },
  "POST /api/closures/:id/reopen": { allow: false, code: "oauth_personal_content", why: "D10: le chiusure portano mittente, oggetto e testo della mail fonte, e agiscono sulle proposte della casella" },
  "GET /api/decisions/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/decisions/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope (la resa dei webhook `decision_request.*`)" },
  "POST /api/decisions/:id/answer": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/decisions/:id/withdraw": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/departments/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/departments/:departmentId/home": { allow: false, code: "oauth_not_allowed", why: "la Home di un reparto non sta in un progetto" },
  "PUT /api/departments/:departmentId/home": { allow: false, code: "oauth_not_allowed", why: "la Home di un reparto non sta in un progetto" },
  "GET /api/departments/roles": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/docs/codes/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/docs/spaces": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/codes/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "DELETE /api/drive/files/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "PATCH /api/drive/files/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files/:id/download": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "PUT /api/drive/files/:id/hidden": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files/:id/open": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files/:id/preview": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/drive/files/:id/retry": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/drive/files/by-code/:code/content": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "DELETE /api/drive/folders/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "PATCH /api/drive/folders/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "DELETE /api/drive/google/folders/:id": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "POST /api/drive/google/folders/:id/sync": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/drive/google/links": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/drive/google/outside": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/filters": { allow: false, code: "oauth_personal_content", why: "D10: i filtri salvati sono della persona, e possono citare progetti fuori dallo scope" },
  "POST /api/filters": { allow: false, code: "oauth_personal_content", why: "D10: i filtri salvati sono della persona, e possono citare progetti fuori dallo scope" },
  "DELETE /api/filters/:id": { allow: false, code: "oauth_personal_content", why: "D10: i filtri salvati sono della persona, e possono citare progetti fuori dallo scope" },
  "GET /api/filters/:id": { allow: false, code: "oauth_personal_content", why: "D10: i filtri salvati sono della persona, e possono citare progetti fuori dallo scope" },
  "PATCH /api/filters/:id": { allow: false, code: "oauth_personal_content", why: "D10: i filtri salvati sono della persona, e possono citare progetti fuori dallo scope" },
  "GET /api/people/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/product-changes": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/product-pages/by-code/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/automations": { allow: true, why: "le automazioni del progetto si leggono (D11)" },
  "GET /api/projects/:projectId/drive/files": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/projects/:projectId/drive/files": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/drive/folders": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/projects/:projectId/drive/folders": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/drive/folders/contents": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/drive/google/files": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "POST /api/projects/:projectId/drive/google/files": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/projects/:projectId/drive/google/folders": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "POST /api/projects/:projectId/drive/google/folders": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/projects/:projectId/drive/google/links": { allow: false, code: "oauth_personal_content", why: "D10: il Drive personale di Google della persona e i suoi collegamenti" },
  "GET /api/projects/:projectId/pulls": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/release-history": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/releases": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/:projectId/support/conversations": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/archive-candidates": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/archived": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/pulse": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/projects/pulses": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/release-notes/:id": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/release-queue": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/releases/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/releases/:code/fix": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/releases/search": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/repositories/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/repositories/:id/link": { allow: false, code: "oauth_not_allowed", why: "un repository staccato non sta in un progetto" },
  "DELETE /api/repositories/:repositoryId/pulls/:prNumber/analysis-only": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/repositories/:repositoryId/pulls/:prNumber/analysis-only": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/repositories/:repositoryId/pulls/:prNumber/release-notes": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "PUT /api/repositories/:repositoryId/pulls/:prNumber/release-notes": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/repositories/detached": { allow: false, code: "oauth_not_allowed", why: "un repository staccato non sta in un progetto" },
  "GET /api/requests/by-code/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/requests/to-convert": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/roles/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/search/": { allow: true, why: "ricerca mista: col token la parte personale (posta) si toglie (D10)" },
  "GET /api/servers/": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/:id": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/:id/analyses": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "POST /api/servers/:id/analyses": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/:id/checks": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/:id/metrics": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/by-code/:code": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/servers/search": { allow: true, why: "i server dei progetti dello scope; i progetti fuori scope non escono" },
  "GET /api/storage/uploads": { allow: false, code: "oauth_not_allowed", why: "impostazioni e consumi dell'istanza" },
  "GET /api/support/conversations/by-code/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/support/conversations/by-code/:code/not-concluded": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/support/conversations/by-code/:code/preview": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/support/conversations/by-code/:code/replies": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "POST /api/support/conversations/by-code/:code/request": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/support/search": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/tasks/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "PATCH /api/tasks/bulk": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/tasks/by-code/:code": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/tasks/stalled": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/tickets/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/users/": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/users/:id/avatar": { allow: true, why: "contenuto dei progetti, filtrato dagli helper con lo scope" },
  "GET /api/workspaces/": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
  "GET /api/workspaces/:id": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
  "GET /api/workspaces/:id/candidates": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
  "DELETE /api/workspaces/:id/members/:userId": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
  "POST /api/workspaces/:id/members/:userId/preview": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
  "POST /api/workspaces/effect": { allow: false, code: "oauth_not_allowed", why: "le workspace non stanno in un progetto" },
};

const MESSAGES: Record<OAuthRefusalCode, string> = {
  oauth_not_allowed: "This route is not available to external apps",
  oauth_personal_content: "Personal content is not available to external apps",
  oauth_automation_not_allowed: "External apps can read automations but not change or run them",
};

/** Il rifiuto per il token di un'app su questa rotta, o `null` se passa. */
export function oauthRouteRefusal(
  method: string,
  url: string,
  config: (RouteOptions["config"] & { access?: RouteAccess }) | undefined,
): { code: OAuthRefusalCode; message: string } | null {
  const refuse = (code: OAuthRefusalCode) => ({ code, message: MESSAGES[code] });
  if (!isPublicRoute(config)) return refuse("oauth_not_allowed");
  const kind = config?.access?.kind;
  if (kind === "project" || kind === "instance") return null;
  // Fastify registra `/x` e `/x/` per un plugin col prefisso e la rotta `/`: la stessa voce.
  const bare = url.length > 1 && url.endsWith("/") ? url.slice(0, -1) : url;
  const entry = OAUTH_USER_ROUTES[`${method} ${bare}`] ?? OAUTH_USER_ROUTES[`${method} ${bare}/`];
  if (!entry) return refuse("oauth_not_allowed");
  return entry.allow ? null : refuse(entry.code);
}
