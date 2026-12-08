import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { renderWithData } from "../../test/renderWithData";
import { NewDmDialog } from "./NewDmDialog";

// API pubbliche, fetta 1: l'utente di servizio di una chiave API è fra le
// persone (il registro ne dice il nome), ma non si sceglie per un messaggio.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("NewDmDialog", () => {
  it("non offre l'utente di servizio di una chiave API", async () => {
    renderWithData(<NewDmDialog onOpened={vi.fn()} onClose={vi.fn()} />, { personId: "p-roberta" });
    await screen.findByRole("dialog", { name: "New message" });
    await waitFor(() => expect(document.querySelector('[data-person-option="p-laura"]')).not.toBeNull());
    expect(document.querySelector('[data-person-option="p-key-acme"]')).toBeNull();
    expect(document.querySelector('[data-person-option="p-key-report"]')).toBeNull();
  });
});
