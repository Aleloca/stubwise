import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";
import { renderWithData } from "../../test/renderWithData";
import { ClientDialog } from "./ClientDialog";

// La sezione «Clients» delle impostazioni di progetto (fetta 2 di clienti e
// cartelle del Drive, Task 7): elenco, crea, contatti, archivio; in sola
// lettura e senza contatti per chi non gestisce le impostazioni.

const LEAD = "p-laura";
const DEV = "p-marco";

async function open(personId: string) {
  renderRoute("/p/AUD/settings/clients", personId);
  return screen.findByRole("heading", { level: 1, name: "Companies" });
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
    const list = await screen.findByRole("list", { name: "Companies" });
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
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    await user.type(within(dialog).getByLabelText("Name"), "Ciano Spa");
    await user.selectOptions(within(dialog).getByLabelText("Contact type"), "domain");
    await user.type(within(dialog).getByLabelText("Contact"), "ciano.it");
    await user.click(within(dialog).getByRole("button", { name: "Add contact" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New company" })).toBeNull());
    const list = await screen.findByRole("list", { name: "Companies" });
    expect(await within(list).findByRole("listitem", { name: /Ciano Spa/ })).toHaveTextContent("ciano.it");
    const client = state.projectClients.find((c) => c.name === "Ciano Spa")!;
    expect(state.driveFolders.find((f) => f.id === client.rootFolderId)?.clientId).toBe(client.id);
  });

  it("gmail.com come dominio spiega perché no", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    await user.type(within(dialog).getByLabelText("Name"), "Gmail Spa");
    await user.selectOptions(within(dialog).getByLabelText("Contact type"), "domain");
    await user.type(within(dialog).getByLabelText("Contact"), "gmail.com");
    await user.click(within(dialog).getByRole("button", { name: "Add contact" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(
      await within(dialog).findByText(
        "A public email domain doesn't identify a company: it would give this company everyone's mail.",
      ),
    ).toBeInTheDocument();
    expect(state.projectClients.some((c) => c.name === "Gmail Spa")).toBe(false);
  });

  it("un Developer vede la sezione in sola lettura, senza email né domini", async () => {
    await open(DEV);
    const list = await screen.findByRole("list", { name: "Companies" });
    const acme = within(list).getByRole("listitem", { name: /Acme Srl/ });
    expect(acme).not.toHaveTextContent("acme.example");
    expect(screen.queryByRole("button", { name: "New company" })).toBeNull();
    expect(within(acme).queryByRole("button", { name: /Edit/ })).toBeNull();
    expect(screen.getAllByText(/View only|You can read these settings/).length).toBeGreaterThan(0);
  });

  it("archiviare un cliente lo toglie dall'elenco dei vivi", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const list = await screen.findByRole("list", { name: "Companies" });
    const acme = within(list).getByRole("listitem", { name: /Acme Srl/ });
    await user.click(within(acme).getByRole("button", { name: "Archive Acme Srl" }));
    const confirm = await screen.findByRole("dialog", { name: "Archive Acme Srl?" });
    await user.click(within(confirm).getByRole("button", { name: "Archive" }));
    // Acme era l'unico vivo: l'elenco lascia il posto alla frase.
    expect(await screen.findByText("No companies yet.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /Acme Srl/ })).toBeNull();
    expect(state.projectClients.find((c) => c.id === "pcl-aud-acme")!.archivedAt).not.toBeNull();
  });

  it("un responsabile che ha lasciato il progetto: la select lo dice, e rinominare non lo rimanda (review della #193)", async () => {
    const acme = state.projectClients.find((c) => c.id === "pcl-aud-acme")!;
    expect(state.projectsById.get("prj-aud")!.memberIds).not.toContain("p-sara");
    acme.responsibleUserId = "p-sara";
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "Edit Acme Srl" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Acme Srl" });
    const select = within(dialog).getByLabelText("Responsible") as HTMLSelectElement;
    expect(select.selectedOptions[0]!.textContent).toMatch(/\(not a member\)$/);
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Acme Group");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit Acme Srl" })).toBeNull());
    expect(acme.name).toBe("Acme Group");
    expect(acme.responsibleUserId).toBe("p-sara");
  });

  it("i full admin fra i responsabili possibili, anche se non membri espliciti (il server li accetta)", async () => {
    expect(state.projectsById.get("prj-aud")!.memberIds).not.toContain("p-roberta");
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    const options = [...(within(dialog).getByLabelText("Responsible") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toContain("p-roberta");
  });

  it("il dialogo manda il responsabile solo se cambia (il corpo della PATCH)", async () => {
    const onUpdate = vi.fn(async () => ({ ok: true as const }));
    const client = {
      id: "c1",
      projectId: "prj-aud",
      name: "Acme Srl",
      responsibleUserId: "p-sara",
      rootFolderId: "f1",
      roles: ["client" as const],
      archivedAt: null,
      createdAt: "2026-12-01T09:00:00Z",
      contacts: [],
    };
    renderWithData(
      <ClientDialog
        client={client}
        members={[]}
        personName={() => "Sara Gallo"}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onAddContact={vi.fn()}
        onRemoveContact={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog", { name: "Edit Acme Srl" });
    await user.type(within(dialog).getByLabelText("Name"), " X");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ name: "Acme Srl X" }));
  });
});

