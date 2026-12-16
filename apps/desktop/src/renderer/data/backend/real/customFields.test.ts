import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { liveCustomFields } from "./customFields";
import { installFakeServer, PROJECT_ID } from "./fakeServer";

// I campi personalizzati contro il server (Sviluppo prodotti, fetta 1b, Task 5): le rotte del
// contratto, i rifiuti nella forma della pagina, e ciò che questa versione non
// conosce (un tipo di campo o un bersaglio di un server più nuovo) saltato.

const G = "77777777-7777-4777-8777-777777777777";
const F = "88888888-8888-4888-8888-888888888888";
const base = `/api/projects/${PROJECT_ID}/fields`;
const NOW = "2026-12-14T09:00:00.000Z";
const serverField = (over: Record<string, unknown> = {}) => ({ id: F, groupId: G, key: "prezzo", label: "Prezzo", type: "currency", config: { currency: "EUR" }, position: 1, createdAt: NOW, ...over });
// Un gruppo di un server di prima: senza `taskTypeId`, apposta.
const serverGroup = (over: Record<string, unknown> = {}) => ({ id: G, projectId: PROJECT_ID, name: "Budget", appliesTo: "milestone", position: 1, createdAt: NOW, fields: [serverField()], ...over });

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("campi personalizzati nella build app", () => {
  it("l'elenco: i default di un server di prima; un campo o un gruppo di un tipo sconosciuto si salta", async () => {
    const { seen } = installFakeServer({
      [`GET ${base}`]: {
        body: {
          groups: [
            serverGroup({
              fields: [
                serverField(),
                serverField({ id: "99999999-9999-4999-8999-999999999999", key: "futuro", type: "vendor", config: {} }),
                // Sviluppo prodotti, fetta 3: un campo «azienda» col suo ruolo si legge.
                serverField({ id: "99999999-9999-4999-8999-999999999994", key: "fornitore", type: "company", config: { role: "supplier" } }),
                // Sviluppo prodotti, fetta 1e: una tabella si legge; una con una colonna di un tipo che non conosce si salta.
                serverField({ id: "99999999-9999-4999-8999-999999999998", key: "righe", type: "table", config: { columns: [{ id: "99999999-9999-4999-8999-999999999997", key: "nome", label: "Nome", type: "text" }] } }),
                serverField({ id: "99999999-9999-4999-8999-999999999996", key: "altre", type: "table", config: { columns: [{ id: "99999999-9999-4999-8999-999999999995", key: "fv", label: "Fv", type: "vendor" }] } }),
              ],
            }),
            serverGroup({ id: "66666666-6666-4666-8666-666666666666", name: "Futuro", appliesTo: "vendor" }),
          ],
        },
      },
    });
    const res = await liveCustomFields.listCustomFields(PROJECT_ID, { includeArchived: true });
    expect(res.ok && res.groups.map((g) => [g.name, g.taskTypeId, g.fields.map((f) => f.key)])).toEqual([["Budget", null, ["prezzo", "fornitore", "righe"]]]);
    expect(seen[0]!.path).toBe(`${base}?archived=include`);
  });

  it("gruppi e campi: le rotte e i corpi", async () => {
    const { seen } = installFakeServer({
      [`POST ${base}/groups`]: { status: 201, body: serverGroup({ fields: [] }) },
      [`PATCH ${base}/groups/${G}`]: { body: serverGroup({ name: "Costi" }) },
      [`POST ${base}/groups/${G}/archive`]: { body: serverGroup({ archivedAt: NOW }) },
      [`PUT ${base}/groups/order`]: { body: { groups: [serverGroup()] } },
      [`POST ${base}`]: { status: 201, body: serverField() },
      [`PATCH ${base}/${F}`]: { body: serverField({ required: true }) },
      [`POST ${base}/${F}/archive`]: { body: serverField({ archivedAt: NOW }) },
      [`PUT ${base}/order`]: { body: serverGroup() },
    });
    expect(await liveCustomFields.createCustomFieldGroup(PROJECT_ID, { name: "Budget", appliesTo: "milestone" })).toMatchObject({ ok: true, group: { id: G, fields: [] } });
    expect(await liveCustomFields.updateCustomFieldGroup(PROJECT_ID, G, { name: "Costi" })).toMatchObject({ ok: true, group: { name: "Costi" } });
    expect(await liveCustomFields.archiveCustomFieldGroup(PROJECT_ID, G)).toMatchObject({ ok: true });
    expect(await liveCustomFields.reorderCustomFieldGroups(PROJECT_ID, { appliesTo: "milestone", ids: [G] })).toMatchObject({ ok: true, groups: [{ id: G }] });
    expect(await liveCustomFields.createCustomField(PROJECT_ID, { groupId: G, label: "Prezzo", type: "currency" })).toMatchObject({ ok: true, field: { key: "prezzo", config: { currency: "EUR" } } });
    expect(await liveCustomFields.updateCustomField(PROJECT_ID, F, { required: true })).toMatchObject({ ok: true, field: { required: true } });
    expect(await liveCustomFields.archiveCustomField(PROJECT_ID, F)).toMatchObject({ ok: true });
    expect(await liveCustomFields.reorderCustomFields(PROJECT_ID, { groupId: G, ids: [F] })).toMatchObject({ ok: true, group: { id: G } });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST ${base}/groups`,
      `PATCH ${base}/groups/${G}`,
      `POST ${base}/groups/${G}/archive`,
      `PUT ${base}/groups/order`,
      `POST ${base}`,
      `PATCH ${base}/${F}`,
      `POST ${base}/${F}/archive`,
      `PUT ${base}/order`,
    ]);
  });

  it("i rifiuti: 409/400 col codice come motivo, 403 forbidden, 404 not_found", async () => {
    installFakeServer({
      [`POST ${base}`]: { status: 409, body: { code: "key_taken", message: "x" } },
      [`PATCH ${base}/${F}`]: { status: 400, body: { code: "unknown_option", message: "x" } },
      [`POST ${base}/groups`]: { status: 403, body: { code: "forbidden", message: "x" } },
      [`PATCH ${base}/groups/${G}`]: { status: 404, body: { code: "not_found", message: "x" } },
    });
    expect(await liveCustomFields.createCustomField(PROJECT_ID, { groupId: G, label: "X", type: "text" })).toEqual({ ok: false, error: "invalid", reason: "key_taken" });
    expect(await liveCustomFields.updateCustomField(PROJECT_ID, F, { config: { options: [] } })).toEqual({ ok: false, error: "invalid", reason: "unknown_option" });
    expect(await liveCustomFields.createCustomFieldGroup(PROJECT_ID, { name: "X", appliesTo: "milestone" })).toEqual({ ok: false, error: "forbidden" });
    expect(await liveCustomFields.updateCustomFieldGroup(PROJECT_ID, G, { name: "X" })).toEqual({ ok: false, error: "not_found" });
  });
});
