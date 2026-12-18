import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../index.js";

// Sviluppo prodotti, fetta 5: il service account Google dell'istanza, le
// impostazioni Drive del progetto e la cartella del traguardo — url, verbo,
// corpo, e il parse senza i facoltativi (un server di prima).

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const M = "7f1c2a1e-0000-4000-8000-0000000000d1";
const L = "7f1c2a1e-0000-4000-8000-0000000000e1";

function clientWith(body: unknown, status = 200) {
  const fetchImpl = vi.fn<typeof globalThis.fetch>(async () =>
    status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  return { client: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof clientWith>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: String(init!.method), body: init!.body ? JSON.parse(String(init!.body)) : undefined };
};

describe("googleServiceAccount", () => {
  it("get, set con la chiave nel corpo, remove", async () => {
    const view = { configured: true, email: "sa@x.iam.gserviceaccount.com", configuredAt: "2026-12-18T10:00:00.000Z", configuredBy: null };
    const g = clientWith(view);
    expect(await g.client.googleServiceAccount.get()).toEqual(view);
    expect(last(g.fetchImpl)).toMatchObject({ method: "GET", url: "/api/settings/google-service-account" });
    await g.client.googleServiceAccount.set('{"type":"service_account"}');
    expect(last(g.fetchImpl)).toEqual({ method: "PUT", url: "/api/settings/google-service-account", body: { key: '{"type":"service_account"}' } });
    const d = clientWith(null, 204);
    await d.client.googleServiceAccount.remove();
    expect(last(d.fetchImpl)).toMatchObject({ method: "DELETE", url: "/api/settings/google-service-account" });
  });
});

describe("drive.settings", () => {
  it("lettura senza l'email del service account (default null); PUT con la patch", async () => {
    const g = clientWith({ parentFolder: null, subfolders: [], serviceAccount: { configured: false } });
    expect(await g.client.drive.settings(P)).toEqual({ parentFolder: null, subfolders: [], serviceAccount: { configured: false, email: null } });
    expect(last(g.fetchImpl)).toMatchObject({ method: "GET", url: `/api/projects/${P}/drive/settings` });
    await g.client.drive.updateSettings(P, { parentFolder: "https://drive.google.com/drive/folders/abc", subfolders: ["Analisi"] });
    expect(last(g.fetchImpl)).toEqual({
      method: "PUT",
      url: `/api/projects/${P}/drive/settings`,
      body: { parentFolder: "https://drive.google.com/drive/folders/abc", subfolders: ["Analisi"] },
    });
  });
});

describe("milestones: la cartella Google", () => {
  it("crea (senza viaServiceAccount: false), lega e slega", async () => {
    const c = clientWith({ folder: { linkId: L, name: "Primavera", url: "https://drive.google.com/drive/folders/abc" }, existing: false }, 201);
    expect(await c.client.milestones.createDriveFolder(P, M)).toEqual({
      folder: { linkId: L, name: "Primavera", url: "https://drive.google.com/drive/folders/abc", viaServiceAccount: false },
      existing: false,
    });
    expect(last(c.fetchImpl)).toMatchObject({ method: "POST", url: `/api/projects/${P}/milestones/${M}/drive-folder` });
    const s = clientWith({ linkId: L, name: "Primavera", url: "u", viaServiceAccount: true });
    expect((await s.client.milestones.setDriveFolder(P, M, L)).linkId).toBe(L);
    expect(last(s.fetchImpl)).toEqual({ method: "PUT", url: `/api/projects/${P}/milestones/${M}/drive-folder`, body: { folderLinkId: L } });
    const d = clientWith(null, 204);
    await d.client.milestones.unsetDriveFolder(P, M);
    expect(last(d.fetchImpl)).toMatchObject({ method: "DELETE", url: `/api/projects/${P}/milestones/${M}/drive-folder` });
  });
});
