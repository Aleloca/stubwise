import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(COMPACT_QUERY, true);
});

const THREAD = "th-aud-billing-vat";
const pane = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-reading-pane="${THREAD}"]`);
    if (!el) throw new Error("no pane");
    return el;
  });

describe("la Posta nel compatto", () => {
  it("niente ▾ nella testata: i filtri stanno in testa all'elenco", async () => {
    renderRoute("/mail", "p-giulia");
    await screen.findByRole("listbox", { name: "Conversations" });
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    expect(screen.getByRole("button", { name: /Project/ })).toBeInTheDocument();
  });

  it("con due caselle c'è la scelta della casella, che filtra l'elenco", async () => {
    const mine = state.mailboxes.find((b) => b.personId === "p-giulia")!;
    state.mailboxes.push({ ...mine, email: "ops@example.com" });
    const user = userEvent.setup();
    const router = renderRoute("/mail", "p-giulia");
    await screen.findByRole("listbox", { name: "Conversations" });
    await user.click(screen.getByRole("button", { name: /Mailboxes/ }));
    const menu = screen.getByRole("menu", { name: "Mailboxes" });
    expect(within(menu).getByRole("menuitemradio", { name: "All mailboxes" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(menu).getByRole("menuitemradio", { name: "ops@example.com" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ mailbox: "ops@example.com" }));
  });

  it("«Clear filters» azzera anche la casella scelta", async () => {
    const mine = state.mailboxes.find((b) => b.personId === "p-giulia")!;
    state.mailboxes.push({ ...mine, email: "ops@example.com" });
    const user = userEvent.setup();
    const router = renderRoute("/mail?mailbox=ops%40example.com&importance=high", "p-giulia");
    await screen.findByRole("listbox", { name: "Conversations" });
    await user.click(screen.getAllByRole("button", { name: "Clear filters" })[0]!);
    await waitFor(() => expect((router.state.location.search as { mailbox?: string }).mailbox).toBeUndefined());
  });

  it("con una casella sola la scelta non c'è (largo come prima)", async () => {
    renderRoute("/mail", "p-giulia");
    await screen.findByRole("listbox", { name: "Conversations" });
    expect(screen.queryByRole("button", { name: /Mailboxes/ })).toBeNull();
  });

  it("«Save to Drive» di un allegato è sempre visibile (niente solo-hover)", async () => {
    renderRoute(`/mail/${THREAD}`, "p-giulia");
    const el = await pane();
    const save = await within(el).findByRole("button", { name: /^Save .* to the Drive$/ });
    expect(save.closest("span.opacity-0")).toHaveClass("compact:opacity-100");
  });

  it("«Reply» apre la risposta a tutto il riquadro, con un ‹ da 44 px che torna alla conversazione", async () => {
    const user = userEvent.setup();
    renderRoute(`/mail/${THREAD}`, "p-giulia");
    const el = await pane();
    await user.click(within(el).getByRole("button", { name: "Reply" }));
    const back = await screen.findByRole("button", { name: "Back to the conversation" });
    expect(back).toHaveClass("compact:h-11");
    expect(document.querySelector("[data-composer]")).not.toBeNull();
    // La conversazione non c'è sotto: la risposta è il livello.
    expect(screen.queryByRole("heading", { level: 2, name: /Billing export/ })).toBeNull();
    await user.click(back);
    await screen.findByRole("heading", { level: 2, name: /Billing export/ });
  });

  it("i riquadri hanno il margine del telefono (16 px), non quello del Mac", async () => {
    renderRoute(`/mail/${THREAD}`, "p-giulia");
    const el = await pane();
    expect(el).toHaveClass("compact:px-4");
  });
});