// Sviluppo prodotti, fetta 3 (15 dic 2026): le aziende coi ruoli, e un dialogo che non resta bloccato.
describe("Settings → Companies: i ruoli (Sviluppo prodotti, fetta 3)", () => {
  it("crea un fornitore e partner: i ruoli nell'elenco, la cartella sotto «Fornitori»", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    await user.type(within(dialog).getByLabelText("Name"), "Vetro Spa");
    // Di partenza è cliente: si toglie, e si scelgono fornitore e partner.
    await user.click(within(dialog).getByRole("checkbox", { name: "Client" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Partner" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Supplier" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New company" })).toBeNull());
    const list = await screen.findByRole("list", { name: "Companies" });
    expect(await within(list).findByRole("listitem", { name: /Vetro Spa/ })).toHaveTextContent("Supplier · Partner");
    const company = state.projectClients.find((c) => c.name === "Vetro Spa")!;
    const folder = state.driveFolders.find((f) => f.id === company.rootFolderId)!;
    expect(state.driveFolders.find((f) => f.id === folder.parentId)!.name).toBe("Fornitori");
  });

  it("senza ruoli non si crea: lo dice, e nulla è scritto", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    await user.type(within(dialog).getByLabelText("Name"), "Nessun ruolo");
    await user.click(within(dialog).getByRole("checkbox", { name: "Client" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Pick at least one role.");
    expect(state.projectClients.some((c) => c.name === "Nessun ruolo")).toBe(false);
  });

  it("rimando della 1a: con la rete giù il dialogo non resta bloccato, lo dice e si può riprovare", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({ ok: true });
    const onClose = vi.fn();
    renderWithData(
      <ClientDialog members={[]} personName={() => ""} onCreate={onCreate} onUpdate={vi.fn()} onAddContact={vi.fn()} onRemoveContact={vi.fn()} onClose={onClose} />,
    );
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog", { name: "New company" });
    await user.type(within(dialog).getByLabelText("Name"), "Rete");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't do that. Try again.");
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Rete", roles: ["client"] }));
  });

  it("review della #221, D8: aggiungere un contatto con la rete giù lo dice, e il dialogo resta usabile", async () => {
    const onAddContact = vi.fn().mockRejectedValueOnce(new Error("network"));
    const client = { id: "c1", projectId: "prj-aud", name: "Acme Srl", responsibleUserId: null, rootFolderId: "f1", roles: ["client" as const], archivedAt: null, createdAt: "2026-12-01T09:00:00Z", contacts: [] };
    renderWithData(
      <ClientDialog client={client} members={[]} personName={() => ""} onCreate={vi.fn()} onUpdate={vi.fn()} onAddContact={onAddContact} onRemoveContact={vi.fn()} onClose={vi.fn()} />,
    );
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog", { name: "Edit Acme Srl" });
    await user.type(within(dialog).getByLabelText("Contact"), "anna@acme.it");
    await user.click(within(dialog).getByRole("button", { name: "Add contact" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't do that. Try again.");
  });
});
