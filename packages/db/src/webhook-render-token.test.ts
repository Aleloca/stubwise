import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueWebhookRenderToken, verifyWebhookRenderToken } from "./webhook-render-token.js";

// Il token di resa dei webhook delle chiavi API (fetta 3 di «API pubbliche»).

const key = randomBytes(32);
const id = randomUUID();

describe("token di resa", () => {
  it("andata e ritorno", () => {
    const token = issueWebhookRenderToken(key, id);
    expect(token.startsWith("stw_whr_")).toBe(true);
    expect(verifyWebhookRenderToken(key, token)).toEqual({ apiKeyId: id });
  });

  it("un byte cambiato: null (firma, chiave, scadenza)", () => {
    const token = issueWebhookRenderToken(key, id);
    const last = token.at(-1) === "A" ? "B" : "A";
    expect(verifyWebhookRenderToken(key, token.slice(0, -1) + last)).toBeNull();
    const other = randomUUID();
    expect(verifyWebhookRenderToken(key, token.replace(id, other))).toBeNull();
    const [head, exp, sig] = token.split(".");
    expect(verifyWebhookRenderToken(key, `${head}.${Number(exp) + 1}.${sig}`)).toBeNull();
  });

  it("scaduto: null; con un `exp` troppo lontano: null", () => {
    const now = Date.now();
    const token = issueWebhookRenderToken(key, id, 60_000, now);
    expect(verifyWebhookRenderToken(key, token, now + 61_000)).toBeNull();
    expect(verifyWebhookRenderToken(key, issueWebhookRenderToken(key, id, 600_000, now), now)).toBeNull();
  });

  it("una chiave di cifratura diversa: null", () => {
    expect(verifyWebhookRenderToken(randomBytes(32), issueWebhookRenderToken(key, id))).toBeNull();
  });

  it("forme sbagliate: null, mai un'eccezione", () => {
    for (const bad of ["", "stw_whr_", "stw_whr_a.b.c", `stw_pat_${id}.1.x`, `stw_whr_${id}.abc.x`, `stw_whr_${id}.1`]) expect(verifyWebhookRenderToken(key, bad)).toBeNull();
  });
});
