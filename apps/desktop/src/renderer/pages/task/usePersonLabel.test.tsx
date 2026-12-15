import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithData } from "../../test/renderWithData";
import { usePersonLabel } from "./CustomFieldsSection";

// Review della #219, R3: se la lettura delle persone fallisce, un campo persona
// torna a «Someone» (vuoto SOLO durante il caricamento, F8): mai «da  a» nella storia.
vi.mock("@backend/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@backend/api")>();
  return { ...real, listPeople: vi.fn(() => Promise.reject(new Error("down"))) };
});

describe("usePersonLabel con le persone in errore", () => {
  it("dice «Someone», non una stringa vuota", async () => {
    function Probe() {
      return <span data-testid="who">{usePersonLabel()("p-elena")}</span>;
    }
    renderWithData(<Probe />, { personId: "p-laura" });
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("Someone"));
  });
});
