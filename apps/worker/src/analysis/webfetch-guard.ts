import { isIP } from "node:net";
import { isBlockedAddress } from "@stubwise/notifications/net";

/**
 * La guardia di WebFetch del lavoro di analisi (sviluppo prodotti, fetta 4b;
 * `docs/invariants/task-analysis.md`, punto 2). Gira come hook `PreToolUse`
 * del CLI, una volta per chiamata, PRIMA che il CLI si colleghi.
 *
 * Senza, WebFetch raggiunge la rete interna del worker: la verifica del
 * dominio del CLI lascia passare un nome pubblico che risolve a un indirizzo
 * interno (provato su 2.1.322, T1 del piano).
 *
 * La regola: solo `http:`/`https:`, nessuna credenziale nell'URL, porta
 * assente, 80 o 443; l'host (letterale o risolto) deve avere SOLO indirizzi
 * pubblici, v4 e v6, per `isBlockedAddress` (la regola dei webhook). Ogni
 * dubbio NEGA (fail-closed): un input inatteso, un errore DNS, nessun
 * indirizzo, uno strumento che non è WebFetch.
 *
 * Il resolver è quello di SISTEMA (`lookup` di `node:dns`, lo stesso del fetch
 * del CLI): l'entry non ne passa mai un altro, e la funzione lo riceve solo
 * perché i test lo iniettano. Un resolver diverso da quello del fetch sarebbe
 * un altro rebinding.
 */
export type LookupAll = (host: string) => Promise<readonly { address: string }[]>;

export type GuardDecision = { allow: true; host: string } | { allow: false; reason: string };

const deny = (reason: string): GuardDecision => ({ allow: false, reason });

export async function decideWebFetch(input: unknown, lookup: LookupAll): Promise<GuardDecision> {
  try {
    if (!input || typeof input !== "object") return deny("input non leggibile");
    const { tool_name: tool, tool_input: toolInput } = input as { tool_name?: unknown; tool_input?: unknown };
    if (tool !== "WebFetch") return deny("strumento inatteso");
    const raw = toolInput && typeof toolInput === "object" ? (toolInput as { url?: unknown }).url : undefined;
    if (typeof raw !== "string") return deny("URL assente");
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return deny(`schema ${url.protocol}`);
    if (url.username || url.password) return deny("credenziali nell'URL");
    if (url.port && url.port !== "80" && url.port !== "443") return deny(`porta ${url.port}`);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (host === "") return deny("host vuoto");
    const addresses = isIP(host) ? [host] : (await lookup(host)).map((a) => a.address);
    if (addresses.length === 0) return deny(`${host} non risolve`);
    if (addresses.some((a) => isBlockedAddress(a))) return deny(`${host} non è un indirizzo pubblico`);
    return { allow: true, host };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return deny(`non decidibile${typeof code === "string" ? ` (${code})` : ""}`);
  }
}

/** La risposta dell'hook al CLI: un diniego con il motivo (mai la query string), o niente. */
export function hookOutput(decision: GuardDecision): string {
  if (decision.allow) return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${GUARD_DENIED_PREFIX} ${decision.reason}` },
  });
}

/** Il prefisso del diniego: il runner lo riconosce nel `tool_result` e lo mette nel log del job. */
export const GUARD_DENIED_PREFIX = "Stubwise: indirizzo non ammesso:";
