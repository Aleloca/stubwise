import { Resolver } from "node:dns/promises";
import { Agent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkPublicHttpsUrl, isBlockedAddress } from "./public-address.js";

/**
 * Le richieste HTTPS di Stubwise verso l'ESTERNO (anti-SSRF), condivise fra il
 * proxy delle immagini della posta, i webhook delle chiavi API e i webhook in
 * uscita d'istanza (fetta 3 di «API pubbliche», 7 dic 2026). Il DNS si risolve
 * QUI e la connessione va all'indirizzo già controllato (niente DNS rebinding);
 * un indirizzo privato, di loopback o di metadata non si raggiunge mai. Le
 * dipendenze (DNS e connessione) si iniettano solo nei test.
 */

/** Il DNS: un solo tentativo, entro questo (c-ares, fuori dal threadpool di libuv). */
export const PUBLIC_DNS_TIMEOUT_MS = 2_000;
/** Connessione (TCP + TLS). */
export const PUBLIC_CONNECT_TIMEOUT_MS = 3_000;
/** Al più tanto della risposta di un webhook si legge (e si scarta). */
export const PUBLIC_RESPONSE_READ_BYTES = 64 * 1024;

export interface PublicRemoteResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Buffer>;
}

export interface PublicRequest {
  url: URL;
  /** Il nome (SNI, `Host`, certificato). */
  host: string;
  /** L'indirizzo GIÀ controllato a cui connettersi. */
  address: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export interface PublicHttpsDeps {
  /** Tutti gli indirizzi di un nome (A e AAAA). */
  resolve(host: string): Promise<string[]>;
  request(req: PublicRequest): Promise<PublicRemoteResponse>;
}

/**
 * L'host della connessione e lo SNI. L'host di un URL IPv6 ha le quadre
 * (`[2001:db8::1]`): vanno tolte, altrimenti `isIP` non lo riconosce e il
 * letterale finirebbe come `servername` (un IP non ha SNI) e come host della
 * richiesta. Un IP letterale non ha SNI; un nome sì (senza il punto finale).
 */
export function tlsTarget(host: string): { host: string; servername?: string } {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return isIP(bare) !== 0 ? { host: bare } : { host: bare, servername: bare };
}

/**
 * Il trasporto di Node. Le opzioni servono SOLO ai test d'integrazione (un
 * server TLS locale): la porta, la CA, l'indirizzo a cui connettersi davvero.
 * In produzione: 443, le CA di sistema, l'indirizzo controllato.
 */
export function createNodeHttpsRequest(opts: { port?: number; ca?: string | Buffer; connectAddress?: (checked: string) => string } = {}): PublicHttpsDeps["request"] {
  // Un agent esplicito, senza keep-alive: niente proxy d'ambiente e niente socket riusati fra destinazioni.
  const agent = new Agent({ keepAlive: false, ...(opts.ca ? { ca: opts.ca } : {}) });
  return ({ host, address, headers, signal, url, method, body }) =>
    new Promise((resolve, reject) => {
      const target = opts.connectAddress ? opts.connectAddress(address) : address;
      const family = isIP(target);
      const req = httpsRequest(
        {
          agent,
          // SNI e certificato del NOME (senza il punto finale); un IP letterale non ha SNI.
          ...tlsTarget(host),
          port: opts.port ?? 443,
          path: `${url.pathname}${url.search}`,
          method,
          headers: body === undefined ? headers : { ...headers, "content-length": String(Buffer.byteLength(body)) },
          signal,
          // La connessione va all'indirizzo GIÀ controllato: il DNS non si rilegge
          // fra il controllo e la connessione. Da Node 20 `autoSelectFamily` chiede `{ all: true }`.
          lookup: (_host, lookupOpts, cb) => {
            if ((lookupOpts as { all?: boolean } | undefined)?.all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: target, family }]);
            else cb(null, target, family);
          },
          timeout: PUBLIC_CONNECT_TIMEOUT_MS,
        },
        (res) => {
          const out: Record<string, string | undefined> = {};
          for (const [k, v] of Object.entries(res.headers)) out[k] = Array.isArray(v) ? v[0] : v;
          resolve({ status: res.statusCode ?? 0, headers: out, body: res });
        },
      );
      req.on("timeout", () => req.destroy(new Error("connect timeout")));
      req.on("error", reject);
      req.end(body);
    });
}

