import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canSeeAdminSection } from "../../../data/adminSections";
import { resetApi, setLatency } from "../../../data/api";
import { state, visibleProjectIds } from "../../../data/store";
import { viewerFor } from "../../../data/viewer";
import { resetReauthForTest } from "../../../layout/useReauth";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6): Amministrazione → OAuth
// apps (creazione col segreto una volta, disattiva, «fai uscire tutti», chi
// vede la voce), Preferenze → Connected apps e la pagina del consenso, nel
// prototipo.

const ROBERTA = "p-roberta";
const LAURA = "p-laura";
const AUD = "prj-aud";
const REDIRECT = "https://app.example.com/callback";

beforeEach(() => {
  setLatency(0);
  resetApi();
  resetReauthForTest();
  clearToasts();
});
afterEach(() => {
  cleanup();
  resetApi();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function confirmItsYou(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
  await user.type(within(dialog).getByLabelText("Code"), "123456");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull());
}

function seedApp(over: { projectIds?: string[]; disabled?: boolean } = {}) {
  state.instance.oauthApps.push({
    id: "oauth-app-prova",
    name: "App di esempio",
    clientId: "stw_oci_prova",
    redirectUris: [REDIRECT],
    projectIds: over.projectIds ?? [AUD],
    rateLimitPerMinute: 600,
    disabledAt: over.disabled ? "2026-12-17T10:00:00.000Z" : null,
    secretRotatedAt: null,
    createdAt: "2026-12-17T10:00:00.000Z",
    createdById: ROBERTA,
    secretId: "segreto-prova",
  });
}

describe("Amministrazione → OAuth apps", () => {
  it("solo chi ha `oauth_apps.manage` vede la voce", () => {
    expect(canSeeAdminSection(viewerFor(ROBERTA), "oauth-apps")).toBe(true);
    expect(canSeeAdminSection(viewerFor(LAURA), "oauth-apps")).toBe(false);
  });

  it("un admin registra un'app: la riconferma, il segreto una volta, poi la riga senza segreto", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/oauth-apps", ROBERTA);
    await screen.findByRole("heading", { level: 1, name: "OAuth apps" });
    await user.click(screen.getByRole("button", { name: "New app" }));
    const dialog = await screen.findByRole("dialog", { name: "New OAuth app" });
    await user.type(within(dialog).getByLabelText("Name"), "Pianificatore");
    await user.type(within(dialog).getByLabelText("Return addresses"), REDIRECT);
    await user.click(within(within(dialog).getByRole("list", { name: "Projects the app can act in" })).getAllByRole("checkbox")[0]!);
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await confirmItsYou(user);
    const secret = await within(dialog).findByTestId("secret-once");
    expect(secret.textContent).toMatch(/stw_ocs_[0-9a-f]{48}/);
    const value = /stw_ocs_[0-9a-f]{48}/.exec(secret.textContent ?? "")![0];
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    const row = within(await screen.findByRole("list", { name: "OAuth apps" })).getByRole("listitem", { name: "Pianificatore" });
    expect(row).toHaveTextContent("0 people connected");
    expect(document.body.textContent).not.toContain(value);
    expect(state.changelog.some((e) => e.kind === "oauth_app.created")).toBe(true);
  });

  it("un indirizzo http fuori da localhost si rifiuta, e niente si crea", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/oauth-apps", ROBERTA);
    await screen.findByRole("heading", { level: 1, name: "OAuth apps" });
    await user.click(screen.getByRole("button", { name: "New app" }));
    const dialog = await screen.findByRole("dialog", { name: "New OAuth app" });
    await user.type(within(dialog).getByLabelText("Name"), "Insicura");
    await user.type(within(dialog).getByLabelText("Return addresses"), "http://app.example.com/cb");
    await user.click(within(within(dialog).getByRole("list", { name: "Projects the app can act in" })).getAllByRole("checkbox")[0]!);
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("must be https");
    expect(state.instance.oauthApps).toHaveLength(0);
  });

  it("disattiva e «fai uscire tutti»: i consensi cadono", async () => {
    seedApp();
    state.instance.oauthGrants.push({ appId: "oauth-app-prova", personId: LAURA, projectIds: [AUD], createdAt: "2026-12-17T10:00:00.000Z", revokedAt: null, lastUsedAt: null });
    const user = userEvent.setup();
    renderRoute("/admin/oauth-apps", ROBERTA);
    const row = within(await screen.findByRole("list", { name: "OAuth apps" })).getByRole("listitem", { name: "App di esempio" });
    expect(row).toHaveTextContent("1 person connected");
    await user.click(within(row).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(state.instance.oauthApps[0]!.disabledAt).not.toBeNull());
    await user.click(within(row).getByRole("button", { name: "Sign everyone out of App di esempio" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign everyone out of App di esempio?" });
    await user.click(within(dialog).getByRole("button", { name: "Sign everyone out" }));
    await confirmItsYou(user);
    await waitFor(() => expect(state.instance.oauthGrants[0]!.revokedAt).not.toBeNull());
  });
});

describe("Preferenze → Connected apps", () => {
  it("la persona vede le sue app coi progetti, e le scollega", async () => {
    seedApp();
    state.instance.oauthGrants.push({ appId: "oauth-app-prova", personId: ROBERTA, projectIds: [AUD], createdAt: "2026-12-17T10:00:00.000Z", revokedAt: null, lastUsedAt: null });
    const user = userEvent.setup();
    renderRoute("/preferences/connected-apps", ROBERTA);
    const row = within(await screen.findByRole("list", { name: "Connected apps" })).getByRole("listitem", { name: "App di esempio" });
    expect(row).toHaveTextContent(state.projects.find((p) => p.id === AUD)!.name);
    await user.click(within(row).getByRole("button", { name: "Disconnect App di esempio" }));
    await user.click(within(row).getByRole("button", { name: /Disconnect now/ }));
    await waitFor(() => expect(state.instance.oauthGrants[0]!.revokedAt).not.toBeNull());
    expect(await screen.findByText("No app is connected to your account.")).toBeInTheDocument();
  });
});

describe("la pagina del consenso", () => {
  const link = (over: Record<string, string> = {}) =>
    `/oauth/authorize?${new URLSearchParams({
      client_id: "stw_oci_prova",
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      state: "stato",
      ...over,
    }).toString()}`;

  it("parametri sbagliati, client ignoto, indirizzo non registrato: niente rimando", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    seedApp();
    renderRoute(link({ code_challenge_method: "plain" }), ROBERTA);
    expect(await screen.findByRole("heading", { name: "This sign-in link isn't valid" })).toBeInTheDocument();
    cleanup();
    renderRoute(link({ redirect_uri: "https://altro.example.com/cb" }), ROBERTA);
    expect(await screen.findByText("This app isn't registered to go back to that address.")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("il primo consenso: solo i progetti che si vedono, la riconferma, poi il ritorno col codice e lo state", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const hidden = state.projects.find((p) => !visibleProjectIds(LAURA).has(p.id))!;
    seedApp({ projectIds: [AUD, hidden.id] });
    const user = userEvent.setup();
    renderRoute(link(), LAURA);
    expect(await screen.findByRole("heading", { name: "App di esempio wants to act as you" })).toBeInTheDocument();
    const projects = screen.getByRole("list", { name: "In these projects:" });
    expect(projects).toHaveTextContent(state.projects.find((p) => p.id === AUD)!.name);
    expect(projects).not.toHaveTextContent(hidden.name);
    await user.click(screen.getByRole("button", { name: "Allow" }));
    await confirmItsYou(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const url = new URL(assign.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect(url.searchParams.get("state")).toBe("stato");
    expect(url.searchParams.get("code")).toMatch(/^stw_occ_/);
    expect(state.instance.oauthGrants).toMatchObject([{ personId: LAURA, projectIds: [AUD] }]);
  });

  it("un consenso già dato torna subito all'app, senza schermata né riconferma", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    seedApp();
    state.instance.oauthGrants.push({ appId: "oauth-app-prova", personId: LAURA, projectIds: [AUD], createdAt: "2026-12-17T10:00:00.000Z", revokedAt: null, lastUsedAt: null });
    renderRoute(link(), LAURA);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("«Cancel» torna all'app con `access_denied`", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    seedApp();
    const user = userEvent.setup();
    renderRoute(link(), LAURA);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(new URL(assign.mock.calls[0]![0] as string).searchParams.get("error")).toBe("access_denied");
    expect(state.instance.oauthGrants).toHaveLength(0);
  });
});

describe("la pagina del consenso: review della #226 (rilievi 6, 7, 9, 10, 11, 12)", () => {
  const raw = (state: string) =>
    `/oauth/authorize?client_id=stw_oci_prova&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code&code_challenge=${"a".repeat(43)}&code_challenge_method=S256&state=${encodeURIComponent(state)}`;
  const consented = () =>
    state.instance.oauthGrants.push({ appId: "oauth-app-prova", personId: LAURA, projectIds: [AUD], createdAt: "2026-12-17T10:00:00.000Z", revokedAt: null, lastUsedAt: null });

  for (const value of ["1734451200", '"abc"', "true", "null"]) {
    it(`lo state ${value} torna all'app così com'è, e una volta sola`, async () => {
      const assign = vi.fn();
      vi.stubGlobal("location", { ...window.location, assign });
      seedApp();
      consented();
      renderRoute(raw(value), LAURA);
      await waitFor(() => expect(assign).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 50));
      expect(assign).toHaveBeenCalledTimes(1);
      expect(new URL(assign.mock.calls[0]![0] as string).searchParams.get("state")).toBe(value);
    });
  }

  it("la query prima del frammento (`/?…#/oauth/authorize`) vale come quella della rotta", async () => {
    const assign = vi.fn();
    const query = raw("prima-del-frammento").split("?")[1]!;
    vi.stubGlobal("location", { ...window.location, search: `?${query}`, assign });
    seedApp();
    consented();
    renderRoute("/oauth/authorize", LAURA);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(new URL(assign.mock.calls[0]![0] as string).searchParams.get("state")).toBe("prima-del-frammento");
  });

  it("un rimando che il browser rifiuta mostra un errore, non «Going back to the app…»", async () => {
    const assign = vi.fn(() => {
      throw new Error("bloccato");
    });
    vi.stubGlobal("location", { ...window.location, assign });
    seedApp();
    consented();
    renderRoute(raw("s"), LAURA);
    expect(await screen.findByRole("heading", { name: "Stubwise didn't answer" })).toBeInTheDocument();
  });

  it("nel desktop impacchettato la rotta del consenso non c'è; nel browser e nel prototipo sì", async () => {
    const hasConsent = async () => {
      vi.resetModules();
      const { createAppRouter } = await import("../../../router");
      const router = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
      return Object.values(router.routesById).some((r) => (r as { fullPath?: string }).fullPath === "/oauth/authorize");
    };
    try {
      vi.stubEnv("VITE_STUBWISE_BUILD", "app");
      vi.stubEnv("VITE_STUBWISE_TARGET", "electron");
      expect(await hasConsent()).toBe(false);
      vi.stubEnv("VITE_STUBWISE_TARGET", "web");
      expect(await hasConsent()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("il dialogo dell'admin modifica il tetto delle richieste", async () => {
    seedApp();
    const user = userEvent.setup();
    renderRoute("/admin/oauth-apps", ROBERTA);
    const row = within(await screen.findByRole("list", { name: "OAuth apps" })).getByRole("listitem", { name: "App di esempio" });
    await user.click(within(row).getByRole("button", { name: "Edit App di esempio" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit App di esempio" });
    const rate = within(dialog).getByLabelText("Requests a minute");
    await user.clear(rate);
    await user.type(rate, "120");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await confirmItsYou(user);
    await waitFor(() => expect(state.instance.oauthApps[0]!.rateLimitPerMinute).toBe(120));
  });
});

