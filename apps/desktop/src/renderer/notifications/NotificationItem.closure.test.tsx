import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NOTIFICATIONS } from "../data/seed/notifications";
import { renderWithData } from "../test/renderWithData";
import { NotificationItem } from "./NotificationItem";

// `closure.applied` nel pannello (chiusure automatiche, design §5): dice cosa
// si è chiuso da solo e perché, e apre la voce. Nessuna decisione sulla card:
// «Riapri» sta nella Home e sulla voce.

describe("closure.applied nel pannello", () => {
  it("si legge come un avviso: codice, titolo, perché; il clic apre la voce; nessun bottone di decisione", async () => {
    const n = NOTIFICATIONS.find((x) => x.kind === "closure.applied")!;
    const onOpen = vi.fn();
    renderWithData(
      <ul>
        <NotificationItem notification={n} project={{ code: "MKX", name: "Kitchen Mix" }} onOpen={onOpen} onChange={() => {}} />
      </ul>,
      { personId: "p-giulia" },
    );
    const row = document.querySelector<HTMLElement>(`[data-notification='${n.id}']`)!;
    expect(row.querySelector("[data-object-code]")?.textContent).toBe("MKX-1");
    expect(within(row).getByText("Closed on its own: MKX-1 Spring campaign brief")).toBeInTheDocument();
    expect(within(row).getByText(/An email in the thread says it's done/)).toBeInTheDocument();
    for (const name of [/^Reopen/, /^Close/, /^Keep/]) expect(within(row).queryByRole("button", { name })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Closed on its own/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