/**
 * Il DNS con c-ares (`dns.Resolver`), un tentativo e un timeout: non usa il
 * threadpool di libuv, quindi un autoritativo muto non ferma il resto. A e AAAA.
 */
const resolver = new Resolver({ timeout: PUBLIC_DNS_TIMEOUT_MS, tries: 1 });
export async function resolvePublicAddresses(host: string): Promise<string[]> {
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  return [...(v4.status === "fulfilled" ? v4.value : []), ...(v6.status === "fulfilled" ? v6.value : [])];
}

export const defaultPublicHttpsDeps: PublicHttpsDeps = { resolve: resolvePublicAddresses, request: createNodeHttpsRequest() };

/**
 * Il nome risolve, e SOLO su indirizzi pubblici (la validazione di un URL alla
 * creazione di un webhook). Un IP letterale non si risolve: lo controlla già
 * `checkPublicHttpsUrl`.
 */
export async function resolvePublicHost(host: string, deps: Pick<PublicHttpsDeps, "resolve"> = defaultPublicHttpsDeps): Promise<{ ok: true } | { ok: false; error: "dns" | "blocked_address" }> {
  if (isIP(host) !== 0) return isBlockedAddress(host) ? { ok: false, error: "blocked_address" } : { ok: true };
  let addresses: string[];
  try {
    addresses = await deps.resolve(host);
  } catch {
    return { ok: false, error: "dns" };
  }
  if (addresses.length === 0) return { ok: false, error: "dns" };
  return addresses.some((a) => isBlockedAddress(a)) ? { ok: false, error: "blocked_address" } : { ok: true };
}

export type PostPublicHttpsResult =
  | { ok: true; status: number; durationMs: number }
  | { ok: false; error: "invalid_url" | "blocked_address" | "dns" | "timeout" | "tls" | "connection" | "redirect"; durationMs: number };

const TLS_ERROR = /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH|ERR_TLS_CERT)/;

/**
 * Una POST a un URL dato da qualcuno (un webhook): `https:` sulla 443, nessuna
 * credenziale nell'URL, DNS risolto qui e solo su indirizzi pubblici,
 * connessione all'IP controllato. Un 3xx è un fallimento (`redirect`): NESSUN
 * redirect si segue. Legge al più 64 KB della risposta e li scarta. Non lancia
 * mai: ogni fallimento è un codice breve, mai il corpo della risposta.
 */
export async function postPublicHttps(
  input: { url: string; headers: Record<string, string>; body: string; timeoutMs: number },
  deps: PublicHttpsDeps = defaultPublicHttpsDeps,
): Promise<PostPublicHttpsResult> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const check = checkPublicHttpsUrl(input.url);
  if (!check.ok) return { ok: false, error: check.reason === "address" ? "blocked_address" : "invalid_url", durationMs: elapsed() };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, input.timeoutMs);
  try {
    let addresses: string[];
    if (check.literal) addresses = [check.literal];
    else {
      try {
        addresses = await deps.resolve(check.host);
      } catch {
        return { ok: false, error: timedOut ? "timeout" : "dns", durationMs: elapsed() };
      }
    }
    if (addresses.length === 0) return { ok: false, error: "dns", durationMs: elapsed() };
    if (addresses.some((a) => isBlockedAddress(a))) return { ok: false, error: "blocked_address", durationMs: elapsed() };
    let res: PublicRemoteResponse;
    try {
      res = await deps.request({ url: check.url, host: check.host, address: addresses[0]!, method: "POST", headers: input.headers, body: input.body, signal: controller.signal });
    } catch (error) {
      if (timedOut) return { ok: false, error: "timeout", durationMs: elapsed() };
      const code = String((error as { code?: unknown }).code ?? "");
      return { ok: false, error: TLS_ERROR.test(code) ? "tls" : "connection", durationMs: elapsed() };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, error: "redirect", durationMs: elapsed() };
    try {
      let read = 0;
      for await (const chunk of res.body) {
        read += chunk.length;
        if (read >= PUBLIC_RESPONSE_READ_BYTES) break;
      }
    } catch {
      // Il corpo non conta: lo status è già arrivato.
    }
    return { ok: true, status: res.status, durationMs: elapsed() };
  } finally {
    clearTimeout(timer);
    // La richiesta e il suo corpo si chiudono SEMPRE.
    controller.abort();
  }
}
