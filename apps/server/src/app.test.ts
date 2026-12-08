import { describe, it, expect } from "vitest";
import { buildApp, redactGoogleOauthCallbackUrl, redactRequestUrl } from "./app.js";

describe("buildApp", () => {
  it("restituisce un'istanza Fastify", () => {
    const app = buildApp();
    expect(app).toBeDefined();
    expect(typeof app.inject).toBe("function");
    expect(typeof app.listen).toBe("function");
  });

  it("GET /health risponde 200 con {status:'ok'}", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("un errore non gestito risponde 500 con code internal_error, senza esporre il messaggio interno", async () => {
    const app = buildApp();
    app.get("/boom", { config: { access: { kind: "public" } } }, async () => {
      throw new Error("postgres secret detail");
    });
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("postgres secret detail");
    expect(res.json()).toEqual({ code: "internal_error", message: "Internal error" });
  });

  it("un errore con statusCode < 500 passa intatto", async () => {
    const app = buildApp();
    app.get("/teapot", { config: { access: { kind: "public" } } }, async () => {
      const err = new Error("sono una teiera") as Error & { statusCode: number };
      err.statusCode = 418;
      throw err;
    });
    const res = await app.inject({ method: "GET", url: "/teapot" });
    expect(res.statusCode).toBe(418);
    expect(res.body).toContain("sono una teiera");
  });

  // API pubbliche, fetta 2, Task 1: ogni errore ha `code` e `message`.
  it("una rotta inesistente risponde 404 route_not_found", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/api/nope?x=1" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: "route_not_found", message: "Route GET /api/nope not found" });
  });

  it("un errore < 500 senza code riceve il code dello stato", async () => {
    const app = buildApp();
    app.get("/limited", { config: { access: { kind: "public" } } }, async () => {
      const err = new Error("troppe richieste") as Error & { statusCode: number };
      err.statusCode = 429;
      throw err;
    });
    const res = await app.inject({ method: "GET", url: "/limited" });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: "rate_limited", message: "troppe richieste" });
  });

  it("un errore di validazione resta FST_ERR_VALIDATION (l'app lo legge per nome)", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("FST_ERR_VALIDATION");
    expect(res.json().message).toContain("body/email");
  });

  it("un errore con il suo code lo tiene", async () => {
    const app = buildApp();
    app.get("/coded", { config: { access: { kind: "public" } } }, async () => {
      const err = new Error("teiera") as Error & { statusCode: number; code: string };
      err.statusCode = 418;
      err.code = "teapot";
      throw err;
    });
    const res = await app.inject({ method: "GET", url: "/coded" });
    expect(res.json()).toMatchObject({ code: "teapot", message: "teiera" });
  });
});

/**
 * LOG DELLA RICHIESTA AL CALLBACK OAUTH GOOGLE (fase 6, Task 5a).
 *
 * `code` è un codice di autorizzazione ancora spendibile per ~10' se lo
 * scambio con Google fallisce dopo che Fastify ha già scritto la riga
 * "incoming request" (che parte PRIMA dell'handler, con `req.url` per
 * intero — query string inclusa — nel serializer di default). La difesa è
 * verificata a due livelli: la funzione pura che redige l'URL, e una vera
 * richiesta iniettata contro un logger che scrive su uno stream in memoria.
 */
describe("redactGoogleOauthCallbackUrl", () => {
  it("toglie code e state dalla query del callback, lasciando il resto", () => {
    const redacted = redactGoogleOauthCallbackUrl(
      "/api/me/google/callback?code=SEGRETO&state=abc123&extra=1",
    );
    expect(redacted).not.toContain("SEGRETO");
    expect(redacted).not.toContain("abc123");
    expect(redacted).not.toContain("code=");
    expect(redacted).not.toContain("state=");
    expect(redacted).toContain("extra=1");
    expect(redacted.startsWith("/api/me/google/callback?")).toBe(true);
  });

  it("lascia INTATTA la query di qualunque altro path", () => {
    const url = "/health?code=not-actually-secret&state=whatever";
    expect(redactGoogleOauthCallbackUrl(url)).toBe(url);
  });

  it("senza query string non tocca nulla", () => {
    expect(redactGoogleOauthCallbackUrl("/api/me/google/callback")).toBe(
      "/api/me/google/callback",
    );
  });

  it("senza code né state sul path del callback non tocca nulla", () => {
    const url = "/api/me/google/callback?error=access_denied";
    expect(redactGoogleOauthCallbackUrl(url)).toBe(url);
  });
});

/**
 * TOKEN NEL PATH (21 ott 2026): il link di reset della password e la revoca di
 * un invito portano il segreto nel PATH, che il serializer di default logga
 * per intero nella riga "incoming request".
 */
