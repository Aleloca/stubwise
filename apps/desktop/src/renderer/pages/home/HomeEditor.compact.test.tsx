import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { getPersonalHome, resetApi, setLatency } from "../../data/api";
import { setSessionPersonId } from "../../data/session";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";
import { clearToasts } from "../../tasks-ui/Toast";

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
});

async function openEditor() {
  renderRoute("/home", "p-giulia");
  await screen.findByRole("region", { name: "Decide" });
  await userEvent.click(screen.getByRole("button", { name: "Customize" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "My Home" }));
  return screen.findByRole("list", { name: "Blocks of the Home" });
}

const rows = () =>
  [...document.querySelectorAll("[data-editor-row]")].map((el) =>
    el.getAttribute("data-editor-row"),
  );

describe("l'editor della Home nel compatto: «Sposta su/giù»", () => {
  it("niente maniglia di trascinamento (tappa 5): si sposta coi bottoni", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    await openEditor();
    expect(document.querySelector("[data-block-handle]")).toBeNull();
    expect(screen.getByRole("button", { name: "Move My week down" })).toBeInTheDocument();
  });

  it("«Sposta su» fa lo stesso spostamento della tastiera, e Done salva quell'ordine", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Move Upcoming milestones up" }));
    expect(screen.getByText("Upcoming milestones, position 6 of 10.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Home saved.");
    setSessionPersonId("p-giulia");
    expect((await getPersonalHome())!.blocks.map((b) => b.kind)).toEqual([
      "decide",
      "newRequests",
      "myWeek",
      "upcomingEvents",
      "importantMail",
      "upcomingMilestones",
      "myTasks",
      "filter",
      "releases",
      "autoClosed",
    ]);
  });

  it("«Sposta giù» due volte porta un blocco due posti più in basso", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Move My week down" }));
    await userEvent.click(screen.getByRole("button", { name: "Move My week down" }));
    expect(rows().slice(0, 5)).toEqual([
      "decide",
      "newRequests",
      "upcomingEvents",
      "importantMail",
      "myWeek",
    ]);
  });

  it("ai bordi i bottoni sono spenti: il primo non sale, l'ultimo non scende", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const list = await openEditor();
    const first = list.querySelector<HTMLElement>("[data-editor-row]")!;
    const last = [...list.querySelectorAll<HTMLElement>("[data-editor-row]")].at(-1)!;
    expect(within(first).getByRole("button", { name: /up$/ })).toBeDisabled();
    expect(within(first).getByRole("button", { name: /down$/ })).toBeEnabled();
    expect(within(last).getByRole("button", { name: /down$/ })).toBeDisabled();
    // Bersagli da 44 px.
    expect(within(first).getByRole("button", { name: /down$/ })).toHaveClass("size-11");
  });

  it("largo: niente bottoni, si sposta con maniglia e tastiera come prima", async () => {
    await openEditor();
    expect(screen.queryByRole("button", { name: /^Move .* (up|down)$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Move My week" })).toBeInTheDocument();
  });
});
