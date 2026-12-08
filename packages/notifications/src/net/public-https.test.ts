import { describe, expect, it, vi } from "vitest";
import { checkPublicHttpsUrl } from "./public-address.js";
import { postPublicHttps, resolvePublicHost, tlsTarget, type PublicHttpsDeps, type PublicRequest } from "./public-https.js";

// Le richieste verso l'esterno, anti-SSRF (fetta 3 di «API pubbliche»), con DNS e connessione finti.

async function* chunks(...parts: string[]) {
  for (const p of parts) yield Buffer.from(p);
}
function deps(opts: { addresses?: string[]; status?: number; fail?: Error & { code?: string }; hang?: boolean } = {}) {
  const requests: PublicRequest[] = [];
  const d: PublicHttpsDeps = {
    resolve: vi.fn(async () => opts.addresses ?? ["93.184.216.34"]),
    request: vi.fn(async (req: PublicRequest) => {
      requests.push(req);
      if (opts.hang) await new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted"))));
      if (opts.fail) throw opts.fail;
      return { status: opts.status ?? 200, headers: {}, body: chunks("ok") };
    }),
  };
  return { d, requests };
}
const post = (url: string, d: PublicHttpsDeps, timeoutMs = 1_000) => postPublicHttps({ url, headers: { "content-type": "application/json" }, body: "{}", timeoutMs }, d);

describe("postPublicHttps", () => {
  it("un nome che risolve ANCHE su 10.0.0.1: `blocked_address`, nessuna connessione", async () => {
    const { d, requests } = deps({ addresses: ["93.184.216.34", "10.0.0.1"] });
    expect(await post("https://example.com/hook", d)).toMatchObject({ ok: false, error: "blocked_address" });
    expect(requests).toEqual([]);
  });

  it("`169.254.169.254` letterale: rifiutato senza DNS né connessione; `127.0.0.1` pure", async () => {
    for (const url of ["https://169.254.169.254/latest", "https://127.0.0.1/x", "https://[::1]/x"]) {
      const { d, requests } = deps();
      expect(await post(url, d)).toMatchObject({ ok: false, error: "blocked_address" });
      expect(d.resolve).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
    }
  });

  it("un 302 verso https://example.com: `redirect`, nessun secondo hop", async () => {
    const { d, requests } = deps({ status: 302 });
    expect(await post("https://example.com/hook", d)).toMatchObject({ ok: false, error: "redirect" });
    expect(requests).toHaveLength(1);
  });

  it("porta 8443, http, credenziali nell'URL: `invalid_url`", async () => {
    for (const url of ["https://example.com:8443/x", "http://example.com/x", "https://u:p@example.com/x", "non un url"]) {
      const { d, requests } = deps();
      expect(await post(url, d)).toMatchObject({ ok: false, error: "invalid_url" });
      expect(requests).toEqual([]);
    }
    expect(checkPublicHttpsUrl("https://example.com:8443/x")).toEqual({ ok: false, reason: "port" });
  });

  it("200: `ok` con lo status; anche un 500 è `ok` (lo status lo giudica chi chiama)", async () => {
    expect(await post("https://example.com/hook", deps({ status: 200 }).d)).toMatchObject({ ok: true, status: 200 });
    expect(await post("https://example.com/hook", deps({ status: 500 }).d)).toMatchObject({ ok: true, status: 500 });
  });

  it("la connessione va all'IP risolto e porta il nome per `Host`/SNI; POST col corpo", async () => {
    const { d, requests } = deps({ addresses: ["93.184.216.34"] });
    await post("https://Example.com./hook?x=1", d);
    expect(requests[0]).toMatchObject({ address: "93.184.216.34", host: "example.com", method: "POST", body: "{}" });
    expect(requests[0]!.url.pathname).toBe("/hook");
  });

  it("timeout: `timeout`; un errore TLS: `tls`; un errore di rete: `connection`; nessun indirizzo: `dns`", async () => {
    expect(await post("https://example.com/hook", deps({ hang: true }).d, 30)).toMatchObject({ ok: false, error: "timeout" });
    expect(await post("https://example.com/hook", deps({ fail: Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }) }).d)).toMatchObject({ ok: false, error: "tls" });
    expect(await post("https://example.com/hook", deps({ fail: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) }).d)).toMatchObject({ ok: false, error: "connection" });
    expect(await post("https://example.com/hook", deps({ addresses: [] }).d)).toMatchObject({ ok: false, error: "dns" });
  });
});

describe("resolvePublicHost", () => {
  it("pubblico: ok; un indirizzo privato fra quelli risolti: `blocked_address`; nessuno: `dns`", async () => {
    expect(await resolvePublicHost("example.com", deps({ addresses: ["93.184.216.34"] }).d)).toEqual({ ok: true });
    expect(await resolvePublicHost("example.com", deps({ addresses: ["127.0.0.1"] }).d)).toEqual({ ok: false, error: "blocked_address" });
    expect(await resolvePublicHost("example.com", deps({ addresses: [] }).d)).toEqual({ ok: false, error: "dns" });
  });
});

describe("tlsTarget", () => {
  it("un IPv6 letterale (con le quadre dell'URL) va senza quadre e senza SNI", () => {
    expect(tlsTarget("[2001:db8::1]")).toEqual({ host: "2001:db8::1" });
  });
  it("un IPv4 letterale non ha SNI; un nome sì", () => {
    expect(tlsTarget("93.184.216.34")).toEqual({ host: "93.184.216.34" });
    expect(tlsTarget("example.com")).toEqual({ host: "example.com", servername: "example.com" });
  });
});