describe("redactRequestUrl", () => {
  it("oscura il token del link di reset della password", () => {
    expect(redactRequestUrl("/api/auth/password-reset/SEGRETO-abc_123")).toBe(
      "/api/auth/password-reset/[redacted]",
    );
  });

  it("oscura il token del link del cambio dell'email (area 9, F1), ma non la rotta di conferma", () => {
    expect(redactRequestUrl("/api/auth/email-change/SEGRETO-xyz")).toBe("/api/auth/email-change/[redacted]");
    expect(redactRequestUrl("/api/auth/email-change/confirm")).toBe("/api/auth/email-change/[redacted]");
  });

  it("oscura il token di un invito, conservando la query", () => {
    expect(redactRequestUrl("/api/auth/invites/SEGRETO?x=1")).toBe(
      "/api/auth/invites/[redacted]?x=1",
    );
  });

  it("la lista degli inviti e le altre rotte restano intatte", () => {
    expect(redactRequestUrl("/api/auth/invites")).toBe("/api/auth/invites");
    expect(redactRequestUrl("/api/users/u1/password-reset")).toBe("/api/users/u1/password-reset");
    expect(redactRequestUrl("/health?foo=bar")).toBe("/health?foo=bar");
  });

  it("oscura il segreto del webhook in arrivo delle automazioni (area 7, F4, review CRITICO 1)", () => {
    expect(redactRequestUrl("/webhooks/in/whk_SEGRETO-abc_123")).toBe("/webhooks/in/[redacted]");
    expect(redactRequestUrl("/webhooks/in/whk_SEGRETO?x=1")).toBe("/webhooks/in/[redacted]?x=1");
    // Quella dei provider git porta lo slug del progetto, non un segreto.
    expect(redactRequestUrl("/webhooks/git/sito")).toBe("/webhooks/git/sito");
  });

  it("continua a redigere il callback OAuth Google", () => {
    const redacted = redactRequestUrl("/api/me/google/callback?code=SEGRETO&state=s");
    expect(redacted).not.toContain("SEGRETO");
  });
});

describe("buildApp — log della richiesta al callback OAuth Google", () => {
  function capturingApp() {
    const lines: string[] = [];
    const app = buildApp({
      logger: {
        level: "info",
        stream: { write: (msg: string) => void lines.push(msg) },
      },
    });
    return { app, lines };
  }

  it("una richiesta reale al callback non scrive MAI il code in chiaro nel log", async () => {
    const { app, lines } = capturingApp();
    await app.inject({
      method: "GET",
      url: "/api/me/google/callback?code=SEGRETO&state=abc123",
    });
    const logged = lines.join("\n");
    expect(logged).not.toContain("SEGRETO");
    expect(logged).not.toContain("code=");
    expect(logged).not.toContain("state=");
  });

  it("una consegna al webhook in arrivo non scrive MAI il segreto nel log, nemmeno sulla riga di un errore", async () => {
    const { app, lines } = capturingApp();
    // Senza DB il servizio fallisce: copre la riga «incoming request» e quella del 500.
    const res = await app.inject({ method: "POST", url: "/webhooks/in/whk_SEGRETOWEBHOOK1234567890", headers: { "content-type": "application/json" }, payload: "{}" });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const logged = lines.join("\n");
    expect(logged).toContain("/webhooks/in/[redacted]");
    expect(logged).not.toContain("SEGRETOWEBHOOK");
  });

  it("area 8, «L'API per i siti»: il token d'identità del cliente (header Authorization) non finisce MAI nel log", async () => {
    const { app, lines } = capturingApp();
    // Senza DB la rotta fallisce: copre la riga «incoming request» e quella dell'errore.
    await app.inject({ method: "GET", url: "/widget/sito/me/requests", headers: { "x-stubwise-key": "k", authorization: "Bearer eyJTOKENSEGRETO.abc.def" } });
    const logged = lines.join("\n");
    expect(logged).toContain("/widget/sito/me/requests");
    expect(logged).not.toContain("TOKENSEGRETO");
  });

  it("una richiesta su un'altra rotta continua a loggare la query per intero", async () => {
    const { app, lines } = capturingApp();
    await app.inject({ method: "GET", url: "/health?foo=bar" });
    const logged = lines.join("\n");
    expect(logged).toContain("/health?foo=bar");
  });

  it("una richiesta al link di reset non scrive MAI il token nel log", async () => {
    const { app, lines } = capturingApp();
    await app.inject({ method: "GET", url: "/api/auth/password-reset/TOKEN-SEGRETO" });
    await app.inject({ method: "DELETE", url: "/api/auth/invites/INVITO-SEGRETO" });
    const logged = lines.join("\n");
    expect(logged).toContain("/api/auth/password-reset/[redacted]");
    expect(logged).not.toContain("TOKEN-SEGRETO");
    expect(logged).not.toContain("INVITO-SEGRETO");
  });
});
