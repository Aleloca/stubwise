import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { canSeeAdminSection } from "../../../data/adminSections";
import { recordChange } from "../../../data/changelog/index";
import { state } from "../../../data/store";
import { grantProjectRole, viewerFor } from "../../../data/viewer";
import { resetReauthForTest } from "../../../layout/useReauth";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";

// Amministrazione → API keys (API pubbliche, fetta 1, Task 9): l'elenco, la
// creazione col segreto mostrato una volta, la sola lettura, la revoca, chi
// vede la voce, il nome della chiave nel registro.

const ROBERTA = "p-roberta";
const LAURA = "p-laura";

beforeEach(() => {
  setLatency(0);
  resetApi();
  resetReauthForTest();
  clearToasts();
});
afterEach(() => {
  cleanup();
  resetApi();
});

const heading = () => screen.findByRole("heading", { level: 1, name: "API keys" });
const list = () => screen.findByRole("list", { name: "API keys" });

async function confirmItsYou(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
  await user.type(within(dialog).getByLabelText("Code"), "123456");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull());
}

describe("Amministrazione → API keys", () => {
  it("un admin crea una chiave su tutti i progetti: il segreto una volta, poi la riga senza segreto", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    await heading();
    await user.click(screen.getByRole("button", { name: "New API key" }));
    const dialog = await screen.findByRole("dialog", { name: "New API key" });
    await user.type(within(dialog).getByLabelText("Name"), "Data warehouse");
    await user.click(within(dialog).getByRole("radio", { name: /All projects/ }));
    await user.selectOptions(within(dialog).getByLabelText("Project role"), "role-viewer");
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    await confirmItsYou(user);
    const secret = await within(dialog).findByTestId("secret-once");
    const token = state.instance.apiKeys.find((k) => k.name === "Data warehouse")!;
    expect(token).toBeDefined();
    expect(secret.textContent).toMatch(/stw_key_[0-9a-f]{48}/);
    // Un avviso solo, quello di SecretOnce (come il resto dell'app).
    expect(within(dialog).getByText(/It's shown only this time/)).toBeInTheDocument();
    const value = /stw_key_[0-9a-f]{48}/.exec(secret.textContent ?? "")![0];
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New API key" })).toBeNull());
    const row = within(await list()).getByRole("listitem", { name: /Data warehouse/ });
    expect(row).toHaveTextContent("All projects");
    expect(document.body.textContent).not.toContain(value);
  });

  it("senza toccare il menu il ruolo di progetto è il Viewer dei ruoli CARICATI, anche con id UUID (review della #195)", async () => {
    // Come nella build «app»: i ruoli hanno id UUID, non quelli del seme
    // (`role-viewer`), e il Viewer non è il primo ruolo di progetto.
    const uuidOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const remap = new Map(state.access.roles.filter((r) => r.scope === "project").map((r, i) => [r.id, uuidOf(i + 1)]));
    const viewer = state.access.roles.find((r) => r.key === "viewer")!;
    state.access.roles = [...state.access.roles.filter((r) => r !== viewer), viewer].map((r) => ({ ...r, id: remap.get(r.id) ?? r.id }));
    for (const list of [state.access.memberships, state.access.workspaceMembers, state.access.formerMemberships] as { roleId: string }[][])
      for (const m of list) m.roleId = remap.get(m.roleId) ?? m.roleId;
    for (const k of state.instance.apiKeys) k.projectRoleId = remap.get(k.projectRoleId) ?? k.projectRoleId;
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    await heading();
    await user.click(screen.getByRole("button", { name: "New API key" }));
    const dialog = await screen.findByRole("dialog", { name: "New API key" });
    await user.type(within(dialog).getByLabelText("Name"), "Report settimanale");
    await user.click(within(dialog).getByRole("radio", { name: /All projects/ }));
    await waitFor(() => expect(within(dialog).getByLabelText("Project role")).toHaveValue(remap.get(viewer.id)));
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    await confirmItsYou(user);
    await within(dialog).findByTestId("secret-once");
    expect(state.instance.apiKeys.find((k) => k.name === "Report settimanale")!.projectRoleId).toBe(remap.get(viewer.id));
  });

  it("modificando solo il nome una chiave col ruolo eliminato non riceve un ruolo (review della #195)", async () => {
    const key = state.instance.apiKeys.find((k) => k.id === "key-seed-acme")!;
    key.projectRoleId = "role-eliminato";
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    await heading();
    await user.click(within(await list()).getByRole("button", { name: "Edit Dashboard Acme" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Dashboard Acme" });
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), "Dashboard Acme 2");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(key.name).toBe("Dashboard Acme 2"));
    expect(key.projectRoleId).toBe("role-eliminato");
  });

  it("finché i ruoli non sono caricati «Create key» è spento", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    await heading();
    setLatency(60_000);
    await user.click(screen.getByRole("button", { name: "New API key" }));
    const dialog = await screen.findByRole("dialog", { name: "New API key" });
    expect(within(dialog).getByRole("button", { name: "Create key" })).toBeDisabled();
  });

  it("una chiave su due progetti, di cui uno non gestito: riga in sola lettura, nessun bottone", async () => {
    grantProjectRole(LAURA, "prj-aud", "project_lead");
    const other = state.projects.find((p) => !p.archived && !p.memberIds.includes(LAURA))!;
    state.instance.apiKeys.push({
      ...state.instance.apiKeys.find((k) => k.id === "key-seed-acme")!,
      id: "key-two",
      name: "Due progetti",
      serviceUserId: "p-key-two",
      projectIds: ["prj-aud", other.id],
    });
    renderRoute("/p/AUD/settings/api-keys", LAURA);
    await heading();
    const row = within(await list()).getByRole("listitem", { name: /Due progetti/ });
    expect(row).toHaveTextContent("View only");
    expect(row).toHaveTextContent("+1 you can't see");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("una revocata il cui ruolo di progetto è stato eliminato dice «Deleted role»", async () => {
    // Una revocata non blocca l'eliminazione del ruolo (review della #194): il server manda projectRole null.
    state.instance.apiKeys.find((k) => k.id === "key-seed-import")!.projectRoleId = "role-gone";
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    await list();
    await user.click(screen.getByRole("switch", { name: "Show revoked" }));
    const row = await within(await list()).findByRole("listitem", { name: /Vecchio import/ });
    expect(row).toHaveTextContent("Project role: Deleted role");
  });

  it("revocare chiede conferma e la riga sparisce dall'elenco attivo", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/api-keys", ROBERTA);
    const row = within(await list()).getByRole("listitem", { name: /Dashboard Acme/ });
    await user.click(within(row).getByRole("button", { name: "Revoke Dashboard Acme" }));
    const confirm = await screen.findByRole("dialog", { name: "Revoke Dashboard Acme?" });
    await user.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByRole("listitem", { name: /Dashboard Acme/ })).toBeNull());
    expect(state.instance.apiKeys.find((k) => k.id === "key-seed-acme")!.revokedAt).not.toBeNull();
    await user.click(screen.getByRole("switch", { name: "Show revoked" }));
    expect(await within(await list()).findByRole("listitem", { name: /Dashboard Acme/ })).toHaveTextContent("Revoked");
  });

  it("chi non ha api_keys.manage non vede la voce dell'Amministrazione", async () => {
    grantProjectRole(LAURA, "prj-aud", "project_lead");
    expect(canSeeAdminSection(viewerFor(LAURA), "api-keys")).toBe(false);
    expect(canSeeAdminSection(viewerFor(ROBERTA), "api-keys")).toBe(true);
    renderRoute("/admin/api-keys", LAURA);
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });

  it("nel registro una voce scritta con la chiave dice «Key Dashboard Acme»", async () => {
    recordChange({
      kind: "api_key.updated",
      actorId: "p-key-acme",
      projectId: null,
      object: { type: "api_key", id: "key-seed-report", label: "Report direzione" },
      params: {},
    });
    renderRoute("/admin/changelog", ROBERTA);
    expect(await screen.findByText(/Key Dashboard Acme/)).toBeInTheDocument();
  });
});
