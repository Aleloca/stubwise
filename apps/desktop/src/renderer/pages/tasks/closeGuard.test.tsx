import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import type { ProjectStatus } from "../../data/types";
import { grantProjectRole } from "../../data/viewer";
import { renderWithData } from "../../test/renderWithData";
import { useCloseGuard } from "./closeGuard";

/**
 * L'avviso alla chiusura con bozze di Claude da confermare (sviluppo prodotti,
 * fetta 4b, P2, review C3): solo per uno stato della famiglia chiusa e solo se
 * una task ha bozze; altrimenti si procede subito. «Chiudi lo stesso» procede,
 * «Non chiudere» no. `t-mkx-1` ha bozze nel seme.
 */
const CLOSED = { id: "st-closed", family: "closed" } as ProjectStatus;
const ACTIVE = { id: "st-active", family: "active" } as ProjectStatus;

let fire: ReturnType<typeof useCloseGuard>["guard"] = () => {};
function Probe() {
  const g = useCloseGuard();
  fire = g.guard;
  return <>{g.dialog}</>;
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole("p-laura", "prj-mkx", "project_lead");
});

describe("useCloseGuard", () => {
  it("una task con bozze verso uno stato chiuso: chiede; «Chiudi lo stesso» procede, «Non chiudere» no", async () => {
    renderWithData(<Probe />, { personId: "p-laura" });
    const proceed = vi.fn();
    act(() => fire([{ id: "t-mkx-1", taskTypeId: "ptt-mkx-brief" }], CLOSED, proceed));
    const dialog = await screen.findByRole("dialog", { name: "Close with drafts to confirm?" });
    expect(dialog).toHaveTextContent(/unconfirmed draft/);
    await userEvent.click(screen.getByRole("button", { name: "Don't close" }));
    expect(proceed).not.toHaveBeenCalled();
    act(() => fire([{ id: "t-mkx-1", taskTypeId: "ptt-mkx-brief" }], CLOSED, proceed));
    await userEvent.click(await screen.findByRole("button", { name: "Close anyway" }));
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("uno stato non chiuso, o una task senza tipo: procede subito, nessuna domanda", async () => {
    renderWithData(<Probe />, { personId: "p-laura" });
    const proceed = vi.fn();
    act(() => fire([{ id: "t-mkx-1", taskTypeId: "ptt-mkx-brief" }], ACTIVE, proceed));
    act(() => fire([{ id: "t-mkx-2", taskTypeId: null }], CLOSED, proceed));
    await waitFor(() => expect(proceed).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
