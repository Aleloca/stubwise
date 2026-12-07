import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, resetApi, setLatency } from "../api";
import { markReauthenticated } from "../auth/reauth";
import { setSessionPersonId } from "../session";
import { state, visibleProjectIds } from "../store";
import { grantProjectRole, resetViewerGrants } from "../viewer";
import type { ApiKeyWebhookInput } from "./apiKeyWebhooks";
import type { InstanceResult } from "./types";

// I webhook delle chiavi API nel finto (API pubbliche, fetta 3, Task 9): i
// casi del Task 6 del server che il finto può decidere. Un webhook lo gestisce
// chi gestisce la chiave su TUTTO il perimetro; per gli altri, anche chi la
// vede in sola lettura, la chiave «non c'è» (404). Ogni rifiuto lascia stato
// e registro invariati.

const ROBERTA = "p-roberta";
const LAURA = "p-laura";
const ACME = "key-seed-acme";
const AUD = "prj-aud";

const as = (personId: string) => setSessionPersonId(personId);
const snapshot = () =>
  JSON.stringify({ w: state.instance.apiKeyWebhooks, d: state.instance.apiKeyWebhookDeliveries, l: state.changelog.length });

function ok<T extends object>(r: InstanceResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}

async function refused(p: Promise<InstanceResult<object>>, expected: object) {
  const before = snapshot();
  expect(await p).toMatchObject({ ok: false, ...expected });
  expect(snapshot()).toBe(before);
}

const hook = (over: Partial<ApiKeyWebhookInput> = {}): ApiKeyWebhookInput => ({
  name: "Dashboard",
  url: "https://hooks.example.com/stubwise",
  events: ["task.created", "task.updated"],
  ...over,
});

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LAURA, AUD, "project_lead");
  as(ROBERTA);
});
afterEach(() => resetViewerGrants());

describe("webhook delle chiavi: creare", () => {
  it("chiede la riconferma; poi il segreto esce una volta, mai nell'elenco né nel registro", async () => {
    await refused(instance.createKeyWebhook(ACME, hook()), { error: "reauth_required" });
    markReauthenticated(ROBERTA);
    const { webhook, secret } = ok(await instance.createKeyWebhook(ACME, hook()));
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(webhook).toMatchObject({ apiKeyId: ACME, name: "Dashboard", enabled: true, disabledReason: null, consecutiveFailures: 0 });
    const list = await instance.listKeyWebhooks(ACME);
    expect(list.map((w) => w.id)).toContain(webhook.id);
    expect(JSON.stringify(list)).not.toContain(secret);
    // Il registro: la voce d'istanza e quella di AUD, con l'host e mai l'URL né il segreto.
    const entries = state.changelog.slice(-2);
    expect(entries.map((e) => [e.kind, e.projectId])).toEqual([
      ["api_key.webhook_created", null],
      ["project.api_key_webhook_created", AUD],
    ]);
    expect(entries[0]!.params).toMatchObject({ key: "Dashboard Acme", host: "hooks.example.com" });
    expect(JSON.stringify(state.changelog)).not.toContain("/stubwise");
    expect(JSON.stringify(state.changelog)).not.toContain(secret);
  });

  it("l'URL: solo https, porta 443, niente localhost né indirizzi privati", async () => {
    markReauthenticated(ROBERTA);
    await refused(instance.createKeyWebhook(ACME, hook({ url: "http://hooks.example.com/x" })), { error: "invalid", reason: "invalid_url" });
    await refused(instance.createKeyWebhook(ACME, hook({ url: "https://hooks.example.com:8443/x" })), { error: "invalid", reason: "invalid_url" });
    await refused(instance.createKeyWebhook(ACME, hook({ url: "https://localhost/x" })), { error: "invalid", reason: "invalid_url" });
    await refused(instance.createKeyWebhook(ACME, hook({ url: "https://user:pass@hooks.example.com/x" })), { error: "invalid", reason: "invalid_url" });
    await refused(instance.createKeyWebhook(ACME, hook({ url: "https://10.1.2.3/x" })), { error: "invalid", reason: "blocked_address" });
    await refused(instance.createKeyWebhook(ACME, hook({ url: "https://192.168.0.4/x" })), { error: "invalid", reason: "blocked_address" });
    ok(await instance.createKeyWebhook(ACME, hook({ url: "https://hooks.example.com:443/x" })));
  });

  it("nome, eventi (almeno uno, senza doppioni, mai il ping) e il tetto di 10 per chiave", async () => {
    markReauthenticated(ROBERTA);
    await refused(instance.createKeyWebhook(ACME, hook({ name: "  " })), { error: "invalid", reason: "name" });
    await refused(instance.createKeyWebhook(ACME, hook({ events: [] })), { error: "invalid", reason: "events" });
    await refused(instance.createKeyWebhook(ACME, hook({ events: ["task.created", "task.created"] })), { error: "invalid", reason: "events" });
    await refused(instance.createKeyWebhook(ACME, hook({ events: ["webhook.ping"] })), { error: "invalid", reason: "events" });
    const already = state.instance.apiKeyWebhooks.filter((w) => w.apiKeyId === ACME).length;
    for (let i = already; i < 10; i++) ok(await instance.createKeyWebhook(ACME, hook({ name: `W${i}` })));
    await refused(instance.createKeyWebhook(ACME, hook({ name: "W11" })), { error: "invalid", reason: "webhook_limit" });
  });
});

