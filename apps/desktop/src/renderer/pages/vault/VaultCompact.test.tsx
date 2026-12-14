import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// La Cassaforte nel formato compatto (tappa 5, decisione B di 46): il ‹ del
// dettaglio di una credenziale e di «Waiting for access» torna indietro nella
// cronologia, come gli altri pannelli (`useCloseToParent`); aperto da un
// link, va all'elenco senza uscire dall'app. Solo navigazione: niente di
// chiavi, rivelazioni o permessi.

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(COMPACT_QUERY, true);
});

const search = (router: ReturnType<typeof renderRoute>) =>
  router.state.location.search as { credential?: string; pending?: string };

const fullscreen = () =>
  waitFor(() => {
    const p = document.querySelector<HTMLElement>('[data-mode="fullscreen"]');
    expect(p).not.toBeNull();
    return p!;
  });

describe("il ‹ della Cassaforte nel compatto", () => {
  it("una credenziale aperta dall'elenco: ‹ torna indietro, avanti la riapre", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/vault", "p-roberta");
    await user.click(await screen.findByRole("button", { name: "Aruba hosting" }));
    await waitFor(() => expect(search(router).credential).toBe("cred-acq-aruba"));
    const opened = router.state.location.href;
    await user.click(within(await fullscreen()).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(search(router).credential).toBeUndefined());
    // Indietro, non una voce nuova.
    router.history.forward();
    await waitFor(() => expect(router.state.location.href).toBe(opened));
  });

  it("una credenziale aperta da un link: ‹ va all'elenco e resta nell'app", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/vault?credential=cred-acq-aruba", "p-roberta");
    await user.click(within(await fullscreen()).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(search(router).credential).toBeUndefined());
    expect(router.state.location.pathname).toBe("/vault");
  });

  it("«Waiting for access» aperto da «Review»: ‹ torna indietro, avanti lo riapre", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/vault", "p-roberta");
    await user.click(await screen.findByRole("button", { name: "Review" }));
    await waitFor(() => expect(search(router).pending).toBe("1"));
    const opened = router.state.location.href;
    await user.click(within(await fullscreen()).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(search(router).pending).toBeUndefined());
    router.history.forward();
    await waitFor(() => expect(router.state.location.href).toBe(opened));
  });
});
