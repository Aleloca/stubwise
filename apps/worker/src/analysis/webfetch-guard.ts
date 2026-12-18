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
 * Il resolver è quello di SISTEMA (`lookup` di `node:dns`): l'entry non ne passa
 * mai un altro, e la funzione lo riceve solo perché i test lo iniettano. Il CLI
 * (un binario Bun) risolve col SUO DNS, con una sua cache: fra la risposta che
 * legge la guardia e quella che usa il fetch possono esserci differenze, ed è
 * il rischio di rebinding dichiarato nell'invariante (review della 4b, A4).
 */
export type LookupAll = (host: string) => Promise<readonly { address: string }[]>;

/** Il tetto della risoluzione (review della 4b, A3): oltre, la guardia NEGA. Sotto il timeout dell'hook. */
export const LOOKUP_TIMEOUT_MS = 5_000;
/** Il timeout dell'hook nel file di settings del run, in secondi (il CLI lo applica). */
export const GUARD_HOOK_TIMEOUT_S = 10;

/** Un `lookup` col tetto: allo scadere lancia `ETIMEOUT`, cioè un diniego. */
export function withTimeout(lookup: LookupAll, ms: number = LOOKUP_TIMEOUT_MS): LookupAll {
  return (host) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms);
      lookup(host).then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e: unknown) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
}

/**
 * L'hook intero, senza processo (review della 4b, A3): legge l'evento, decide e
 * dice cosa scrivere e con quale codice uscire. Qualunque errore, anche fuori
 * dalla decisione, è un diniego con uscita 2 (per il CLI un errore bloccante:
 * la chiamata non parte). `decideWebFetch` di suo non lancia.
 */
export async function guardMain(raw: string, lookup: LookupAll, timeoutMs: number = LOOKUP_TIMEOUT_MS): Promise<{ stdout: string; stderr: string; code: 0 | 2 }> {
  try {
    let input: unknown = null;
    try {
      input = JSON.parse(raw);
    } catch {
      input = null;
    }
    const decision = await decideWebFetch(input, withTimeout(lookup, timeoutMs));
    return { stdout: hookOutput(decision), stderr: "", code: 0 };
  } catch {
    return { stdout: "", stderr: `${GUARD_DENIED_PREFIX} errore della guardia`, code: 2 };
  }
}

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
