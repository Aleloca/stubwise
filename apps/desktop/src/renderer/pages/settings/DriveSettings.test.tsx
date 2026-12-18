import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failNext, resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { clearToasts } from "../../tasks-ui/Toast";
import { renderRoute } from "../../test/renderRoute";

// Progetto → Settings → Drive (sviluppo prodotti, fetta 5, D2, D8, S3): la
// cartella madre (si incolla, si verifica, si toglie), il modello delle
// sottocartelle (al più 20, la regola condivisa anche qui), lo stato del
// service account. Chi non gestisce le impostazioni legge soltanto.

const LEAD = "p-laura";
const DEV = "p-marco";
const MKX = "prj-mkx";

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
  grantProjectRole(LEAD, MKX, "project_lead");
  grantProjectRole(DEV, MKX, "developer");
});
afterEach(() => resetViewerGrants());

const settingsOf = () => state.projectDriveSettings.find((s) => s.projectId === MKX);
const open = async (personId: string) => {
  renderRoute("/p/MKX/settings/drive", personId);
  return screen.findByRole("heading", { level: 1, name: "Drive" });
};

describe("Progetto → Settings → Drive", () => {
  it("la madre: nome e link a Google; un link sbagliato lo dice e non cambia niente; uno buono la cambia", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    expect(await screen.findByText("MKX – Projects")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open on Google" })).toHaveAttribute("href", "https://drive.google.com/drive/folders/0AMkxSharedProjects2026");
    await user.click(screen.getByRole("button", { name: "Change" }));
    const input = screen.getByLabelText("Link of the parent folder");
    await user.type(input, "https://drive.google.com/drive/folders/1PersonalNotesFolder001");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("The parent folder must be in a shared drive, not in someone’s My Drive.")).toBeVisible();
    expect(settingsOf()?.parentFolderId).toBe("0AMkxSharedProjects2026");
    await user.clear(input);
    await user.type(input, "https://drive.google.com/drive/u/0/folders/0AStwSharedDeliveries01");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("STW – Deliveries")).toBeVisible();
    expect(settingsOf()?.parentFolderId).toBe("0AStwSharedDeliveries01");
  });

  it("«Remove» toglie la madre: resta il campo per incollarne una", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await screen.findByText("MKX – Projects");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("No parent folder yet.")).toBeVisible();
    expect(screen.getByLabelText("Link of the parent folder")).toBeVisible();
    expect(settingsOf()?.parentFolderId).toBeNull();
  });

  it("un rifiuto di «Remove» (col campo chiuso) si vede", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await screen.findByText("MKX – Projects");
    failNext("drive.updateProjectDriveSettings");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Couldn't save. Try again.")).toBeVisible();
    expect(settingsOf()?.parentFolderId).toBe("0AMkxSharedProjects2026");
  });

  it("una madre già collegata a un progetto: `parent_in_use` in parole", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: "Change" }));
    await user.type(screen.getByLabelText("Link of the parent folder"), "https://drive.google.com/drive/folders/gfolder-aud-cliente");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/That folder is already linked to a project/)).toBeVisible();
    expect(settingsOf()?.parentFolderId).toBe("0AMkxSharedProjects2026");
  });

  it("il modello: un doppione si ferma sul client sotto la sua riga; poi si salva", async () => {
    const user = userEvent.setup();
    await open(LEAD);
    const list = await screen.findByRole("list", { name: "Subfolders" });
    expect(within(list).getAllByRole("textbox").map((x) => (x as HTMLInputElement).value)).toEqual(["Analysis", "Briefs", "Deliverables"]);
    await user.click(screen.getByRole("button", { name: "Add subfolder" }));
    await user.type(screen.getByLabelText("Subfolder 4"), "analysis");
    // Se la pagina chiedesse al livello dati, la chiamata fallirebbe («Couldn't save»): il controllo è sul client.
    failNext("drive.updateProjectDriveSettings");
    await user.click(screen.getByRole("button", { name: "Save subfolders" }));
    expect(await screen.findByText("Another subfolder already has this name.")).toBeVisible();
    expect(screen.getByLabelText("Subfolder 4")).toHaveAttribute("aria-invalid", "true");
    expect(settingsOf()?.subfolders).toEqual(["Analysis", "Briefs", "Deliverables"]);
    expect(screen.queryByText("Couldn't save. Try again.")).toBeNull();
    await user.clear(screen.getByLabelText("Subfolder 4"));
    await user.type(screen.getByLabelText("Subfolder 4"), "Media plan");
    await user.click(screen.getByRole("button", { name: "Remove Briefs" }));
    // Il guasto simulato è ancora lì (nessuna chiamata prima): lo consuma un primo salvataggio, poi si riprova.
    await user.click(screen.getByRole("button", { name: "Save subfolders" }));
    expect(await screen.findByText("Couldn't save. Try again.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save subfolders" }));
    await waitFor(() => expect(settingsOf()?.subfolders).toEqual(["Analysis", "Deliverables", "Media plan"]));
  });

  it("al più 20: «Add subfolder» si spegne al massimo", async () => {
    state.projectDriveSettings = state.projectDriveSettings.map((s) =>
      s.projectId === MKX ? { ...s, subfolders: Array.from({ length: 20 }, (_, i) => `Folder ${i + 1}`) } : s,
    );
    await open(LEAD);
    await screen.findByLabelText("Subfolder 20");
    expect(screen.getByRole("button", { name: "Add subfolder" })).toBeDisabled();
    expect(screen.getByText("That’s the maximum: 20 subfolders.")).toBeVisible();
  });

  it("chi non gestisce le impostazioni legge: la madre, le sottocartelle, nessun campo", async () => {
    await open(DEV);
    expect(await screen.findByText("MKX – Projects")).toBeVisible();
    const list = screen.getByRole("list", { name: "Subfolders" });
    expect(within(list).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["Analysis", "Briefs", "Deliverables"]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("senza service account: l'avviso che rimanda all'amministrazione", async () => {
    state.serviceAccount = null;
    await open(LEAD);
    expect(await screen.findByText("No Google service account.")).toBeVisible();
    expect(screen.getByText(/until someone who manages integrations sets it/)).toBeVisible();
  });
});
