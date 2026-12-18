import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideWebFetch, GUARD_DENIED_PREFIX, guardMain, hookOutput, withTimeout, type LookupAll } from "./webfetch-guard.js";

/**
 * La guardia di WebFetch (sviluppo prodotti, fetta 4b): i casi della prova T1
 * del piano, con un resolver FINTO (nel codice di produzione è quello di
 * sistema, e il test sul sorgente in fondo lo tiene).
 */
const DNS: Record<string, string[]> = {
  "example.com": ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  "localtest.me": ["127.0.0.1", "::1"],
  "10.0.0.1.sslip.io": ["10.0.0.1"],
  "fd00--1.sslip.io": ["fd00::1"],
  "mezzo.example": ["93.184.215.14", "192.168.1.10"],
  "server": ["172.18.0.5"],
  "vuoto.example": [],
};
const fakeLookup: LookupAll = async (host) => {
  const found = DNS[host];
  if (!found) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return found.map((address) => ({ address }));
};
const call = (url: unknown, tool = "WebFetch") => decideWebFetch({ tool_name: tool, tool_input: { url, prompt: "x" } }, fakeLookup);

describe("decideWebFetch", () => {
  it("lascia passare un host con SOLO indirizzi pubblici (v4 e v6)", async () => {
    expect(await call("https://example.com/prezzi?q=1")).toEqual({ allow: true, host: "example.com" });
    expect(await call("http://example.com:443/")).toEqual({ allow: true, host: "example.com" });
  });

  it.each([
    ["metadata", "http://169.254.169.254/latest/meta-data/"],
    ["loopback", "http://localhost/"],
    ["v6 loopback", "http://[::1]/"],
    ["v4 dentro v6", "http://[::ffff:127.0.0.1]/"],
    ["esadecimale", "http://0x7f000001/"],
    ["decimale", "http://2130706433/"],
    ["nome → 127.0.0.1 e ::1", "http://localtest.me/"],
    ["nome → privato", "http://10.0.0.1.sslip.io/"],
    ["nome → privato v6", "http://fd00--1.sslip.io/"],
    ["un indirizzo pubblico e uno privato", "https://mezzo.example/"],
    ["un servizio della rete interna", "http://server/api/health"],
    ["una porta qualunque", "http://server:3000/api/health"],
    ["porta 8443", "https://example.com:8443/"],
    ["file", "file:///etc/passwd"],
    ["javascript", "javascript:alert(1)"],
    ["credenziali", "https://user:pass@example.com/"],
    ["un nome che non risolve", "http://nessuno.invalid/"],
    ["nessun indirizzo", "http://vuoto.example/"],
  ])("nega: %s", async (_, url) => {
    expect((await call(url)).allow).toBe(false);
  });

  it("nega ogni input che non sa leggere, e uno strumento che non è WebFetch", async () => {
    expect((await call("non un url")).allow).toBe(false);
    expect((await call(42)).allow).toBe(false);
    expect((await call(undefined)).allow).toBe(false);
    expect((await call("https://example.com/", "WebSearch")).allow).toBe(false);
    expect((await decideWebFetch(null, fakeLookup)).allow).toBe(false);
    expect((await decideWebFetch({ tool_name: "WebFetch" }, fakeLookup)).allow).toBe(false);
  });

  it("un resolver che lancia qualunque cosa è un diniego, non un'eccezione", async () => {
    const boom: LookupAll = async () => {
      throw "stringa";
    };
    expect(await decideWebFetch({ tool_name: "WebFetch", tool_input: { url: "https://example.com/" } }, boom)).toEqual({ allow: false, reason: "non decidibile" });
  });

  it("il diniego per il CLI: JSON con il prefisso e l'host, mai la query string; un sì non risponde niente", async () => {
    const out = hookOutput(await call("http://10.0.0.1.sslip.io/segreto?token=abc"));
    const parsed = JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(parsed.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(parsed.hookSpecificOutput.permissionDecisionReason.startsWith(GUARD_DENIED_PREFIX)).toBe(true);
    expect(out).not.toContain("token=abc");
    expect(out).not.toContain("segreto");
    expect(hookOutput(await call("https://example.com/"))).toBe("");
  });

  it("l'entry usa il resolver di SISTEMA (`lookup` di node:dns), mai un resolver esplicito", () => {
    const main = readFileSync(new URL("./webfetch-guard-main.ts", import.meta.url), "utf8");
    const guard = readFileSync(new URL("./webfetch-guard.ts", import.meta.url), "utf8");
    expect(main).toMatch(/import \{ lookup \} from "node:dns\/promises"/);
    for (const src of [main, guard]) {
      expect(src).not.toMatch(/\bResolver\b|setServers|resolve4|resolve6|1\.1\.1\.1|8\.8\.8\.8/);
    }
  });
});

describe("review della 4b, A3: la guardia fallisce chiusa anche come processo", () => {
  const event = JSON.stringify({ tool_name: "WebFetch", tool_input: { url: "https://example.com/" } });

  it("un lookup lento oltre il tetto è un diniego", async () => {
    const slow: LookupAll = () => new Promise((resolve) => setTimeout(() => resolve([{ address: "93.184.215.14" }]), 200));
    expect(await decideWebFetch(JSON.parse(event), withTimeout(slow, 20))).toEqual({ allow: false, reason: "non decidibile (ETIMEOUT)" });
    const out = await guardMain(event, slow, 20);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('"permissionDecision":"deny"');
  });

  it("un errore fuori dalla decisione (un lookup che non è nemmeno una funzione) è un diniego con uscita 2", async () => {
    const broken = 42 as unknown as LookupAll;
    const out = await guardMain(event, broken);
    expect(out.stdout === "" ? out.code : JSON.parse(out.stdout).hookSpecificOutput.permissionDecision).toSatisfy((v: unknown) => v === 2 || v === "deny");
  });

  it("un sì veloce resta un sì, senza output", async () => {
    const out = await guardMain(event, async () => [{ address: "93.184.215.14" }]);
    expect(out).toEqual({ stdout: "", stderr: "", code: 0 });
  });

  it("l'entry avvolge tutto in un try/catch e esce 2 in caso d'errore", () => {
    const main = readFileSync(new URL("./webfetch-guard-main.ts", import.meta.url), "utf8");
    expect(main).toMatch(/try \{[\s\S]*\} catch \{[\s\S]*process\.exit\(2\)/);
  });
});
