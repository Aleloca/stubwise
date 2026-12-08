import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance, listPeople, projectSettings, resetApi, setLatency } from "../api";
import { markReauthenticated } from "../auth/reauth";
import { PEOPLE } from "../seed/people";
import { setSessionPersonId } from "../session";
import { state, visibleProjectIds } from "../store";
import { grantProjectPermission, grantProjectRole, resetViewerGrants } from "../viewer";
import type { ApiKeyInput } from "./apiKeys";
import type { InstanceResult } from "./types";

// Le chiavi API nel finto (API pubbliche, fetta 1, Task 8): i casi del Task 6
// che non chiedono il server. Ogni rifiuto lascia stato e registro invariati.
// Persone: Roberta (full admin), Laura (Project Lead di AUD), Marco
// (Developer di AUD).

const ROBERTA = "p-roberta";
const LAURA = "p-laura";
const MARCO = "p-marco";
const AUD = "prj-aud";
const VIEWER = "role-viewer";
const LEAD = "role-project_lead";

const as = (personId: string) => setSessionPersonId(personId);
const snapshot = () => JSON.stringify({ k: state.instance.apiKeys, l: state.changelog.length });

function ok<T extends object>(r: InstanceResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}

async function refused(p: Promise<InstanceResult<object>>, expected: object) {
  const before = snapshot();
  expect(await p).toMatchObject({ ok: false, ...expected });
  expect(snapshot()).toBe(before);
}

const onAud = (over: Partial<ApiKeyInput> = {}): ApiKeyInput => ({
  name: "Dashboard",
  allProjects: false,
  projectIds: [AUD],
  projectRoleId: VIEWER,
  ...over,
});

/** Un progetto aperto che Laura non vede. */
const notLauras = () => state.projects.find((p) => !p.archived && !visibleProjectIds(LAURA).has(p.id))!;

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LAURA, AUD, "project_lead");
  grantProjectRole(MARCO, AUD, "developer");
});
afterEach(() => resetViewerGrants());

describe("chiavi API: creare", () => {
  it("un full admin crea una chiave su tutti: il segreto esce una volta, mai nell'elenco né nel registro", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    const { key, token } = ok(await instance.createApiKey({ name: "  Tutto  ", allProjects: true, projectRoleId: VIEWER }));
    expect(token).toMatch(/^stw_key_[0-9a-f]{48}$/);
    expect(key).toMatchObject({ name: "Tutto", allProjects: true, projects: [], rateLimitPerMinute: 600, instanceRole: null, canManage: true });
    const list = await instance.listApiKeys();
    expect(list.map((k) => k.id)).toContain(key.id);
    expect(JSON.stringify(list)).not.toContain(token);
    expect(JSON.stringify(state.changelog)).not.toContain(token);
    expect(state.changelog.at(-1)).toMatchObject({ kind: "api_key.created", object: { type: "api_key", id: key.id } });
  });

  it("senza riconferma: reauth_required, dopo le regole", async () => {
    as(ROBERTA);
    await refused(instance.createApiKey(onAud()), { error: "reauth_required" });
    await refused(instance.createApiKey(onAud({ projectIds: [] })), { error: "invalid", reason: "empty_perimeter" });
  });

  it("un Project Lead di AUD crea su AUD col Viewer: voce d'istanza e voce di progetto", async () => {
    as(LAURA);
    markReauthenticated(LAURA);
    const { key } = ok(await instance.createApiKey(onAud()));
    expect(key.projects).toEqual([expect.objectContaining({ id: AUD, code: "AUD" })]);
    expect(state.changelog.slice(-2).map((e) => [e.kind, e.projectId])).toEqual([
      ["api_key.created", null],
      ["project.api_key_created", AUD],
    ]);
  });

  it("un Project Lead senza api_keys.manage: «tutti» o un ruolo d'istanza → forbidden", async () => {
    as(LAURA);
    markReauthenticated(LAURA);
    await refused(instance.createApiKey(onAud({ allProjects: true, projectIds: [] })), { error: "forbidden" });
    await refused(instance.createApiKey(onAud({ instanceRoleId: "role-au-1" })), { error: "forbidden" });
  });

  it("un Developer con project.settings.manage su AUD che chiede il Project Lead → escalation", async () => {
    grantProjectPermission(MARCO, AUD, "project.settings.manage");
    as(MARCO);
    markReauthenticated(MARCO);
    const before = snapshot();
    const r = await instance.createApiKey(onAud({ projectRoleId: LEAD }));
    expect(r).toMatchObject({ ok: false, error: "escalation" });
    expect((r as { missing: string[] }).missing.length).toBeGreaterThan(0);
    expect(snapshot()).toBe(before);
    ok(await instance.createApiKey(onAud({ projectRoleId: VIEWER })));
  });

  it("un ruolo d'istanza con instance.full_admin → full_admin_not_allowed, anche da un full admin", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    await refused(instance.createApiKey(onAud({ instanceRoleId: "role-admin" })), {
      error: "invalid",
      reason: "full_admin_not_allowed",
    });
    ok(await instance.createApiKey(onAud({ instanceRoleId: "role-au-1" })));
  });

  it("input che non va: nome vuoto, tetto oltre 6000, scadenza passata, ruolo dello scope sbagliato", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    await refused(instance.createApiKey(onAud({ name: "   " })), { error: "invalid", reason: "name" });
    await refused(instance.createApiKey(onAud({ rateLimitPerMinute: 6001 })), { error: "invalid", reason: "rate_limit" });
    await refused(instance.createApiKey(onAud({ expiresAt: "2020-01-01T00:00:00Z" })), { error: "invalid", reason: "invalid_expiry" });
    await refused(instance.createApiKey(onAud({ projectRoleId: "role-au-1" })), { error: "invalid", reason: "invalid_role_scope" });
  });
});

