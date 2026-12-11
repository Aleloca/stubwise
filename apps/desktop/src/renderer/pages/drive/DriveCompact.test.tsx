import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Il Drive nel formato compatto (tappa 4, Task 1): righe a scheda, niente
// intestazione di colonne, le azioni della riga sempre in un «⋯» da 44 px.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const row = (code: string) => document.querySelector<HTMLElement>(`[data-drive-row="${code}"]`)!;

describe("Drive nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("niente colonne Code · Name · Opens: ogni file è una scheda col nome intero", async () => {
    renderRoute("/p/STW/drive", "p-roberta");
    await screen.findByRole("grid");
    await waitFor(() => expect(row("STW-F3")).not.toBeNull());
    expect(screen.queryByRole("columnheader", { name: /Name/ })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: /Code/ })).toBeNull();
    const card = row("STW-F3");
    expect(card).toHaveAttribute("data-compact-card");
    // Il nome per intero, non spezzato in testa e coda con l'ellissi in mezzo.
    expect(card.querySelector("[data-drive-name]")?.textContent).toBe("Stubwise pitch deck");
    // La data di modifica, come la riga larga.
    expect(card.querySelector("[data-drive-modified]")?.textContent ?? "").toMatch(/\S/);
  });

  it("il «⋯» della scheda è sempre visibile e ha le azioni rapide e quelle del menu largo", async () => {
    const user = userEvent.setup();
    renderRoute("/p/STW/drive", "p-roberta");
    const more = await screen.findByRole("button", { name: "Actions for STW-F3" });
    await user.click(more);
    const menu = await screen.findByRole("menu", { name: "Actions for STW-F3" });
    expect(within(menu).getByRole("menuitem", { name: "Open in Google Drive" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Hide from project" })).toBeInTheDocument();
  });

  it("un tocco sul «⋯» non apre il dettaglio del file", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/p/STW/drive", "p-roberta");
    await user.click(await screen.findByRole("button", { name: "Actions for STW-F3" }));
    await screen.findByRole("menu", { name: "Actions for STW-F3" });
    // La storia è in memoria (renderRoute): si legge dal router, non da window.location.
    expect((router.state.location.search as { file?: string }).file).toBeUndefined();
  });

  it("«⋯ → Move…» di un file apre il dialogo e lo porta nella cartella scelta", async () => {
    const user = userEvent.setup();
    renderRoute("/p/AUD/drive", "p-roberta");
    await user.click(await screen.findByRole("button", { name: "Actions for AUD-F1" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move…" }));
    const dialog = await screen.findByRole("dialog", { name: /^Move “/ });
    await user.click(within(dialog).getByRole("radio", { name: /2026/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move here" }));
    expect(await screen.findByText("Moved to Contratti/2026")).toBeInTheDocument();
  });

  it("il «⋯» di una cartella non è sbiadito", async () => {
    renderRoute("/p/AUD/drive", "p-roberta");
    await screen.findByRole("grid");
    const folderMore = await waitFor(() => {
      const b = document.querySelector<HTMLElement>("[data-drive-folder-row] [aria-haspopup]");
      expect(b).not.toBeNull();
      return b!;
    });
    expect(folderMore.className).not.toContain("opacity-70");
  });
});

describe("Drive largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("la tabella di sempre, con le colonne", async () => {
    renderRoute("/p/STW/drive", "p-roberta");
    await screen.findByRole("grid");
    expect(screen.getByRole("columnheader", { name: /Name/ })).toBeInTheDocument();
    await waitFor(() => expect(row("STW-F3")).not.toBeNull());
    expect(row("STW-F3")).not.toHaveAttribute("data-compact-card");
  });
});
