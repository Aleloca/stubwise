import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// La sezione «Clients» delle impostazioni di progetto (fetta 2 di clienti e
// cartelle del Drive, Task 7): elenco, crea, contatti, archivio; in sola
// lettura e senza contatti per chi non gestisce le impostazioni.

const LEAD = "p-laura";
const DEV = "p-marco";

async function open(personId: string) {
  renderRoute("/p/AUD/settings/clients", personId);
  return screen.findByRole("heading", { level: 1, name: "Clients" });
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-aud", "project_lead");
  grantProjectRole(DEV, "prj-aud", "developer");
});
afterEach(() => resetViewerGrants());

describe("Settings → Clients", () => {
  it("un Project Lead vede i clienti coi contatti e la cartella; gli archiviati sotto l'interruttore", async () => {
    await open(LEAD);
    const list = await screen.findByRole("list", { name: "Clients" });
    const acme = within(list).getByRole("listitem", { name: /Acme Srl/ });
    expect(acme).toHaveTextContent("acme.example");
    expect(acme).toHaveTextContent("mario.rossi@acme.example");
    expect(within(acme).getByRole("link", { name: "Open folder" })).toHaveAttribute("href", "#/p/AUD/drive?dir=dfo-aud-cl-acme");
    expect(within(list).queryByRole("listitem", { name: /Borsa Spa/ })).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Show archived" }));
    expect(await within(list).findByRole("listitem", { name: /Borsa Spa/ })).toHaveTextContent("Archived");
  });

  it("crea Acme con un dominio e lo vede in elenco; la cartella nasce sotto «Clienti»", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New client" }));
    const dialog = await screen.findByRole("dialog", { name: "New client" });
    await user.type(within(dialog).getByLabelText("Name"), "Ciano Spa");
    await user.selectOptions(within(dialog).getByLabelText("Contact type"), "domain");
    await user.type(within(dialog).getByLabelText("Contact"), "ciano.it");
    await user.click(within(dialog).getByRole("button", { name: "Add contact" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New client" })).toBeNull());
    const list = await screen.findByRole("list", { name: "Clients" });
    expect(await within(list).findByRole("listitem", { name: /Ciano Spa/ })).toHaveTextContent("ciano.it");
    const client = state.projectClients.find((c) => c.name === "Ciano Spa")!;
    expect(state.driveFolders.find((f) => f.id === client.rootFolderId)?.clientId).toBe(client.id);
  });

  it("gmail.com come dominio spiega perché no", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New client" }));
    const dialog = await screen.findByRole("dialog", { name: "New client" });
    await user.type(within(dialog).getByLabelText("Name"), "Gmail Spa");
    await user.selectOptions(within(dialog).getByLabelText("Contact type"), "domain");
    await user.type(within(dialog).getByLabelText("Contact"), "gmail.com");
    await user.click(within(dialog).getByRole("button", { name: "Add contact" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(
      await within(dialog).findByText(
        "A public email domain doesn't identify a company: it would give this client everyone's mail.",
      ),
    ).toBeInTheDocument();
    expect(state.projectClients.some((c) => c.name === "Gmail Spa")).toBe(false);
  });

  it("un Developer vede la sezione in sola lettura, senza email né domini", async () => {
    await open(DEV);
    const list = await screen.findByRole("list", { name: "Clients" });
    const acme = within(list).getByRole("listitem", { name: /Acme Srl/ });
    expect(acme).not.toHaveTextContent("acme.example");
    expect(screen.queryByRole("button", { name: "New client" })).toBeNull();
    expect(within(acme).queryByRole("button", { name: /Edit/ })).toBeNull();
    expect(screen.getAllByText(/View only|You can read these settings/).length).toBeGreaterThan(0);
  });

  it("archiviare un cliente lo toglie dall'elenco dei vivi", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const list = await screen.findByRole("list", { name: "Clients" });
    const acme = within(list).getByRole("listitem", { name: /Acme Srl/ });
    await user.click(within(acme).getByRole("button", { name: "Archive Acme Srl" }));
    const confirm = await screen.findByRole("dialog", { name: "Archive Acme Srl?" });
    await user.click(within(confirm).getByRole("button", { name: "Archive" }));
    // Acme era l'unico vivo: l'elenco lascia il posto alla frase.
    expect(await screen.findByText("No clients yet.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /Acme Srl/ })).toBeNull();
    expect(state.projectClients.find((c) => c.id === "pcl-aud-acme")!.archivedAt).not.toBeNull();
  });
});
