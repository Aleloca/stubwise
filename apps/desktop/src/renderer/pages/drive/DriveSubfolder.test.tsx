import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Sviluppo prodotti, fetta 5 (S7): un file in una sottocartella del modello
// di una cartella del service account si legge «Analysis / nome file», dove
// la riga dice la cartella d'origine; gli altri file restano come sono.

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
});

describe("Drive → un file di una sottocartella", () => {
  it("la riga dice «Analysis / nome»; un file della stessa cartella fuori dalle sottocartelle no", async () => {
    const [inSub, plain] = state.driveFiles.filter((f) => f.folderLinkId === "fl-mkx-primavera");
    inSub!.googleSubfolder = "Analysis";
    renderRoute("/p/MKX/drive", "p-giulia");
    await screen.findByRole("heading", { level: 1, name: "Drive" });
    const row = (code: string) => document.querySelector<HTMLElement>(`[data-drive-row="${code}"]`);
    await waitFor(() => expect(row(inSub!.code)).not.toBeNull());
    expect(row(inSub!.code)!.querySelector("[data-drive-subfolder]")).toHaveTextContent("Analysis /");
    expect(row(inSub!.code)).toHaveTextContent(`Analysis /${inSub!.name}`);
    expect(row(plain!.code)!.querySelector("[data-drive-subfolder]")).toBeNull();
  });
});
