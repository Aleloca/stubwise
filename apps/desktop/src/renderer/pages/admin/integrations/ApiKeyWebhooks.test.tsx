import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { state, visibleProjectIds } from "../../../data/store";
import { grantProjectRole } from "../../../data/viewer";
import { resetReauthForTest } from "../../../layout/useReauth";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";

// I webhook delle chiavi nella UI (API pubbliche, fetta 3, Task 10): la
// sezione nella pagina della chiave (Amministrazione e Progetto → Settings),
// la pagina del webhook, il segreto una volta, lo storico delle consegne.

const ROBERTA = "p-roberta";
const LAURA = "p-laura";
const ACME = "key-seed-acme";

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

async function confirmItsYou(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
  await user.type(within(dialog).getByLabelText("Code"), "123456");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull());
}

const section = () => screen.findByRole("region", { name: "Webhooks" });

describe("i webhook di una chiave", () => {
  it("crea un webhook: chiede la riconferma, mostra il segreto una volta, poi solo «Secret set on …»", async () => {
    const user = userEvent.setup();
    renderRoute(`/admin/api-keys/${ACME}`, ROBERTA);
    await screen.findByRole("heading", { level: 1, name: "Dashboard Acme" });
    await user.click(within(await section()).getByRole("button", { name: "New webhook" }));
    const dialog = await screen.findByRole("dialog", { name: "New webhook" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Data lake");
    await user.type(within(dialog).getByRole("textbox", { name: "URL" }), "https://lake.example.com/in");
    await user.click(within(dialog).getByRole("checkbox", { name: "task.created" }));
    await user.click(within(dialog).getByRole("button", { name: "Create webhook" }));
    await confirmItsYou(user);
    const secret = await within(dialog).findByTestId("secret-once");
    const value = /whsec_[A-Za-z0-9_-]{43}/.exec(secret.textContent ?? "")![0];
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New webhook" })).toBeNull());
    const created = state.instance.apiKeyWebhooks.find((w) => w.name === "Data lake")!;
    await user.click(within(await section()).getByRole("link", { name: "Data lake" }));
    await screen.findByRole("heading", { level: 1, name: "Data lake" });
    expect(screen.getByText(/^Secret set on/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(value);
    expect(created.events).toEqual(["task.created"]);
  });

  it("un URL http:// dice perché, e non nasce nulla", async () => {
    const user = userEvent.setup();
    renderRoute(`/admin/api-keys/${ACME}`, ROBERTA);
    await user.click(within(await section()).getByRole("button", { name: "New webhook" }));
    const dialog = await screen.findByRole("dialog", { name: "New webhook" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Insicuro");
    await user.type(within(dialog).getByRole("textbox", { name: "URL" }), "http://lake.example.com/in");
    await user.click(within(dialog).getByRole("checkbox", { name: "task.created" }));
    const before = state.instance.apiKeyWebhooks.length;
    await user.click(within(dialog).getByRole("button", { name: "Create webhook" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The address must start with https:// and use port 443.");
    expect(state.instance.apiKeyWebhooks.length).toBe(before);
  });

  it("un webhook spento dopo 24 ore di errori mostra «Turn back on», e riaccenderlo lo accende", async () => {
    const user = userEvent.setup();
    renderRoute(`/admin/api-keys/${ACME}/webhooks/kwh-seed-acme-releases`, ROBERTA);
    await screen.findByRole("heading", { level: 1, name: "Rilasci al canale" });
    expect(screen.getByText("Turned off after 24 hours of errors.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Turn back on" }));
    await waitFor(() => expect(state.instance.apiKeyWebhooks.find((w) => w.id === "kwh-seed-acme-releases")!.enabled).toBe(true));
    expect(state.instance.apiKeyWebhooks.find((w) => w.id === "kwh-seed-acme-releases")!.consecutiveFailures).toBe(0);
    await waitFor(() => expect(screen.queryByText("Turned off after 24 hours of errors.")).toBeNull());
  });

  it("«Resend» su una consegna fallita aggiunge una riga in attesa", async () => {
    const user = userEvent.setup();
    renderRoute(`/admin/api-keys/${ACME}/webhooks/kwh-seed-acme-tasks`, ROBERTA);
    const history = await screen.findByRole("list", { name: "Deliveries" });
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
    const failed = within(history).getAllByRole("listitem").find((li) => li.textContent?.includes("Failed"))!;
    await user.click(within(failed).getByRole("button", { name: "Resend" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Deliveries" })).getAllByRole("listitem")).toHaveLength(3));
    expect(within(screen.getByRole("list", { name: "Deliveries" })).getAllByRole("listitem")[0]).toHaveTextContent("Pending");
  });

  it("chi gestisce un solo progetto di una chiave su due non vede la sezione", async () => {
    grantProjectRole(LAURA, "prj-aud", "project_lead");
    const other = state.projects.find((p) => !p.archived && !visibleProjectIds(LAURA).has(p.id))!;
    state.instance.apiKeys.find((k) => k.id === ACME)!.projectIds.push(other.id);
    renderRoute(`/p/AUD/settings/api-keys/${ACME}`, LAURA);
    await screen.findByRole("heading", { level: 1, name: "Dashboard Acme" });
    expect(screen.getByText("View only")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Webhooks" })).toBeNull();
  });

  it("un Project Lead della chiave la apre dalla sezione del progetto e ne vede i webhook", async () => {
    grantProjectRole(LAURA, "prj-aud", "project_lead");
    const user = userEvent.setup();
    renderRoute("/p/AUD/settings/api-keys", LAURA);
    const list = await screen.findByRole("list", { name: "API keys" });
    await user.click(within(within(list).getByRole("listitem", { name: /Dashboard Acme/ })).getByRole("link", { name: "Dashboard Acme" }));
    await screen.findByRole("heading", { level: 1, name: "Dashboard Acme" });
    expect(within(await section()).getByRole("link", { name: "Task alla dashboard" })).toBeInTheDocument();
  });
});

describe("il link della card «webhook spento»: #/api-keys/<chiave>/webhooks/<webhook>", () => {
  // La radice la sceglie l'app a lettura, coi permessi di chi apre (fetta 3, card api_key.webhook_disabled).
  const LINK = `/api-keys/${ACME}/webhooks/kwh-seed-acme-releases`;

  it("con api_keys.manage porta all'Amministrazione", async () => {
    const router = renderRoute(LINK, ROBERTA);
    await screen.findByRole("heading", { level: 1, name: "Rilasci al canale" });
    expect(router.state.location.pathname).toBe(`/admin/api-keys/${ACME}/webhooks/kwh-seed-acme-releases`);
  });

  it("senza, al primo progetto della chiave di cui gestisce le impostazioni", async () => {
    grantProjectRole(LAURA, "prj-aud", "project_lead");
    const router = renderRoute(LINK, LAURA);
    await screen.findByRole("heading", { level: 1, name: "Rilasci al canale" });
    expect(router.state.location.pathname).toBe(`/p/AUD/settings/api-keys/${ACME}/webhooks/kwh-seed-acme-releases`);
  });

  it("chi non gestisce nessun progetto della chiave: la pagina d'errore", async () => {
    grantProjectRole("p-marco", "prj-aud", "developer");
    renderRoute(LINK, "p-marco");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });
});
