import { waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const first = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`${selector} non c'è`);
    return el;
  });

describe("l'Overview nel compatto: schede una sotto l'altra", () => {
  it("le ferme e i traguardi usano la riga stretta (quella della preparazione delle riunioni)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/STW/overview", "p-giulia");
    expect(await first("[data-stall-reason]")).toHaveClass("grid-cols-[40px_minmax(0,1fr)]");
    expect(await first("[data-milestone-row]")).toHaveClass("grid-cols-[minmax(0,1fr)_56px_minmax(48px,96px)]");
  });

  it("la cronologia mette l'evento sotto data e tipo", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/STW/overview", "p-giulia");
    expect(await first("[data-timeline-event]")).toHaveClass("compact:grid-cols-[56px_minmax(0,1fr)]");
  });

  it("margini da telefono", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/STW/overview", "p-giulia");
    const h1 = await first("h1");
    expect(h1.closest("section")).toHaveClass("compact:pl-4");
  });

  it("largo: le righe di sempre", async () => {
    renderRoute("/p/STW/overview", "p-giulia");
    expect(await first("[data-stall-reason]")).toHaveClass("grid-cols-[48px_minmax(0,1fr)_minmax(0,1.1fr)]");
  });
});
