import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { clearToasts } from "../../tasks-ui/Toast";
import { renderRoute } from "../../test/renderRoute";

// La cartella Google del traguardo (sviluppo prodotti, fetta 5, D3, D10): con
// la cartella nome e «Open on Google», «Move…» e «Unlink» per chi ha
// `drive.manage`; senza, «Create Google folder» e «Link a project folder…».
// Chi non gestisce il Drive la vede soltanto.

const LEAD = "p-laura";
const VIEWER = "p-marco";
const MKX = "prj-mkx";
const SPRING = "ms-mkx-1"; // con la cartella collegata a mano (seme)
const SHOWROOM = "ms-mkx-2"; // senza

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
  grantProjectRole(LEAD, MKX, "project_lead");
  grantProjectRole(VIEWER, MKX, "viewer");
});
afterEach(() => resetViewerGrants());

async function card(milestoneId: string, personId: string) {
  renderRoute(`/p/MKX/milestones/${milestoneId}`, personId);
  const heading = await screen.findByRole("heading", { level: 2, name: "Google folder" });
  return heading.closest("section")!;
}
const linkOf = (milestoneId: string) => state.folderLinks.find((l) => l.milestoneId === milestoneId);

describe("Traguardo → Cartella Google", () => {
  it("con la cartella: il nome e «Open on Google» (link esterno); chi gestisce il Drive la sposta o la slega", async () => {
    const c = await card(SPRING, LEAD);
    expect(within(c).getByText("MKX – Campagna primavera")).toBeVisible();
    const open = within(c).getByRole("link", { name: "Open on Google" });
    expect(open).toHaveAttribute("href", "https://drive.google.com/drive/folders/gfolder-mkx-primavera");
    expect(open).toHaveAttribute("target", "_blank");
    expect(within(c).getByRole("button", { name: "Move…" })).toBeVisible();
    expect(within(c).getByRole("button", { name: "Unlink" })).toBeVisible();
  });

  it("«Unlink»: la cartella resta collegata al progetto, il traguardo resta senza", async () => {
    const user = userEvent.setup();
    const c = await card(SPRING, LEAD);
    await user.click(within(c).getByRole("button", { name: "Unlink" }));
    expect(await within(c).findByText("No Google folder yet.")).toBeVisible();
    expect(state.folderLinks.find((l) => l.id === "fl-mkx-primavera")).toMatchObject({ projectId: MKX, milestoneId: null });
  });

  it("«Create Google folder»: la crea il service account col nome del traguardo, e la scheda la mostra", async () => {
    const user = userEvent.setup();
    const c = await card(SHOWROOM, LEAD);
    expect(within(c).getByText("No Google folder yet.")).toBeVisible();
    await user.click(within(c).getByRole("button", { name: "Create Google folder" }));
    expect(await within(c).findByText("Showroom event")).toBeVisible();
    expect(within(c).getByText(/Created by the instance's service account/)).toBeVisible();
    expect(linkOf(SHOWROOM)).toMatchObject({ viaServiceAccount: true, name: "Showroom event" });
    expect(within(c).queryByRole("button", { name: "Create Google folder" })).toBeNull();
  });

  it("un rifiuto si dice per codice: senza madre, il rimando alle impostazioni; niente nasce", async () => {
    const user = userEvent.setup();
    state.projectDriveSettings = state.projectDriveSettings.filter((s) => s.projectId !== MKX);
    const c = await card(SHOWROOM, LEAD);
    await user.click(within(c).getByRole("button", { name: "Create Google folder" }));
    expect(await within(c).findByText("The project has no parent folder: set it in the project's Settings → Drive.")).toBeVisible();
    expect(linkOf(SHOWROOM)).toBeUndefined();
  });

  it("«Link a project folder…»: una cartella legata a un altro traguardo dice quale, chiede conferma, e quel traguardo la PERDE", async () => {
    const user = userEvent.setup();
    const c = await card(SHOWROOM, LEAD);
    await user.click(within(c).getByRole("button", { name: "Link a project folder…" }));
    const select = await within(c).findByLabelText("A Google folder already linked to the project");
    await user.selectOptions(select, "MKX – Campagna primavera (linked to Spring campaign)");
    await user.click(within(c).getByRole("button", { name: "Link" }));
    // Prima la conferma: niente è cambiato.
    expect(within(c).getByRole("alert")).toHaveTextContent(
      "“MKX – Campagna primavera” is linked to Spring campaign: linking it here takes it away from Spring campaign.",
    );
    expect(linkOf(SPRING)?.id).toBe("fl-mkx-primavera");
    expect(linkOf(SHOWROOM)).toBeUndefined();
    await user.click(within(c).getByRole("button", { name: "Link it here anyway" }));
    await waitFor(() => expect(linkOf(SHOWROOM)?.id).toBe("fl-mkx-primavera"));
    // L'altro traguardo l'ha persa.
    expect(linkOf(SPRING)).toBeUndefined();
    expect(await within(c).findByText("MKX – Campagna primavera")).toBeVisible();
  });

  it("«Link a project folder…»: una cartella senza traguardo si lega subito, senza conferma", async () => {
    const user = userEvent.setup();
    state.folderLinks.find((l) => l.id === "fl-mkx-primavera")!.milestoneId = null;
    const c = await card(SHOWROOM, LEAD);
    await user.click(within(c).getByRole("button", { name: "Link a project folder…" }));
    await user.selectOptions(await within(c).findByLabelText("A Google folder already linked to the project"), "MKX – Campagna primavera");
    await user.click(within(c).getByRole("button", { name: "Link" }));
    await waitFor(() => expect(linkOf(SHOWROOM)?.id).toBe("fl-mkx-primavera"));
    expect(within(c).queryByRole("alert")).toBeNull();
  });

  it("«Create Google folder» su un traguardo che nel frattempo ha avuto la cartella: lo dice, non «creata»", async () => {
    const user = userEvent.setup();
    const c = await card(SHOWROOM, LEAD);
    const links = state.folderLinks.length;
    // Qualcuno l'ha legata dopo che la pagina l'aveva letta.
    state.folderLinks.find((l) => l.id === "fl-mkx-primavera")!.milestoneId = SHOWROOM;
    await user.click(within(c).getByRole("button", { name: "Create Google folder" }));
    expect(await screen.findByText("The milestone already had the folder “MKX – Campagna primavera”: nothing new was created.")).toBeInTheDocument();
    expect(screen.queryByText(/Google folder “.*” created\./)).toBeNull();
    expect(state.folderLinks.length).toBe(links);
  });

  it("«Move…»: la cartella va a un altro traguardo del progetto", async () => {
    const user = userEvent.setup();
    const c = await card(SPRING, LEAD);
    await user.click(within(c).getByRole("button", { name: "Move…" }));
    await user.selectOptions(within(c).getByLabelText("Move the folder to another milestone"), "Showroom event");
    await user.click(within(c).getByRole("button", { name: "Move" }));
    expect(await within(c).findByText("No Google folder yet.")).toBeVisible();
    expect(linkOf(SHOWROOM)?.id).toBe("fl-mkx-primavera");
    expect(linkOf(SPRING)).toBeUndefined();
  });

  it("chi non ha `drive.manage` la vede soltanto: nessun bottone, con o senza cartella", async () => {
    const c = await card(SPRING, VIEWER);
    expect(within(c).getByRole("link", { name: "Open on Google" })).toBeVisible();
    expect(within(c).queryByRole("button")).toBeNull();
  });

  it("chi non ha `drive.manage` su un traguardo senza cartella: nessun «Create»", async () => {
    const c = await card(SHOWROOM, VIEWER);
    expect(within(c).getByText("No Google folder yet.")).toBeVisible();
    expect(within(c).queryByRole("button")).toBeNull();
  });
});
