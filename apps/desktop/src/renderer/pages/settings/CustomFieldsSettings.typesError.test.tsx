import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { grantProjectRole } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// Review della #216: se la lettura dei tipi di task fallisce, i loro blocchi
// non spariscono in silenzio dalla sezione «Fields»: c'è l'errore col riprova.
// In un file a parte perché simula il modulo delle query.

vi.mock("../../data/queries/projectSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/queries/projectSettings")>();
  return {
    ...actual,
    useProjectTaskTypes: () => ({ data: undefined, isError: true, refetch: vi.fn() }) as unknown as ReturnType<typeof actual.useProjectTaskTypes>,
  };
});

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole("p-laura", "prj-mkx", "project_lead");
});

describe("Settings → Fields coi tipi che non si leggono", () => {
  it("mostra l'errore con il riprova, non una sezione monca", async () => {
    renderRoute("/p/MKX/settings/fields", "p-laura");
    await screen.findByRole("heading", { level: 1, name: "Fields" });
    expect(await screen.findByText("Couldn't load the fields.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Milestones" })).toBeNull();
  });
});
