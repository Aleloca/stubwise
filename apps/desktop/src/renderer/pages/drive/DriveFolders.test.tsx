import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { setMatchMedia } from "../../test/setup";
import { renderRoute } from "../../test/renderRoute";
import { forgetAllBlobs } from "./blobs";
import { closePreview } from "./FilePreview";
import { UPLOAD_PACE } from "./UploadZone";

// La pagina Drive a cartelle (fetta 1 di clienti e cartelle del Drive, 4 dic
// 2026; decisione del maintainer del 4 dic: alla radice le cartelle native in
// testa, poi i gruppi Google di oggi, poi i caricati sciolti della radice).

const CONTRATTI = "dfo-aud-contratti";
const CONTRATTI_2026 = "dfo-aud-contratti-2026";
const CLIENTI = "dfo-aud-clienti";

const search = (router: ReturnType<typeof renderRoute>) =>
  router.state.location.search as Record<string, unknown>;
const folderRow = (id: string) => document.querySelector<HTMLElement>(`[data-drive-folder-row="${id}"]`);
const fileRow = (code: string) => document.querySelector<HTMLElement>(`[data-drive-row="${code}"]`);

async function openDrive(url: string, personId = "p-laura") {
  const router = renderRoute(url, personId);
  await screen.findByRole("heading", { level: 1, name: "Drive" });
  return router;
}

async function pick(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await userEvent.upload(input, files);
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  UPLOAD_PACE.ms = 0;
  setMatchMedia(DOCKED_PANEL_QUERY, true);
  try {
    window.localStorage.clear();
  } catch {
    // niente storage
  }
});

afterEach(() => {
  resetViewerGrants();
  closePreview();
  forgetAllBlobs();
});

