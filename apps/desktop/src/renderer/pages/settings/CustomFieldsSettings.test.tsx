import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";
import { renderWithData } from "../../test/renderWithData";
import { FieldDialog, GroupDialog } from "./CustomFieldsSettings";

// La sezione «Fields» delle impostazioni di progetto (Wilco 1b, Task 6):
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
    expect(labels(campaign)).toEqual(["Owner", "Launch date"]);
    expect(within(campaign).getByRole("listitem", { name: "Owner" })).toHaveTextContent("owner · Text");
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    expect(within(brief).getByRole("listitem", { name: "Main channel" })).toHaveTextContent("Social, Print");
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

  it("modificando un campo la chiave e il tipo non si cambiano; un'opzione tolta si archivia", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const brief = within(screen.getByRole("region", { name: "Brief" })).getByRole("group", { name: "Brief" });
    await user.click(within(brief).getByRole("button", { name: "Edit Main channel" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Main channel" });
    expect(within(dialog).getByLabelText("Key")).toHaveAttribute("readonly");
    expect(within(dialog).getByLabelText("Type")).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Remove Print" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.customFields.find((f) => f.id === "cf-mkx-channel")!.config.options!.map((o) => [o.label, o.archived])).toEqual([
        ["Social", false],
        ["Print", true],
        ["TV", true],
      ]),
    );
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
});
