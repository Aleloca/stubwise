import { afterEach, describe, expect, it } from "vitest";
import { resetApiKeyRateLimits, takeApiKeyRequest } from "./api-key-rate-limit.js";

// Il tetto per chiave (fetta 1 di «API pubbliche», 7 dic 2026): finestra fissa
// di 60 secondi, in memoria, una per chiave.

afterEach(() => resetApiKeyRateLimits());

describe("takeApiKeyRequest", () => {
  it("3 su 3 passano, la quarta no, con un Retry-After fra 1 e 60 secondi", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) expect(takeApiKeyRequest("k1", 3, t0 + i)).toEqual({ ok: true });
    const refused = takeApiKeyRequest("k1", 3, t0 + 10_500);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.retryAfterSeconds).toBe(50);
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("due chiavi contano separate", () => {
    expect(takeApiKeyRequest("a", 1, 0)).toEqual({ ok: true });
    expect(takeApiKeyRequest("b", 1, 0)).toEqual({ ok: true });
    expect(takeApiKeyRequest("a", 1, 1).ok).toBe(false);
  });

  it("dopo 60 secondi la finestra riparte", () => {
    expect(takeApiKeyRequest("k", 1, 0)).toEqual({ ok: true });
    expect(takeApiKeyRequest("k", 1, 59_999).ok).toBe(false);
    expect(takeApiKeyRequest("k", 1, 60_000)).toEqual({ ok: true });
  });

  it("all'ultimo millesimo della finestra il Retry-After è almeno 1", () => {
    takeApiKeyRequest("k", 1, 0);
    const r = takeApiKeyRequest("k", 1, 59_999);
    expect(r).toEqual({ ok: false, retryAfterSeconds: 1 });
  });
});
