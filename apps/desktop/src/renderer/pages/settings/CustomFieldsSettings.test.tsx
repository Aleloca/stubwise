import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";
import { renderWithData } from "../../test/renderWithData";
import { FieldDialog, GroupDialog } from "./CustomFieldsSettings";

// La sezione «Fields» delle impostazioni di progetto (Sviluppo prodotti, fetta 1b, Task 6):
// gruppi per bersaglio coi loro campi; aggiungi, modifica, riordina,
// archivia; in sola lettura per chi non gestisce le impostazioni.

const LEAD = "p-laura";
const DEV = "p-marco";

async function open(personId: string) {
  renderRoute("/p/MKX/settings/fields", personId);
  await screen.findByRole("heading", { level: 1, name: "Fields" });
  return screen.findByRole("region", { name: "Milestones" });
}
const labels = (group: HTMLElement) => within(within(group).getByRole("list")).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
  grantProjectRole(DEV, "prj-mkx", "developer");
});
afterEach(() => resetViewerGrants());

describe("Settings → Fields", () => {
  it("i gruppi per bersaglio: Milestones, poi un blocco per tipo; i campi con chiave e tipo; l'archiviato sotto l'interruttore", async () => {
    const milestones = await open(LEAD);
    const campaign = within(milestones).getByRole("group", { name: "Campaign" });
    expect(labels(campaign)).toEqual(["Owner", "Launch date", "Approver", "Print supplier"]);
    expect(within(campaign).getByRole("listitem", { name: "Owner" })).toHaveTextContent("owner · Text");
    // Sviluppo prodotti, fetta 1e: una persona, e una tabella con le sue colonne.
    expect(within(campaign).getByRole("listitem", { name: "Approver" })).toHaveTextContent("approver · Person");
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    expect(within(brief).getByRole("listitem", { name: "Main channel" })).toHaveTextContent("Social, Print");
    expect(within(brief).getByRole("listitem", { name: "Competitors" })).toHaveTextContent("competitors · Table · Name, Price, Link, Rating");
    expect(within(brief).queryByRole("listitem", { name: "Notes" })).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Show archived" }));
    // Con gli archiviati la lettura è un'altra: il gruppo si ridisegna, si rilegge.
    const notes = await waitFor(() => within(within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" })).getByRole("listitem", { name: "Notes" }));
    expect(notes).toHaveTextContent("archived");
    // Un tipo vivo senza gruppi ha il suo blocco, per aggiungerne.
    expect(within(screen.getByRole("region", { name: "Creative" })).getByText("No groups yet.")).toBeInTheDocument();
  });

  it("aggiunge un gruppo a un tipo e un campo con la chiave proposta; poi lo sposta e lo archivia", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const creative = screen.getByRole("region", { name: "Creative" });
    await user.click(within(creative).getByRole("button", { name: "New group for Creative" }));
    let dialog = await screen.findByRole("dialog", { name: "New group of fields" });
    await user.type(within(dialog).getByLabelText("Name"), "Assets");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    const assets = await within(creative).findByRole("group", { name: "Assets" });
    await user.click(within(assets).getByRole("button", { name: "New field in Assets" }));
    dialog = await screen.findByRole("dialog", { name: "New field" });
    await user.type(within(dialog).getByLabelText("Label"), "Hero photo (link)");
    expect(within(dialog).getByLabelText("Key")).toHaveValue("hero_photo_link");
    await user.selectOptions(within(dialog).getByLabelText("Type"), "link");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(labels(assets)).toEqual(["Hero photo (link)"]));
    expect(state.customFields.find((f) => f.key === "hero_photo_link")).toMatchObject({ type: "link" });
    await user.click(within(assets).getByRole("button", { name: "New field in Assets" }));
    dialog = await screen.findByRole("dialog", { name: "New field" });
    await user.type(within(dialog).getByLabelText("Label"), "Format");
    await user.selectOptions(within(dialog).getByLabelText("Type"), "choice");
    await user.click(within(dialog).getByRole("button", { name: "Add option" }));
    await user.type(within(dialog).getByLabelText("Option 1"), "Square");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(labels(assets)).toEqual(["Hero photo (link)", "Format"]));
    await user.click(within(assets).getByRole("button", { name: "Move Format up" }));
    await waitFor(() => expect(labels(assets)).toEqual(["Format", "Hero photo (link)"]));
    await user.click(within(assets).getByRole("button", { name: "Archive Format" }));
    const confirm = await screen.findByRole("dialog", { name: "Archive Format?" });
    await user.click(within(confirm).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(labels(assets)).toEqual(["Hero photo (link)"]));
  });

  it("Sviluppo prodotti, fetta 3: un campo «azienda» limitato ai partner; il ruolo si cambia dopo", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "New field in Brief" }));
    let dialog = await screen.findByRole("dialog", { name: "New field" });
    await user.type(within(dialog).getByLabelText("Label"), "Agency");
    await user.selectOptions(within(dialog).getByLabelText("Type"), "company");
    await user.selectOptions(within(dialog).getByLabelText("Companies allowed"), "partner");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(state.customFields.find((f) => f.key === "agency")).toMatchObject({ type: "company", config: { role: "partner" } }));
    await user.click(within(brief).getByRole("button", { name: "Edit Agency" }));
    dialog = await screen.findByRole("dialog", { name: "Edit Agency" });
    expect(within(dialog).getByLabelText("Companies allowed")).toHaveValue("partner");
    await user.selectOptions(within(dialog).getByLabelText("Companies allowed"), "");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.customFields.find((f) => f.key === "agency")!.config).toEqual({}));
  });

  it("modificando un campo la chiave e il tipo non si cambiano; un'opzione tolta si archivia", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "Edit Main channel" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Main channel" });
    expect(within(dialog).getByLabelText("Key")).toHaveAttribute("readonly");
    expect(within(dialog).getByLabelText("Type")).toBeDisabled();
    // Un'opzione che c'è già si archivia (lo dice il bottone e la riga d'aiuto); se ne sposta un'altra.
    expect(within(dialog).getByText(/stays on the values that already have it/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Move Print up" }));
    expect(within(dialog).getByLabelText("Option 1")).toHaveValue("Print");
    await user.click(within(dialog).getByRole("button", { name: "Archive Print" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.customFields.find((f) => f.id === "cf-mkx-channel")!.config.options!.map((o) => [o.label, o.archived])).toEqual([
        ["Social", false],
        ["Print", true],
        ["TV", true],
      ]),
    );
  });

  it("Sviluppo prodotti, fetta 1e: una tabella nuova con le sue colonne; poi una colonna si archivia, tipo e chiave restano", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "New field in Brief" }));
    let dialog = await screen.findByRole("dialog", { name: "New field" });
    await user.type(within(dialog).getByLabelText("Label"), "Suppliers");
    await user.selectOptions(within(dialog).getByLabelText("Type"), "table");
    // Senza colonne non si crea.
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Add column" }));
    await user.type(within(dialog).getByLabelText("Column 1"), "Supplier");
    await user.click(within(dialog).getByRole("button", { name: "Add column" }));
    await user.type(within(dialog).getByLabelText("Column 2"), "Size");
    await user.selectOptions(within(dialog).getByLabelText("Type of column 2"), "choice");
    await user.type(within(dialog).getByLabelText("Options of Size, one per line"), "Big{Enter}Small");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(state.customFields.find((f) => f.key === "suppliers")).toBeDefined());
    const field = state.customFields.find((f) => f.key === "suppliers")!;
    expect(field.config.columns!.map((c) => [c.key, c.type, c.archived])).toEqual([
      ["supplier", "text", false],
      ["size", "choice", false],
    ]);
    expect(field.config.columns![1]!.config.options!.map((o) => o.label)).toEqual(["Big", "Small"]);

    await user.click(within(brief).getByRole("button", { name: "Edit Suppliers" }));
    dialog = await screen.findByRole("dialog", { name: "Edit Suppliers" });
    expect(within(dialog).getByLabelText("Type of column 1")).toBeDisabled();
    expect(within(dialog).getByText(/its cells stay saved/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Archive Size" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.customFields.find((f) => f.key === "suppliers")!.config.columns!.map((c) => [c.key, c.archived])).toEqual([
        ["supplier", false],
        ["size", true],
      ]),
    );
  });

  it("review della #219, F6: etichette doppie e una scelta senza opzioni si dicono sulla colonna, prima di salvare", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "New field in Brief" }));
    const dialog = await screen.findByRole("dialog", { name: "New field" });
    await user.type(within(dialog).getByLabelText("Label"), "Lines");
    await user.selectOptions(within(dialog).getByLabelText("Type"), "table");
    for (const [n, label] of [[1, "Name"], [2, "name "], [3, "Kind"]] as const) {
      await user.click(within(dialog).getByRole("button", { name: "Add column" }));
      await user.type(within(dialog).getByLabelText(`Column ${n}`), label);
    }
    await user.selectOptions(within(dialog).getByLabelText("Type of column 3"), "choice");
    const fields = state.customFields.length;
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    const column = (n: number) => within(dialog).getByLabelText(`Column ${n}`).closest("[data-column]") as HTMLElement;
    expect(within(column(2)).getByRole("alert")).toHaveTextContent("Another column already has this name.");
    expect(within(column(3)).getByRole("alert")).toHaveTextContent("A choice column needs at least one option.");
    expect(within(column(1)).queryByRole("alert")).toBeNull();
    expect(state.customFields.length).toBe(fields);
    // R2: l'avviso se ne va appena la colonna è sistemata, prima di salvare di nuovo.
    await user.clear(within(dialog).getByLabelText("Column 2"));
    await user.type(within(dialog).getByLabelText("Column 2"), "Code");
    expect(within(column(2)).queryByRole("alert")).toBeNull();
    await user.type(within(dialog).getByLabelText("Options of Kind, one per line"), "A");
    expect(within(column(3)).queryByRole("alert")).toBeNull();
  });

  it("review della #219, R2: una colonna ESISTENTE senza opzioni vive si salva (il server la accetta)", async () => {
    const user = userEvent.setup();
    const competitors = state.customFields.find((f) => f.id === "cf-mkx-competitors")!;
    competitors.config.columns!.push({ id: "cfc-mkx-kind", key: "kind", label: "Kind", type: "choice", config: { options: [{ id: "cfo-k1", label: "Old", archived: true }] }, archived: false });
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "Edit Competitors" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Competitors" });
    await user.clear(within(dialog).getByLabelText("Column 1"));
    await user.type(within(dialog).getByLabelText("Column 1"), "Brand");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.customFields.find((f) => f.id === "cf-mkx-competitors")!.config.columns![0]!.label).toBe("Brand"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("un Developer li legge senza poterli cambiare", async () => {
    const milestones = await open(DEV);
    expect(within(milestones).getByRole("group", { name: "Campaign" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New group|New field|Edit|Archive|Move|Rename/ })).toBeNull();
  });
});

