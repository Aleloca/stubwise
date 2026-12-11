import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RowMoreMenu } from "./RowMoreMenu";

function renderMenu() {
  const move = vi.fn();
  const open = vi.fn();
  render(
    <RowMoreMenu
      label="Actions for STW-1"
      groups={[
        {
          label: "Move to",
          items: [
            { kind: "choice", id: "todo", label: "To do", checked: true, onSelect: () => move("todo") },
            { kind: "choice", id: "done", label: "Done", checked: false, onSelect: () => move("done") },
          ],
        },
        { items: [{ kind: "action", id: "open", label: "Open", onSelect: open }] },
      ]}
    />,
  );
  return { move, open };
}

const trigger = () => screen.getByRole("button", { name: "Actions for STW-1" });

describe("RowMoreMenu — il «⋯» di riga", () => {
  it("è un bottone da 44 px che apre un menu col gruppo e la voce attuale segnata", async () => {
    renderMenu();
    expect(trigger()).toHaveClass("size-11");
    await userEvent.click(trigger());
    const menu = screen.getByRole("menu", { name: "Actions for STW-1" });
    const group = within(menu).getByRole("group", { name: "Move to" });
    expect(within(group).getByRole("menuitemradio", { name: "To do" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("menuitemradio", { name: "Done" })).toHaveAttribute("aria-checked", "false");
    expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeInTheDocument();
    // Le voci dei menu, nel compatto, alte 44 px (regola 1).
    expect(within(menu).getByRole("menuitem", { name: "Open" })).toHaveClass("compact:min-h-11");
  });

  it("una scelta chiama la sua azione, chiude e rende il fuoco al bottone", async () => {
    const { move } = renderMenu();
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Done" }));
    expect(move).toHaveBeenCalledWith("done");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("Esc chiude senza scegliere", async () => {
    const { move, open } = renderMenu();
    await userEvent.click(trigger());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(move).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(trigger()).toHaveFocus();
  });

  it("un tocco sul bottone non arriva alla riga (che aprirebbe il dettaglio)", async () => {
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <RowMoreMenu label="Row" groups={[{ items: [{ kind: "action", id: "a", label: "A", onSelect: () => {} }] }]} />
      </div>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Row" }));
    expect(onRow).not.toHaveBeenCalled();
  });
});