describe("Drive a cartelle", () => {
  it("alla radice: le cartelle native in testa, poi i gruppi Google, poi i caricati sciolti; i file nelle cartelle non ci sono", async () => {
    await openDrive("/p/AUD/drive");
    await waitFor(() => expect(folderRow(CONTRATTI)).not.toBeNull());
    const grid = screen.getByRole("grid");
    const order = [...grid.querySelectorAll("[data-drive-folder-row], [data-drive-folder], [data-drive-loose]")].map(
      (el) => el.getAttribute("data-drive-folder-row") ?? (el.hasAttribute("data-drive-loose") ? "loose" : "google"),
    );
    expect(order.slice(0, 2)).toEqual([CLIENTI, CONTRATTI]);
    expect(order.indexOf("google")).toBeGreaterThan(1);
    expect(order.at(-1)).toBe("loose");
    // AUD-F12 sta in «Clienti»: non alla radice.
    expect(fileRow("AUD-F12")).toBeNull();
    expect(fileRow("AUD-F1")).not.toBeNull();
  });

  it("entrare in una cartella aggiorna le briciole e l'URL (`dir`); le briciole riportano su", async () => {
    const user = userEvent.setup();
    const router = await openDrive("/p/AUD/drive");
    await user.click(await screen.findByRole("button", { name: "Open folder Contratti" }));
    await waitFor(() => expect(search(router).dir).toBe(CONTRATTI));
    await user.click(await screen.findByRole("button", { name: "Open folder 2026" }));
    await waitFor(() => expect(search(router).dir).toBe(CONTRATTI_2026));
    const crumbs = await screen.findByRole("navigation", { name: "Folder path" });
    expect(within(crumbs).getByText("2026")).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(fileRow("AUD-F16")).not.toBeNull());
    expect(fileRow("AUD-F1")).toBeNull();
    // Niente gruppi Google dentro una cartella nativa.
    expect(document.querySelector("[data-drive-folder]")).toBeNull();
    await user.click(within(crumbs).getByRole("link", { name: "Contratti" }));
    await waitFor(() => expect(search(router).dir).toBe(CONTRATTI));
    await user.click(within(await screen.findByRole("navigation", { name: "Folder path" })).getByRole("link", { name: "Drive" }));
    await waitFor(() => expect(search(router).dir).toBeUndefined());
  });

  it("caricare dentro «Contratti» mette lì il file", async () => {
    await openDrive(`/p/AUD/drive?dir=${CONTRATTI}`);
    await screen.findByRole("navigation", { name: "Folder path" });
    await pick([new File(["x"], "Nuovo contratto.pdf", { type: "application/pdf" })]);
    await waitFor(() =>
      expect(state.driveFiles.find((f) => f.name === "Nuovo contratto.pdf")?.driveFolderId).toBe(CONTRATTI),
    );
  });

  it("«New folder» crea una cartella dentro quella aperta; un nome già preso lo dice", async () => {
    const user = userEvent.setup();
    await openDrive(`/p/AUD/drive?dir=${CONTRATTI}`);
    await user.click(await screen.findByRole("button", { name: "New folder" }));
    const dialog = await screen.findByRole("dialog", { name: "New folder" });
    await user.type(within(dialog).getByLabelText("Name"), "2026");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("There's already a folder called “2026” here.")).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), "Firmati");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New folder" })).toBeNull());
    expect(state.driveFolders.find((f) => f.name === "Firmati")?.parentId).toBe(CONTRATTI);
  });

  it("oltre 32 livelli «New folder» dice perché non si può", async () => {
    let parent: string | null = null;
    for (let i = 1; i <= 32; i++) {
      const id = `dfo-deep-${i}`;
      state.driveFolders.push({ id, projectId: "prj-aud", parentId: parent, name: `L${i}`, clientId: null, createdById: "p-laura", createdAt: "2026-12-01T09:00:00Z" });
      parent = id;
    }
    const user = userEvent.setup();
    await openDrive(`/p/AUD/drive?dir=${parent}`);
    await user.click(await screen.findByRole("button", { name: "New folder" }));
    const dialog = await screen.findByRole("dialog", { name: "New folder" });
    await user.type(within(dialog).getByLabelText("Name"), "Troppo");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("Folders can't go deeper than 32 levels.")).toBeInTheDocument();
  });

  it("un Viewer non vede «New folder» né le azioni delle cartelle", async () => {
    grantProjectRole("p-alessia", "prj-aud", "viewer");
    await openDrive("/p/AUD/drive", "p-alessia");
    await waitFor(() => expect(folderRow(CONTRATTI)).not.toBeNull());
    expect(screen.queryByRole("button", { name: "New folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for folder Contratti" })).toBeNull();
  });

  it("eliminare una cartella non vuota mostra il messaggio di `folder_not_empty`", async () => {
    const user = userEvent.setup();
    await openDrive("/p/AUD/drive");
    await user.click(await screen.findByRole("button", { name: "Actions for folder Contratti" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete “Contratti”?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("“Contratti” isn't empty. Move or delete what's inside first.")).toBeInTheDocument();
    expect(state.driveFolders.some((f) => f.id === CONTRATTI)).toBe(true);
  });

  it("i menu «⋯» delle cartelle e delle righe stanno fuori dal corpo che scorre (portal)", async () => {
    const user = userEvent.setup();
    await openDrive("/p/AUD/drive");
    const body = document.querySelector<HTMLElement>("[data-drive-body]")!;
    await user.click(await screen.findByRole("button", { name: "Actions for folder Contratti" }));
    const folderMenu = await screen.findByRole("menu", { name: "Actions for folder Contratti" });
    expect(body.contains(folderMenu)).toBe(false);
    await user.keyboard("{Escape}");
    const row = await waitFor(() => fileRow("AUD-F1")!);
    await user.hover(row);
    await user.click(within(row).getByRole("button", { name: "More actions for AUD-F1" }));
    const rowMenu = await screen.findByRole("menu", { name: "More actions for AUD-F1" });
    expect(body.contains(rowMenu)).toBe(false);
  });

  it("rinominare una cartella dal suo «⋯»", async () => {
    const user = userEvent.setup();
    await openDrive("/p/AUD/drive");
    await user.click(await screen.findByRole("button", { name: "Actions for folder Clienti" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename “Clienti”" });
    const input = within(dialog).getByLabelText("Name");
    await user.clear(input);
    await user.type(input, "Clienti 2027");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.driveFolders.find((f) => f.id === CLIENTI)?.name).toBe("Clienti 2027"));
  });

  it("«Move…» di un file lo porta in un'altra cartella e lo dice", async () => {
    const user = userEvent.setup();
    await openDrive("/p/AUD/drive");
    const row = await waitFor(() => fileRow("AUD-F1")!);
    await user.hover(row);
    await user.click(within(row).getByRole("button", { name: "More actions for AUD-F1" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move…" }));
    const dialog = await screen.findByRole("dialog", { name: /^Move “/ });
    await user.click(within(dialog).getByRole("radio", { name: /2026/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(state.driveFiles.find((f) => f.id === "drv-aud-1")?.driveFolderId).toBe(CONTRATTI_2026));
    expect(await screen.findByText("Moved to Contratti/2026")).toBeInTheDocument();
  });

  it("«Move…» di una cartella non offre sé stessa né le sue discendenti", async () => {
    const user = userEvent.setup();
    await openDrive("/p/AUD/drive");
    await user.click(await screen.findByRole("button", { name: "Actions for folder Contratti" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move “Contratti”" });
    const options = within(dialog)
      .getAllByRole("radio")
      .map((o) => o.closest("label")?.textContent ?? "");
    expect(options.some((o) => o?.includes("Clienti"))).toBe(true);
    expect(options.some((o) => o?.includes("2026"))).toBe(false);
    expect(options.filter((o) => o?.includes("Contratti"))).toHaveLength(0);
    await user.click(within(dialog).getByRole("radio", { name: /Clienti/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(state.driveFolders.find((f) => f.id === CONTRATTI)?.parentId).toBe(CLIENTI));
  });

  it("una cartella che non c'è: «Folder not found» col link alla radice", async () => {
    const user = userEvent.setup();
    const router = await openDrive("/p/AUD/drive?dir=dfo-nope");
    expect(await screen.findByRole("heading", { name: "Folder not found" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    await user.click(screen.getByRole("link", { name: "Go to the Drive" }));
    await waitFor(() => expect(search(router).dir).toBeUndefined());
    await waitFor(() => expect(folderRow(CONTRATTI)).not.toBeNull());
  });

  it("con un filtro la vista è piatta sul progetto e la riga dice il percorso", async () => {
    await openDrive("/p/AUD/drive?type=image");
    await waitFor(() => expect(fileRow("AUD-F16")).not.toBeNull());
    expect(fileRow("AUD-F16")).toHaveTextContent("in Contratti/2026");
    expect(folderRow(CONTRATTI)).toBeNull();
  });

  it("un risultato di ricerca in una sottocartella mostra «Contratti/2026»", async () => {
    await openDrive("/p/AUD/drive?q=onboarding");
    const results = await screen.findByRole("list", { name: "Files matching “onboarding”" });
    await waitFor(() => expect(results).toHaveTextContent("Contratti/2026"));
  });
});