describe("webhook delle chiavi: chi li gestisce", () => {
  it("un Project Lead di AUD gestisce quelli della chiave su AUD", async () => {
    as(LAURA);
    markReauthenticated(LAURA);
    ok(await instance.createKeyWebhook(ACME, hook()));
  });

  it("una chiave su due progetti, uno non gestito: per lui i webhook non ci sono (404), anche se vede la chiave", async () => {
    const other = state.projects.find((p) => !p.archived && !visibleProjectIds(LAURA).has(p.id))!;
    state.instance.apiKeys.find((k) => k.id === ACME)!.projectIds.push(other.id);
    as(LAURA);
    markReauthenticated(LAURA);
    await expect(instance.listKeyWebhooks(ACME)).rejects.toThrow(/not_found|not found/i);
    await refused(instance.createKeyWebhook(ACME, hook()), { error: "not_found" });
  });
});

describe("webhook delle chiavi: modificare, provare, rinviare, eliminare", () => {
  async function created() {
    markReauthenticated(ROBERTA);
    return ok(await instance.createKeyWebhook(ACME, hook())).webhook;
  }

  it("spegnere dice «manual»; riaccendere azzera i contatori; cambiare l'URL chiede la riconferma, il nome no", async () => {
    const w = await created();
    expect(ok(await instance.updateKeyWebhook(ACME, w.id, { enabled: false })).webhook).toMatchObject({ enabled: false, disabledReason: "manual" });
    const record = state.instance.apiKeyWebhooks.find((x) => x.id === w.id)!;
    record.consecutiveFailures = 12;
    expect(ok(await instance.updateKeyWebhook(ACME, w.id, { enabled: true })).webhook).toMatchObject({
      enabled: true,
      disabledReason: null,
      consecutiveFailures: 0,
    });
    state.reauth.clear();
    ok(await instance.updateKeyWebhook(ACME, w.id, { name: "Altro nome" }));
    await refused(instance.updateKeyWebhook(ACME, w.id, { url: "https://other.example.com/x" }), { error: "reauth_required" });
  });

  it("la prova: un ping in attesa, nel progetto zero; su uno spento → webhook_disabled", async () => {
    const w = await created();
    const { delivery } = ok(await instance.testKeyWebhook(ACME, w.id));
    expect(delivery).toMatchObject({ eventType: "webhook.ping", status: "pending", projectId: "00000000-0000-0000-0000-000000000000" });
    ok(await instance.updateKeyWebhook(ACME, w.id, { enabled: false }));
    await refused(instance.testKeyWebhook(ACME, w.id), { error: "invalid", reason: "webhook_disabled" });
  });

  it("rinviare una consegna fallita ne aggiunge una in attesa, con resendOf", async () => {
    const w = await created();
    const { delivery } = ok(await instance.testKeyWebhook(ACME, w.id));
    const stored = state.instance.apiKeyWebhookDeliveries.find((d) => d.id === delivery.id)!;
    stored.status = "failed";
    const again = ok(await instance.resendKeyWebhookDelivery(ACME, w.id, delivery.id)).delivery;
    expect(again).toMatchObject({ status: "pending", resendOf: delivery.id, eventType: "webhook.ping" });
    const page = await instance.listKeyWebhookDeliveries(ACME, w.id);
    expect(page.items[0]!.id).toBe(again.id);
    expect((await instance.listKeyWebhookDeliveries(ACME, w.id, { status: "failed" })).items.map((d) => d.id)).toEqual([delivery.id]);
  });

  it("rigenerare il segreto: uno nuovo, con la riconferma; eliminare: il webhook e le sue consegne spariscono", async () => {
    const w = await created();
    state.reauth.clear();
    await refused(instance.rotateKeyWebhookSecret(ACME, w.id), { error: "reauth_required" });
    markReauthenticated(ROBERTA);
    const rotated = ok(await instance.rotateKeyWebhookSecret(ACME, w.id));
    expect(rotated.secret).toMatch(/^whsec_/);
    ok(await instance.testKeyWebhook(ACME, w.id));
    ok(await instance.deleteKeyWebhook(ACME, w.id));
    expect((await instance.listKeyWebhooks(ACME)).map((x) => x.id)).not.toContain(w.id);
    expect(state.instance.apiKeyWebhookDeliveries.some((d) => d.webhookId === w.id)).toBe(false);
    expect(state.changelog.at(-2)!.kind).toBe("api_key.webhook_deleted");
  });
});
