import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientDialog } from "../../../pages/settings/ClientDialog";
import { renderWithData } from "../../../test/renderWithData";
import { setAppClientForTests } from "./client";
import { installFakeServer, ME_ID, PROJECT_ID, serverProject } from "./fakeServer";
import { knownRoles, liveProjectClients } from "./projectClients";

// I clienti di progetto contro il server (fetta 2, Task 6 del piano 2): le
// rotte del contratto e i rifiuti nella forma della pagina (`ProjectResult`).

const CLIENT_ID = "77777777-7777-4777-8777-777777777777";
const FOLDER_ID = "88888888-8888-4888-8888-888888888888";
const base = `/api/projects/${PROJECT_ID}/clients`;
const serverClient = (over: Record<string, unknown> = {}) => ({
  id: CLIENT_ID,
  projectId: PROJECT_ID,
  name: "Acme Srl",
  responsibleUserId: null,
  rootFolderId: FOLDER_ID,
  archivedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  contacts: [{ id: "99999999-9999-4999-8999-999999999999", kind: "domain", value: "acme.it" }],
  ...over,
});

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("clienti di progetto nella build app", () => {
  it("l'elenco: i vivi, o con gli archiviati; senza contatti per chi non gestisce (null, anche assenti)", async () => {
    const { seen } = installFakeServer({
      [`GET ${base}`]: (req) =>
        req.path.includes("archived=include")
          ? { body: { items: [serverClient(), serverClient({ id: FOLDER_ID, name: "Borsa", archivedAt: "2026-12-02T09:00:00.000Z", contacts: null })] } }
          : { body: { items: [serverClient({ contacts: undefined })] } },
    });
    const live = await liveProjectClients.listProjectClients(PROJECT_ID);
    expect(live).toEqual({ ok: true, items: [expect.objectContaining({ name: "Acme Srl", contacts: null })] });
    const all = await liveProjectClients.listProjectClients(PROJECT_ID, { includeArchived: true });
    expect(all.ok && all.items.map((c) => c.name)).toEqual(["Acme Srl", "Borsa"]);
    expect(seen.map((r) => r.path)).toEqual([base, `${base}?archived=include`]);
  });

  it("Sviluppo prodotti, fetta 3: i ruoli dal server; un server di prima (senza `roles`) vuol dire cliente", async () => {
    installFakeServer({
      [`GET ${base}`]: { body: { items: [serverClient({ roles: ["supplier", "partner"] }), serverClient({ id: FOLDER_ID, name: "Vecchio" })] } },
    });
    const r = await liveProjectClients.listProjectClients(PROJECT_ID);
    expect(r.ok && r.items.map((c) => c.roles)).toEqual([["supplier", "partner"], ["client"]]);
  });

  it("review della #221, D12: un ruolo ignoto non diventa cliente; si tiene a parte e torna intatto nella PATCH dal dialogo", async () => {
    const { seen } = installFakeServer({
      [`GET ${base}`]: { body: { items: [serverClient({ roles: ["partner", "reseller"] }), serverClient({ id: FOLDER_ID, name: "Solo nuovo", roles: ["reseller"] })] } },
    });
    const r = await liveProjectClients.listProjectClients(PROJECT_ID);
    expect(r.ok && r.items.map((c) => [c.roles, c.otherRoles])).toEqual([
      [["partner"], ["reseller"]],
      [[], ["reseller"]],
    ]);
    expect(knownRoles(["reseller"])).toEqual([]);
    expect(knownRoles(undefined)).toEqual(["client"]);
    // Il dialogo: scelti cliente e partner, il ruolo ignoto torna con loro.
    const client = r.ok ? r.items[0]! : null;
    const onUpdate = vi.fn().mockResolvedValue({ ok: true });
    renderWithData(
      <ClientDialog client={client!} members={[]} personName={() => ""} onCreate={vi.fn()} onUpdate={onUpdate} onAddContact={vi.fn()} onRemoveContact={vi.fn()} onClose={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Client" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    expect(onUpdate.mock.calls[0]![0]).toMatchObject({ roles: ["client", "partner", "reseller"] });
    expect(seen.length).toBeGreaterThan(0);
  });

  it("crea, modifica, archivia, aggiunge e toglie un contatto: le rotte e i corpi", async () => {
    const { seen } = installFakeServer({
      [`POST ${base}`]: { status: 201, body: serverClient() },
      [`PATCH ${base}/${CLIENT_ID}`]: { body: serverClient({ name: "Acme Group" }) },
      [`POST ${base}/${CLIENT_ID}/archive`]: { body: serverClient({ archivedAt: "2026-12-02T09:00:00.000Z" }) },
      [`POST ${base}/${CLIENT_ID}/contacts`]: { body: serverClient() },
      [`DELETE ${base}/${CLIENT_ID}/contacts/c1`]: { status: 204 },
      [`GET ${base}`]: { body: { items: [serverClient({ contacts: [] })] } },
    });
    const created = await liveProjectClients.createProjectClient(PROJECT_ID, {
      name: "Acme Srl",
      contacts: [{ kind: "domain", value: "acme.it" }],
    });
    expect(created).toMatchObject({ ok: true, client: { id: CLIENT_ID, rootFolderId: FOLDER_ID } });
    expect(await liveProjectClients.updateProjectClient(PROJECT_ID, CLIENT_ID, { name: "Acme Group" })).toMatchObject({
      ok: true,
      client: { name: "Acme Group" },
    });
    expect(await liveProjectClients.archiveProjectClient(PROJECT_ID, CLIENT_ID)).toMatchObject({ ok: true });
    expect(await liveProjectClients.addProjectClientContact(PROJECT_ID, CLIENT_ID, { kind: "email", value: "a@acme.it" })).toMatchObject({ ok: true });
    // Togliere non ha risposta: il cliente si rilegge.
    expect(await liveProjectClients.removeProjectClientContact(PROJECT_ID, CLIENT_ID, "c1")).toMatchObject({
      ok: true,
      client: { id: CLIENT_ID, contacts: [] },
    });
    const body = (method: string, path: string) => seen.find((r) => r.method === method && r.path === path)?.body;
    expect(body("POST", base)).toEqual({ name: "Acme Srl", contacts: [{ kind: "domain", value: "acme.it" }] });
    expect(body("POST", `${base}/${CLIENT_ID}/contacts`)).toEqual({ kind: "email", value: "a@acme.it" });
  });

  it("i rifiuti del server con i motivi del prototipo", async () => {
    let answer: { status: number; body: unknown } = { status: 409, body: { code: "name_taken", message: "x" } };
    installFakeServer({ [`POST ${base}`]: () => answer, [`GET ${base}`]: { status: 404, body: { code: "not_found", message: "x" } } });
    const create = () => liveProjectClients.createProjectClient(PROJECT_ID, { name: "Acme" });
    expect(await create()).toEqual({ ok: false, error: "invalid", reason: "name_taken" });
    for (const code of ["public_domain", "invalid_contact", "responsible_not_member", "contact_exists"]) {
      answer = { status: code === "contact_exists" ? 409 : 400, body: { code, message: "x" } };
      expect(await create()).toEqual({ ok: false, error: "invalid", reason: code });
    }
    answer = { status: 403, body: { code: "forbidden", message: "x" } };
    expect(await create()).toEqual({ ok: false, error: "forbidden" });
    expect(await liveProjectClients.listProjectClients(PROJECT_ID)).toEqual({ ok: false, error: "not_found" });
  });

  it("i responsabili possibili sono i membri effettivi del progetto (full admin compresi, come li dà il server)", async () => {
    const ADMIN = "12121212-1212-4212-8212-121212121212";
    installFakeServer({ "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID, ADMIN] })] } });
    expect(await liveProjectClients.listClientResponsibles(PROJECT_ID)).toEqual([ME_ID, ADMIN]);
    expect(await liveProjectClients.listClientResponsibles("99999999-9999-4999-8999-999999999990")).toEqual([]);
  });
});
