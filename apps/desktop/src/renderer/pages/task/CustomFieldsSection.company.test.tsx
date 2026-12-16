import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// Il campo «azienda» (Sviluppo prodotti, fetta 3, 15 dic 2026): sul traguardo «Print supplier»,
// limitato ai fornitori. Si sceglie fra le aziende VIVE col ruolo del campo;
// un cliente, un'archiviata e quelle di altri progetti non si offrono; la
// storia dice il nome dell'azienda, non il suo id.

const LEAD = "p-laura";
const SPRING = "ms-mkx-1";

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
});
afterEach(() => resetViewerGrants());

describe("Traguardo → campo azienda", () => {
  it("le scelte sono i fornitori vivi del progetto; salvato, il nome nel campo e nella storia", async () => {
    // Un cliente e un fornitore archiviato in MKX, e un fornitore di AUD: nessuno si offre.
    state.projectClients.push(
      { id: "pcl-mkx-cliente", projectId: "prj-mkx", name: "Solo cliente", responsibleUserId: null, rootFolderId: "dfo-x", roles: ["client"], archivedAt: null, createdAt: "2026-12-01T09:00:00Z", createdById: null, contacts: [] },
      { id: "pcl-mkx-vecchio", projectId: "prj-mkx", name: "Fornitore vecchio", responsibleUserId: null, rootFolderId: "dfo-x", roles: ["supplier"], archivedAt: "2026-12-02T09:00:00Z", createdAt: "2026-12-01T09:00:00Z", createdById: null, contacts: [] },
      { id: "pcl-aud-fornitore", projectId: "prj-aud", name: "Fornitore di AUD", responsibleUserId: null, rootFolderId: "dfo-x", roles: ["supplier"], archivedAt: null, createdAt: "2026-12-01T09:00:00Z", createdById: null, contacts: [] },
    );
    const user = userEvent.setup();
    renderRoute(`/p/MKX/milestones/${SPRING}`, LEAD);
    const list = await screen.findByRole("list", { name: "Campaign" });
    const supplier = within(list).getByRole("listitem", { name: "Print supplier" });
    await user.click(within(supplier).getByRole("button", { name: "Edit Print supplier" }));
    const select = within(supplier).getByLabelText("Value of Print supplier");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["—", "Studio Lumen", "Vetreria Nord"]);
    await user.selectOptions(select, "pcl-mkx-vetreria");
    await user.click(within(supplier).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(supplier).toHaveTextContent("Vetreria Nord"));
    const history = await screen.findByRole("list", { name: "History" });
    await waitFor(() => expect(history).toHaveTextContent(/Print supplier.*Vetreria Nord/));
    expect(history).not.toHaveTextContent("pcl-mkx-vetreria");
  });
});
