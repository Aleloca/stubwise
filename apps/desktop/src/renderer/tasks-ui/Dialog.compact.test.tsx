import { render, screen } from "@testing-library/react";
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
