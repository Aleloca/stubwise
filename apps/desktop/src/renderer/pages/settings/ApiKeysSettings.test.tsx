import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { markReauthenticated } from "../../data/auth/reauth";
import { grantProjectPermission, grantProjectRole } from "../../data/viewer";
import { resetReauthForTest } from "../../layout/useReauth";
import { renderRoute } from "../../test/renderRoute";

// Progetto → Settings → API keys (API pubbliche, fetta 1, Task 9): le chiavi
// del progetto e quelle su «tutti»; chi gestisce le impostazioni crea una
// chiave col progetto già scelto, senza «tutti» né ruolo d'istanza.

const LAURA = "p-laura";
const MARCO = "p-marco";

beforeEach(() => {
  setLatency(0);
  resetApi();
  resetReauthForTest();
  grantProjectRole(LAURA, "prj-aud", "project_lead");
  grantProjectRole(MARCO, "prj-aud", "developer");
});
afterEach(() => {
  cleanup();
  resetApi();
});

describe("Progetto → Settings → API keys", () => {
  it("un Project Lead crea dalla sezione del progetto: il perimetro è il progetto", async () => {
    const user = userEvent.setup();
    renderRoute("/p/AUD/settings/api-keys", LAURA);
    await screen.findByRole("heading", { level: 1, name: "API keys" });
    const list = await screen.findByRole("list", { name: "API keys" });
    expect(within(list).getByRole("listitem", { name: /Dashboard Acme/ })).toBeInTheDocument();
    expect(within(list).getByRole("listitem", { name: /Report direzione/ })).toHaveTextContent("All projects");
    await user.click(screen.getByRole("button", { name: "New API key" }));
    const dialog = await screen.findByRole("dialog", { name: "New API key" });
    expect(within(dialog).queryByRole("radio", { name: /All projects/ })).toBeNull();
    expect(within(dialog).queryByLabelText("Instance role")).toBeNull();
    expect(dialog).toHaveTextContent("AUD");
    await user.type(within(dialog).getByLabelText("Name"), "Report cliente");
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    const confirm = await screen.findByRole("dialog", { name: "Confirm it's you" });
    await user.type(within(confirm).getByLabelText("Code"), "123456");
    await within(dialog).findByTestId("secret-once");
    const key = state.instance.apiKeys.find((k) => k.name === "Report cliente")!;
    expect(key).toMatchObject({ allProjects: false, projectIds: ["prj-aud"], instanceRoleId: null });
  });

  it("un Developer che gestisce le impostazioni e chiede il Project Lead: l'errore nomina ciò che gli manca", async () => {
    const user = userEvent.setup();
    grantProjectPermission(MARCO, "prj-aud", "project.settings.manage");
    markReauthenticated(MARCO);
    renderRoute("/p/AUD/settings/api-keys", MARCO);
    await screen.findByRole("heading", { level: 1, name: "API keys" });
    await user.click(await screen.findByRole("button", { name: "New API key" }));
    const dialog = await screen.findByRole("dialog", { name: "New API key" });
    await user.type(within(dialog).getByLabelText("Name"), "Troppo");
    await user.selectOptions(within(dialog).getByLabelText("Project role"), "role-project_lead");
    const before = state.instance.apiKeys.length;
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/The role gives permissions you don't have here: .+/);
    expect(state.instance.apiKeys.length).toBe(before);
  });

  it("un Developer non vede la sezione: l'indirizzo porta alla prima che vede, e la voce non c'è", async () => {
    const router = renderRoute("/p/AUD/settings/api-keys", MARCO);
    await screen.findByRole("heading", { level: 1, name: "General" });
    expect(router.state.location.pathname).toBe("/p/AUD/settings/general");
    expect(screen.queryByRole("link", { name: "API keys" })).toBeNull();
  });
});
