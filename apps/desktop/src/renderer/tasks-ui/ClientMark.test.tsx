import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../data/api";
import { renderWithData } from "../test/renderWithData";
import { ClientMark } from "./ClientMark";

// Il segno dell'azienda su una riga di lista e board (Wilco 3, review della
// #221, D1): il nome col ruolo accanto, anche nel titolo e nel nome accessibile.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("ClientMark", () => {
  it("nome e ruoli, nel testo, nel titolo e nel nome accessibile", async () => {
    renderWithData(<ClientMark projectId="prj-mkx" clientId="pcl-mkx-lumen" />, { personId: "p-giulia" });
    const mark = await screen.findByLabelText("Studio Lumen · Supplier · Partner");
    expect(mark).toHaveAttribute("title", "Studio Lumen · Supplier · Partner");
    expect(mark).toHaveTextContent("Studio LumenSupplier · Partner");
  });
});
