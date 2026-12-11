import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const panel = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-detail-panel][data-mode="fullscreen"]');
    if (!el) throw new Error("pannello non aperto a tutto schermo");
    return el;
  });

describe("il dettaglio della task nel compatto", () => {
  it("i campi sono bersagli da 44 px, con la freccia sempre visibile (niente solo-hover)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/MKX/tasks?task=MKX-2", "p-giulia");
    const el = await panel();
    const status = await within(el).findByRole("button", { name: /^Status/ });
    expect(status).toHaveClass("compact:min-h-11");
    const chevron = status.querySelector("span.opacity-0");
    expect(chevron).toHaveClass("compact:opacity-100");
  });

  it("lo stato si cambia dal suo menu, con un tocco", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/p/MKX/tasks?task=MKX-2", "p-giulia");
    const el = await panel();
    await user.click(await within(el).findByRole("button", { name: /^Status/ }));
    expect(screen.getByRole("menu", { name: "Status of MKX-2" })).toBeInTheDocument();
  });
});

describe("il dettaglio della richiesta nel compatto", () => {
  it("a tutto schermo, coi campi da 44 px e la freccia visibile", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/AUD/requests?request=req-aud-2", "p-laura");
    const el = await panel();
    const field = await waitFor(() => {
      const b = el.querySelector<HTMLElement>("dd button[aria-haspopup='menu']");
      if (!b) throw new Error("nessun campo modificabile");
      return b;
    });
    expect(field).toHaveClass("compact:min-h-11");
    expect(field.querySelector("span.opacity-0")).toHaveClass("compact:opacity-100");
    expect(el.querySelector("dt")).toHaveClass("compact:h-11");
  });
});
