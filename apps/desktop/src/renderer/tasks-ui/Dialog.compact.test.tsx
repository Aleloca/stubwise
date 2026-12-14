import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { COMPACT_QUERY } from "../layout/compact";
import { setMatchMedia } from "../test/setup";
import { Dialog } from "./Dialog";

describe("Dialog nel formato compatto", () => {
  it("le classi di larghezza del chiamante non valgono nel foglio a tutto schermo", () => {
    setMatchMedia(COMPACT_QUERY, true);
    render(
      <Dialog title="Wizard" onClose={() => {}} className="max-[1279px]:w-[656px]!">
        <p>body</p>
      </Dialog>,
    );
    const sheet = screen.getByRole("dialog", { name: "Wizard" });
    expect(sheet).toHaveAttribute("data-sheet", "fullscreen");
    expect(sheet.className).not.toContain("w-[656px]");
  });

  it("largo, le classi del chiamante valgono come prima", () => {
    render(
      <Dialog title="Wizard" onClose={() => {}} className="max-[1279px]:w-[656px]!">
        <p>body</p>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Wizard" }).className).toContain("w-[656px]");
  });
});

// Tappa 5, decisione A (strada 2): nel compatto il foglio prende l'altezza del
// viewport visibile, così con la tastiera aperta il piede (Cancel · azione)
// resta appena sopra la tastiera invece di finirci sotto.
describe("Dialog nel compatto: il piede segue la tastiera", () => {
  function fakeViewport(height: number, offsetTop = 0) {
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const viewport = Object.assign(new EventTarget(), { height, offsetTop });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    return {
      viewport,
      restore() {
        if (original) Object.defineProperty(window, "visualViewport", original);
        else delete (window as { visualViewport?: unknown }).visualViewport;
      },
    };
  }

  it("il foglio è alto quanto il viewport visibile e lo segue quando cambia", () => {
    setMatchMedia(COMPACT_QUERY, true);
    const fake = fakeViewport(500);
    try {
      render(
        <Dialog title="Wizard" onClose={() => {}} footer={<button type="button">Save</button>}>
          <input aria-label="Name" />
        </Dialog>,
      );
      const sheet = screen.getByRole("dialog", { name: "Wizard" });
      expect(sheet.style.height).toBe("500px");
      expect(sheet.style.top).toBe("0px");
      act(() => {
        Object.assign(fake.viewport, { height: 320, offsetTop: 40 });
        fake.viewport.dispatchEvent(new Event("resize"));
      });
      expect(sheet.style.height).toBe("320px");
      expect(sheet.style.top).toBe("40px");
    } finally {
      fake.restore();
    }
  });

  it("senza visualViewport resta a tutto schermo (inset-0), senza altezza scritta", () => {
    setMatchMedia(COMPACT_QUERY, true);
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });
    try {
      render(
        <Dialog title="Wizard" onClose={() => {}}>
          <p>body</p>
        </Dialog>,
      );
      expect(screen.getByRole("dialog", { name: "Wizard" }).style.height).toBe("");
    } finally {
      if (original) Object.defineProperty(window, "visualViewport", original);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });

  it("largo: nessuna altezza dal viewport", () => {
    const fake = fakeViewport(500);
    try {
      render(
        <Dialog title="Wizard" onClose={() => {}}>
          <p>body</p>
        </Dialog>,
      );
      expect(screen.getByRole("dialog", { name: "Wizard" }).style.height).toBe("");
    } finally {
      fake.restore();
    }
  });
});