describe("i dialoghi (rete giù, nome vuoto, chiave non valida)", () => {
  it("il gruppo: nome vuoto fermato nel client; un 5xx dà il messaggio e il dialogo non resta bloccato", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("500"));
    renderWithData(<GroupDialog onSave={onSave} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "New group of fields" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Give it a name, up to 80 characters.");
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Budget");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Couldn't save. Try again."));
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeEnabled();
  });

  it("il campo: una chiave non valida si ferma nel client; key_taken dice la chiave", async () => {
    const onCreate = vi.fn().mockResolvedValue({ ok: false, error: "invalid", reason: "key_taken" });
    renderWithData(<FieldDialog onCreate={onCreate} onUpdate={vi.fn()} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "New field" });
    await userEvent.type(within(dialog).getByLabelText("Label"), "Prezzo");
    await userEvent.clear(within(dialog).getByLabelText("Key"));
    await userEvent.type(within(dialog).getByLabelText("Key"), "Prezzo");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("A key uses lowercase letters");
    expect(onCreate).not.toHaveBeenCalled();
    await userEvent.clear(within(dialog).getByLabelText("Key"));
    await userEvent.type(within(dialog).getByLabelText("Key"), "prezzo");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("Another field here already uses the key prezzo."));
  });

  it("la chiave non toccata non si manda (la propone il server); un'opzione nuova si toglie e si riordina (review della #216)", async () => {
    const onCreate = vi.fn().mockResolvedValue({ ok: true });
    renderWithData(<FieldDialog onCreate={onCreate} onUpdate={vi.fn()} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "New field" });
    await userEvent.type(within(dialog).getByLabelText("Label"), "Esito");
    await userEvent.selectOptions(within(dialog).getByLabelText("Type"), "choice");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add option" }));
    await userEvent.type(within(dialog).getByLabelText("Option 1"), "Fermarsi");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add option" }));
    await userEvent.type(within(dialog).getByLabelText("Option 2"), "Procedere");
    await userEvent.click(within(dialog).getByRole("button", { name: "Move Procedere up" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Add option" }));
    // Una nuova si «toglie», non si archivia.
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove 3" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).toEqual({ label: "Esito", type: "choice", required: false, config: { options: [{ label: "Procedere" }, { label: "Fermarsi" }] } });
  });
});
