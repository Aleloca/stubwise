import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { renderWithData } from "../../test/renderWithData";
import { useCompanies } from "./companyField";

// Le scelte di un campo «azienda» (Sviluppo prodotti, fetta 3, review della #221, D4): le aziende
// vive col ruolo, più il valore SALVATO; un id che l'elenco non ha (carica, o
// la lettura è fallita, o l'azienda non c'è più) resta come opzione di riserva.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

function Probe({ role, saved }: { role?: string; saved: string | null }) {
  const companies = useCompanies("prj-mkx");
  return <span data-testid="choices">{companies.choices(role, saved).map((c) => `${c.id}=${c.label}`).join("|")}</span>;
}

describe("useCompanies: le scelte", () => {
  it("i fornitori vivi; il valore salvato resta anche se non ha più il ruolo; un id sconosciuto resta di riserva", async () => {
    state.projectClients.find((c) => c.id === "pcl-mkx-vetreria")!.roles = ["client"];
    renderWithData(<Probe role="supplier" saved="pcl-mkx-vetreria" />, { personId: "p-giulia" });
    await waitFor(() => expect(screen.getByTestId("choices")).toHaveTextContent("pcl-mkx-lumen=Studio Lumen"));
    expect(screen.getByTestId("choices")).toHaveTextContent("pcl-mkx-vetreria=Vetreria Nord");
  });

  it("un id salvato che l'elenco non ha: un'opzione di riserva con la sua etichetta", async () => {
    renderWithData(<Probe role="supplier" saved="pcl-sparita" />, { personId: "p-giulia" });
    await waitFor(() => expect(screen.getByTestId("choices")).toHaveTextContent("pcl-mkx-lumen"));
    expect(screen.getByTestId("choices").textContent!.startsWith("pcl-sparita=A company|")).toBe(true);
  });
});
