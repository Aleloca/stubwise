import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { state } from "../../../data/store";
import { resetReauthForTest } from "../../../layout/useReauth";
import { clearToasts } from "../../../tasks-ui/Toast";
import { lastQueryClient, renderRoute } from "../../../test/renderRoute";

// Amministrazione → Google Workspace → Service account (sviluppo prodotti,
// fetta 5, D5/D6): lo stato (email, quando, chi), «Set key…» con la chiave
// JSON e la riconferma, «Remove…» con la conferma e la riconferma. La chiave
// non torna mai nella pagina.

const ROBERTA = "p-roberta";
const KEY = JSON.stringify({
  type: "service_account",
  client_email: "drive-bot@acme-prod.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIBsecretbody\n-----END PRIVATE KEY-----\n",
});

beforeEach(() => {
  setLatency(0);
  resetApi();
  resetReauthForTest();
  clearToasts();
});
afterEach(() => {
  cleanup();
  resetApi();
});

const section = async () => {
  const h = await screen.findByRole("heading", { level: 2, name: "Service account" });
  return h.closest("section")!;
};

async function confirmItsYou(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" });
  await user.type(within(dialog).getByLabelText("Code"), "123456");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull());
}

/** Le variabili e i risultati di tutte le mutazioni della pagina, in testo. */
const mutationsText = () =>
  JSON.stringify(
    lastQueryClient()
      .getMutationCache()
      .getAll()
      .map((m) => [m.state.variables, m.state.data]),
  );

describe("Google Workspace → Service account", () => {
  it("impostato: email, il giorno e chi; come aggiungerlo al Drive condiviso, senza delega di dominio", async () => {
    renderRoute("/admin/google", ROBERTA);
    const s = await section();
    expect(await within(s).findByText(state.serviceAccount!.email)).toBeVisible();
    expect(within(s).getByText(/^Set on /)).toBeVisible();
    expect(within(s).getByText("by Roberta Fontana")).toBeVisible();
    expect(within(s).getByText(/as “Content manager”/)).toBeVisible();
    expect(within(s).getByText(/No domain-wide delegation/)).toBeVisible();
    expect(within(s).getByRole("button", { name: "Replace key…" })).toBeVisible();
  });

  it("senza: lo dice, e «Set key…» salva la chiave dopo la riconferma; la chiave non resta nella pagina", async () => {
    state.serviceAccount = null;
    const user = userEvent.setup();
    renderRoute("/admin/google", ROBERTA);
    const s = await section();
    expect(await within(s).findByText(/No service account yet/)).toBeVisible();
    await user.click(within(s).getByRole("button", { name: "Set key…" }));
    const dialog = screen.getByRole("dialog", { name: "Set the service account key" });
    // Una chiave che non è di un service account: il motivo, prima della riconferma.
    await user.click(within(dialog).getByLabelText("JSON key"));
    await user.paste('{"type":"authorized_user"}');
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    expect(await within(dialog).findByText("This isn't the JSON key of a Google service account.")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Confirm it's you" })).toBeNull();
    // Col dialogo ancora aperto, la chiave rifiutata non resta nella cache delle mutazioni.
    expect(mutationsText()).not.toContain("authorized_user");
    await user.clear(within(dialog).getByLabelText("JSON key"));
    await user.click(within(dialog).getByLabelText("JSON key"));
    await user.paste(KEY);
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    await confirmItsYou(user);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Set the service account key" })).toBeNull());
    expect(await within(s).findByText("drive-bot@acme-prod.iam.gserviceaccount.com")).toBeVisible();
    expect(state.serviceAccount as unknown).toMatchObject({ email: "drive-bot@acme-prod.iam.gserviceaccount.com" });
    expect(document.body.innerHTML).not.toContain("MIIBsecretbody");
    expect(mutationsText()).not.toContain("MIIBsecretbody");
  });

  it("«Remove…»: la conferma dice cosa succede, poi la riconferma; la riga torna vuota", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/google", ROBERTA);
    const s = await section();
    await within(s).findByText(state.serviceAccount!.email);
    await user.click(within(s).getByRole("button", { name: "Remove…" }));
    const dialog = screen.getByRole("dialog", { name: "Remove the service account?" });
    expect(within(dialog).getByText(/The folders stay on Google/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await confirmItsYou(user);
    expect(await within(s).findByText(/No service account yet/)).toBeVisible();
    expect(state.serviceAccount).toBeNull();
  });
});