describe("chiavi API: gestire", () => {
  it("una chiave su due progetti, uno non gestito: sola lettura, il progetto invisibile solo contato", async () => {
    const other = notLauras();
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    const { key } = ok(await instance.createApiKey(onAud({ name: "Due", projectIds: [AUD, other.id] })));
    as(LAURA);
    markReauthenticated(LAURA);
    const seen = (await instance.listApiKeys()).find((k) => k.id === key.id)!;
    expect(seen).toMatchObject({ canManage: false, hiddenProjectCount: 1 });
    expect(seen.projects.map((p) => p.id)).toEqual([AUD]);
    await refused(instance.updateApiKey(key.id, { name: "X" }), { error: "forbidden" });
    await refused(instance.regenerateApiKey(key.id), { error: "forbidden" });
    await refused(instance.revokeApiKey(key.id), { error: "forbidden" });
  });

  it("chi non gestisce le impostazioni di nessun progetto della chiave non la vede", async () => {
    as(MARCO);
    expect((await instance.listApiKeys()).map((k) => k.name)).not.toContain("Dashboard Acme");
    await expect(instance.getApiKey("key-seed-acme")).rejects.toThrow();
  });

  it("rigenerare: un segreto nuovo, stesso id e utente di servizio", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    const { key, token } = ok(await instance.createApiKey(onAud()));
    const again = ok(await instance.regenerateApiKey(key.id));
    expect(again.token).not.toBe(token);
    expect(again.key).toMatchObject({ id: key.id, serviceUserId: key.serviceUserId });
  });

  it("revocare: fuori dall'elenco salvo includeRevoked; poi modificarla è revoked", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    const { key } = ok(await instance.createApiKey(onAud()));
    ok(await instance.revokeApiKey(key.id));
    expect((await instance.listApiKeys()).map((k) => k.id)).not.toContain(key.id);
    const revoked = (await instance.listApiKeys({ includeRevoked: true })).find((k) => k.id === key.id)!;
    expect(revoked.revokedAt).not.toBeNull();
    expect(revoked.canManage).toBe(false);
    await refused(instance.updateApiKey(key.id, { name: "X" }), { error: "invalid", reason: "revoked" });
  });

  it("modificare il perimetro: la regola vale anche sul nuovo (un Project Lead non allarga a «tutti»)", async () => {
    as(LAURA);
    markReauthenticated(LAURA);
    const { key } = ok(await instance.createApiKey(onAud()));
    await refused(instance.updateApiKey(key.id, { allProjects: true }), { error: "forbidden" });
    const { key: renamed } = ok(await instance.updateApiKey(key.id, { name: "Dashboard 2", rateLimitPerMinute: 100 }));
    expect(renamed).toMatchObject({ name: "Dashboard 2", rateLimitPerMinute: 100 });
  });
});

describe("chiavi API: il progetto e le persone", () => {
  it("l'elenco del progetto ha le sue chiavi e quelle su «tutti»; senza project.settings.manage → forbidden", async () => {
    as(LAURA);
    const names = (await projectSettings.listProjectApiKeys(AUD)).map((k) => k.name);
    expect(names).toEqual(expect.arrayContaining(["Dashboard Acme", "Report direzione"]));
    expect(names).not.toContain("Vecchio import");
    as(MARCO);
    await expect(projectSettings.listProjectApiKeys(AUD)).rejects.toThrow(/forbidden/);
  });

  it("l'utente di servizio è fra le persone con isApiKey per chi vede il progetto, non per chi non lo vede", async () => {
    as(MARCO);
    const acme = (await listPeople()).find((p) => p.id === "p-key-acme");
    expect(acme).toMatchObject({ name: "Dashboard Acme", isApiKey: true, isClaude: false });
    // Chi non vede AUD non conosce la chiave di Acme (solo AUD), ma quella su «tutti» sì.
    const stranger = PEOPLE.find((p) => !p.isClaude && p.id !== ROBERTA && !visibleProjectIds(p.id).has(AUD) && visibleProjectIds(p.id).size > 0)!;
    expect(stranger).toBeDefined();
    as(stranger.id);
    const ids = (await listPeople()).map((p) => p.id);
    expect(ids).not.toContain("p-key-acme");
    expect(ids).toContain("p-key-report");
  });
});
