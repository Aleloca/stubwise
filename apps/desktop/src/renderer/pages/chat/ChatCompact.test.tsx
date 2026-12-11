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

describe("la Chat del progetto nel compatto: attesa e vuoto", () => {
  it("senza il canale general ma con altri canali: l'elenco, non «nessun canale»", async () => {
    state.channels = state.channels.filter((c) => c.id !== "ch-aud-general");
    renderRoute("/p/AUD/chat", "p-laura");
    const list = await screen.findByRole("list", { name: "AUD channels" });
    expect(within(list).getAllByRole("link").length).toBeGreaterThan(0);
  });

  it("mentre i canali arrivano lo dice, e la pagina ha il suo h1", async () => {
    setLatency(200);
    renderRoute("/p/AUD/chat", "p-laura");
    expect(await screen.findByRole("status")).toHaveTextContent(/Loading/i);
    setLatency(0);
    expect(await screen.findByRole("heading", { level: 1, name: /Chat/ })).toBeInTheDocument();
  });
});

describe("la Chat nel compatto: canali → conversazione", () => {
  it("/chat è l'elenco dei canali a tutto schermo, senza saltare a un canale e senza ▾", async () => {
    const router = renderRoute("/chat", "p-laura");
    const nav = await screen.findByRole("navigation", { name: "Chat views" });
    expect(within(nav).getAllByRole("link").length).toBeGreaterThan(1);
    expect(router.state.location.pathname).toBe("/chat");
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    // Righe da 44 px, e «New channel» di un progetto visibile senza mouse.
    expect(within(nav).getAllByRole("link")[0]).toHaveClass("compact:h-11");
    for (const plus of within(nav).queryAllByRole("button", { name: /^New channel in / })) {
      expect(plus).toHaveClass("compact:opacity-100");
    }
    // Un tocco su un canale lo apre.
    const general = within(nav).getAllByRole("link").find((a) => a.getAttribute("href")?.includes("ch-aud-general"))!;
    await userEvent.click(general);
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/ch-aud-general"));
  });

  it("/p/AUD/chat è l'elenco dei canali del progetto, senza ▾", async () => {
    const router = renderRoute("/p/AUD/chat", "p-laura");
    const list = await screen.findByRole("list", { name: "AUD channels" });
    expect(within(list).getAllByRole("link").length).toBeGreaterThan(0);
    expect(router.state.location.pathname).toBe("/p/AUD/chat");
    expect(document.querySelector("[data-context-caret]")).toBeNull();
  });

  it("ogni messaggio è alto almeno 44 px: il «⋯» non sborda su quello dopo", async () => {
    renderRoute("/chat/ch-aud-general", "p-laura");
    await waitFor(() => expect(document.querySelector("[data-message-toolbar]")).not.toBeNull());
    const rows = document.querySelectorAll<HTMLElement>(".group\\/message");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toHaveClass("compact:min-h-11");
  });

  it("le azioni di un messaggio stanno in un «⋯» sempre visibile, da 44 px", async () => {
    renderRoute("/chat/ch-aud-general", "p-laura");
    const toolbar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-message-toolbar]");
      if (!el) throw new Error("nessun messaggio");
      return el;
    });
    expect(toolbar).toHaveClass("compact:opacity-100");
    expect(within(toolbar).getByRole("button", { name: "More actions" })).toHaveClass("compact:size-11");
  });

  it("l'ora dei messaggi raggruppati e «aggiungi reazione» non aspettano il mouse", async () => {
    renderRoute("/chat/ch-aud-general", "p-laura");
    await waitFor(() => expect(document.querySelector("[data-message-toolbar]")).not.toBeNull());
    for (const el of document.querySelectorAll<HTMLElement>(".group-hover\\/message\\:opacity-100")) {
      expect(el).toHaveClass("compact:opacity-100");
    }
  });
});
