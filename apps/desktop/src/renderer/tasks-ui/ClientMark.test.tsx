import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../data/api";
import { state } from "../data/store";
import { renderWithData } from "../test/renderWithData";
import { ClientMark } from "./ClientMark";

// Il segno dell'azienda su una riga di lista e board (Sviluppo prodotti, fetta 3, review della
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

  it("review della #221: un'azienda coi soli ruoli che l'app non conosce ha il nome, senza separatore pendente", async () => {
    state.projectClients.find((c) => c.id === "pcl-mkx-lumen")!.roles = [];
    renderWithData(<ClientMark projectId="prj-mkx" clientId="pcl-mkx-lumen" />, { personId: "p-giulia" });
    const mark = await screen.findByLabelText("Studio Lumen");
    expect(mark).toHaveAttribute("title", "Studio Lumen");
    expect(mark).toHaveTextContent(/^Studio Lumen$/);
    expect(mark.querySelector("[data-company-roles]")).toBeNull();
  });
});

