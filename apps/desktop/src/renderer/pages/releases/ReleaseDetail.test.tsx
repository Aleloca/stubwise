import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { releases as releasesApi, resetApi, setLatency } from "../../data/api";
import { FAILED_LOG_LINES } from "../../data/seed/releases/releases";
import { setSessionPersonId } from "../../data/session";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { setLanguage } from "../../i18n";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { expectNoDeploy } from "../../test/noDeploy";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";
import { LOG_TAIL } from "./RunLog";

// Il dettaglio di un rilascio (Task 8, shape releases.md §6): «Now» col
// punto in cui è fallito, «Fai sistemare a Claude» (una sola task), il log
// lungo, lo stato non disponibile, i «Simula» e R-G5.

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
});
afterEach(() => {
  resetViewerGrants();
  act(() => setLanguage("en"));
});

const release = (code: string) => state.releases.find((r) => r.code === code)!;

async function openRelease(code: string, person = "p-laura") {
  const router = renderRoute(`/p/${code.split("-")[0]}/releases/${code}`, person);
  await screen.findByRole("region", { name: "Now" });
  return router;
}

describe("Release detail — server della repository (R-L2)", () => {
  it("un rilascio di audin-admin non in produzione nomina SRV-4, mai SRV-3, nel Now e nel «Simula»", async () => {
    const prod = state.environments.find((e) => e.id === "env-aud-prod")!;
    prod.servers.find((s) => s.serverCode === "SRV-4")!.reportedSha =
      "0f0e0d0c0b0a09080706050403020100ffeeddcc";
    state.releases.push({
      ...structuredClone(release("AUD-V2")),
      id: "rel-aud-admin-ui",
      code: "AUD-V9",
      repositoryId: "repo-aud-admin",
      pr: { repo: "audin/audin-admin", number: 31 },
      mergeSha: "7c1e9a4b2d6f8e0a3c5b7d9f1e2a4c6b8d0f2e4a",
      runs: [],
      seenInProductionAt: null,
      fixTaskId: null,
    });
    await openRelease("AUD-V9");
    const now = screen.getByRole("region", { name: "Now" });
    expect(now).toHaveTextContent("SRV-4 still runs 0f0e0d0");
    expect(now).not.toHaveTextContent("SRV-3");
    expect(
      screen.getByRole("button", { name: "Simulate the commit appearing on SRV-4" }),
    ).toBeInTheDocument();
  });
});

describe("Release detail — fallito", () => {
  it("la frase prima del log: dove è fallito, le due azioni e la riga-confine", async () => {
    await openRelease("AUD-V3");
    const now = screen.getByRole("region", { name: "Now" });
    expect(
      within(now).getByText("Failed at “Run migrations” in “Deploy to production”"),
    ).toBeInTheDocument();
    expect(within(now).getByRole("button", { name: "Fix it with Claude" })).toBeInTheDocument();
    expect(within(now).getByRole("button", { name: "Ask Claude to explain" })).toBeInTheDocument();
    expect(
      within(now).getByText(
        "Stubwise doesn't re-run pipelines. Fix the cause, merge the fix: it becomes a new release.",
      ),
    ).toBeInTheDocument();
    // «Now» viene prima del log nel documento.
    const log = screen.getByRole("region", { name: /^Log of Deploy to production/ });
    expect(now.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expectNoDeploy();
    act(() => setLanguage("it"));
    await screen.findByRole("region", { name: "Adesso" });
    expectNoDeploy();
  });

  it("log da 5000 righe: si apre con le ultime 40; «Show all» disegna solo una finestra, in fondo", async () => {
    await openRelease("AUD-V3");
    const log = screen.getByRole("region", { name: /^Log of Deploy to production, 5,012 lines/ });
    expect(within(log).getByText("Last 40 of 5,012 lines")).toBeInTheDocument();
    expect(log.querySelectorAll("[data-log-line]")).toHaveLength(LOG_TAIL);
    expect(log.querySelector(`[data-log-line="${FAILED_LOG_LINES}"]`)).not.toBeNull();

    const started = performance.now();
    await userEvent.click(within(log).getByRole("button", { name: "Show all" }));
    // Non blocca: si disegnano pochi blocchi, non 5000 righe; l'ultima c'è.
    const drawn = log.querySelectorAll("[data-log-line]").length;
    expect(drawn).toBeGreaterThan(LOG_TAIL);
    expect(drawn).toBeLessThanOrEqual(400);
    // Da tastiera il log si scorre: il contenitore prende il fuoco.
    expect(log.querySelector("[data-log-scroller]")).toHaveAttribute("tabindex", "0");
    expect(log.querySelector(`[data-log-line="${FAILED_LOG_LINES}"]`)).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(2000);

    // «Find in log»: le corrispondenze in tutto il log, non solo nella finestra.
    await userEvent.click(within(log).getByRole("button", { name: "Find in log" }));
    await userEvent.type(within(log).getByRole("searchbox", { name: "Find in log" }), "chunk 1:");
    expect(within(log).getByText("1 of 1")).toBeInTheDocument();
    await waitFor(() => expect(log.querySelector("[data-log-line='53']")).not.toBeNull());
    expect(log.querySelector("[data-log-match]")).not.toBeNull();

    await userEvent.click(within(log).getByRole("button", { name: "Show less" }));
    expect(log.querySelectorAll("[data-log-line]")).toHaveLength(LOG_TAIL);
  });

  it("senza repos.view il log non c'è, il passo fallito resta", async () => {
    grantProjectRole("p-elena", "prj-aud", "contributor");
    await openRelease("AUD-V3", "p-elena");
    expect(screen.getByText("Run migrations")).toBeInTheDocument();
    expect(
      screen.getByText("The log is visible to people who can see AUD's code."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Log of/ })).toBeNull();
  });

  it("anteprima della task in italiano: titolo dal passo fallito e task correlata", async () => {
    const v2 = release("AUD-V2");
    v2.runs[1]!.status = "failed";
    v2.runs[1]!.failedStep = "Run migrations";
    await openRelease("AUD-V2");
    act(() => setLanguage("it"));
    await userEvent.click(screen.getByRole("button", { name: "Fai sistemare a Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Fai sistemare AUD-V2 a Claude" });
    expect(
      within(dialog).getByText("Sistema il rilascio AUD-V2: il passo «Run migrations» è fallito"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/correlata a AUD-8/)).toBeInTheDocument();
  });

  it("«Fai sistemare» due volte apre la stessa task", async () => {
    await openRelease("AUD-V3");
    await userEvent.click(screen.getByRole("button", { name: "Fix it with Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Fix AUD-V3 with Claude" });
    expect(
      within(dialog).getByText("Fix release AUD-V3: “Run migrations” failed"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/last 40 lines/)).toBeInTheDocument();
    // Nel frattempo qualcun altro (o un altro clic) l'ha già chiesto.
    setSessionPersonId("p-laura");
    const first = await releasesApi.fixRelease("AUD-V3");
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Anything Claude should know?" }),
      "Backfill first",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create task and start Claude" }),
    );
    // Non «created»: era già in riparazione, e la nota diventa un commento della task.
    expect(
      await screen.findByText(
        `Already being fixed in ${first.code}: your note was added as a comment`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(`${first.code} created`)).toBeNull();
    expect(
      state.tasks.filter((t) => t.releaseRef?.releaseId === release("AUD-V3").id),
    ).toHaveLength(1);
    expect(
      state.activity.some(
        (a) => a.taskId === first.id && a.kind === "comment" && a.body === "Backfill first",
      ),
    ).toBe(true);
    const now = screen.getByRole("region", { name: "Now" });
    expect(
      await within(now).findByText(`Claude is fixing it in ${first.code}`),
    ).toBeInTheDocument();
    expect(within(now).queryByRole("button", { name: "Fix it with Claude" })).toBeNull();
  });

  it("final I1: col budget del mese raggiunto il bottone dice «Create task» e la frase del budget sta sopra (a chi non ha plans.approve)", async () => {
    state.instance.simulate.budgetReached = true;
    // D-7.1: Marco (runs.start, senza plans.approve) è fermato dal budget.
    await openRelease("AUD-V3", "p-marco");
    await userEvent.click(screen.getByRole("button", { name: "Fix it with Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Fix AUD-V3 with Claude" });
    expect(
      within(dialog).queryByRole("button", { name: "Create task and start Claude" }),
    ).toBeNull();
    const line = dialog.querySelector<HTMLElement>('[data-ai-block="monthly_budget"]')!;
    expect(line).toHaveTextContent(
      "The monthly AI budget is used up. New work waits until someone raises it. Who?",
    );
    // Non la frase del permesso: Marco può avviare Claude.
    expect(dialog).not.toHaveTextContent("The task will wait for someone who can start Claude");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(release("AUD-V3").fixTaskId).not.toBeNull());
    expect(state.conversations.some((c) => c.taskId === release("AUD-V3").fixTaskId)).toBe(false);
  });

  it("col budget del mese raggiunto, chi ha plans.approve (D-7.1) crea la task e avvia Claude, senza la frase del budget", async () => {
    state.instance.simulate.budgetReached = true;
    await openRelease("AUD-V3");
    await userEvent.click(screen.getByRole("button", { name: "Fix it with Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Fix AUD-V3 with Claude" });
    expect(dialog.querySelector('[data-ai-block="monthly_budget"]')).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task and start Claude" }));
    await waitFor(() => expect(release("AUD-V3").fixTaskId).not.toBeNull());
    await waitFor(() =>
      expect(state.conversations.some((c) => c.taskId === release("AUD-V3").fixTaskId)).toBe(true),
    );
  });

  it("Marco (runs.start, senza plans.approve) legge il gate del piano; la nota entra nella task", async () => {
    await openRelease("AUD-V3", "p-marco");
    await userEvent.click(screen.getByRole("button", { name: "Fix it with Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Fix AUD-V3 with Claude" });
    expect(within(dialog).getByText(/Claude will write a plan first/)).toBeInTheDocument();
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Anything Claude should know?" }),
      "Backfill first",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create task and start Claude" }),
    );
    await waitFor(() => expect(release("AUD-V3").fixTaskId).not.toBeNull());
    expect(state.tasksById.get(release("AUD-V3").fixTaskId!)!.description).toContain(
      "Backfill first",
    );
  });
});

describe("Release detail — stato non disponibile", () => {
  function unavailable() {
    const r = release("AUD-V3");
    r.runs = [];
    state.environments.find((e) => e.id === "env-aud-prod")!.servers = [];
  }

  it("con environments.manage: il link agli ambienti", async () => {
    unavailable();
    await openRelease("AUD-V3");
    const now = screen.getByRole("region", { name: "Now" });
    expect(
      within(now).getByText("The production environment has no server linked"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(now).getByRole("link", { name: "Set up environments" })).toBeInTheDocument(),
    );
  });

  it("senza environments.manage: la frase, nessun link", async () => {
    unavailable();
    await openRelease("AUD-V3", "p-elena");
    const now = screen.getByRole("region", { name: "Now" });
    await within(now).findByText(/Someone who manages AUD's environments/);
    expect(within(now).queryByRole("link", { name: "Set up environments" })).toBeNull();
  });
});

describe("Release detail — prototipo e R-G5", () => {
  it("ogni «Simula» sta nel riquadro «Prototype only», e simula un esito, non un avvio", async () => {
    renderRoute("/p/STW/releases/STW-V2", "p-laura");
    const now = await screen.findByRole("region", { name: "Now" });
    expect(within(now).getByText("Not in production yet")).toBeInTheDocument();
    const box = await screen.findByRole("region", { name: "Prototype only" });
    expect(within(box).getByText(/They don't start anything\./)).toBeInTheDocument();
    for (const b of screen.getAllByRole("button", { name: /^Simulate/ })) {
      expect(b.closest("[data-prototype-only]")).not.toBeNull();
    }
    await userEvent.click(
      within(box).getByRole("button", { name: "Simulate the commit appearing on SRV-2" }),
    );
    expect(await within(now).findByText(/^In production since/)).toBeInTheDocument();
  });

  it("AUD-V99 e un rilascio che non si vede dicono la stessa cosa", async () => {
    renderRoute("/p/AUD/releases/AUD-V99", "p-laura");
    expect(
      await screen.findByRole("heading", {
        name: "This release doesn't exist or you can't see it.",
      }),
    ).toBeInTheDocument();
    document.body.innerHTML = "";
    renderRoute("/p/AUD/releases/AUD-V3", "p-sara");
    expect(
      await screen.findByRole("heading", {
        name: "This release doesn't exist or you can't see it.",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Invoices with the VAT number")).toBeNull();
  });
});

describe("Release detail — rilasci unici: la nota e i push diretti", () => {
  it("la nota del giro della notte: titolo, testo in Markdown, le pagine toccate portano ai Docs; le note della PR stanno sopra", async () => {
    release("STW-V1").releaseNotes = "- STW-9: focus ring";
    const router = await openRelease("STW-V1");
    const note = screen.getByRole("region", { name: "Release note" });
    expect(note).toHaveTextContent("A visible focus ring in the notifications panel");
    expect(note).toHaveTextContent("Moving through the notifications with the keyboard");
    expect(within(note).getByText("Minor")).toBeInTheDocument();
    const prNotes = screen.getByRole("region", { name: "Release notes" });
    // [RU 6]: le note della PR prima della nota generata.
    expect(
      prNotes.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(within(note).getByRole("link", { name: /Notifications and quiet hours/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/p\/STW\/docs\/stubwise\//),
    );
  });

  it("senza nota: «Note coming tonight»; un rilascio che raccoglie ancora push lo dice", async () => {
    await openRelease("AUD-V3");
    expect(screen.getByRole("region", { name: "Release note" })).toHaveTextContent(
      "Note coming tonight: it's written from the release's commits.",
    );
  });

  it("un push diretto: «Direct push» al posto della PR, chi ha pushato, «See the changes», «History rewritten», la nota in arrivo", async () => {
    Object.assign(release("STW-V2"), {
      origin: "push",
      prUrl: "https://github.com/stubwise/stubwise/compare/aaaaaaa...d4e5f6a",
      rewritten: true,
      open: true,
      note: null,
      viaStubwise: false,
    });
    await openRelease("STW-V2");
    const header = screen.getByRole("heading", { level: 1 }).parentElement!;
    expect(header).toHaveTextContent("Pushed by Marco");
    expect(header).toHaveTextContent("Direct push");
    expect(header).not.toHaveTextContent("#405");
    expect(header).not.toHaveTextContent("outside Stubwise");
    expect(header).toHaveTextContent("History rewritten");
    expect(screen.getByRole("link", { name: /See the changes/ })).toHaveAttribute(
      "href",
      "https://github.com/stubwise/stubwise/compare/aaaaaaa...d4e5f6a",
    );
    expect(screen.getByRole("region", { name: "Release note" })).toHaveTextContent(
      "This release is still collecting pushes",
    );
  });

  it("in italiano: «Push diretto», «Nota del rilascio», «La nota arriva stanotte»", async () => {
    act(() => setLanguage("it"));
    Object.assign(release("STW-V2"), { origin: "push", prUrl: "https://example.test/c" });
    renderRoute("/p/STW/releases/STW-V2", "p-laura");
    await screen.findByRole("region", { name: "Adesso" });
    expect(screen.getAllByText("Push diretto").length).toBeGreaterThan(0);
    expect(screen.getByRole("region", { name: "Nota del rilascio" })).toHaveTextContent(
      "La nota arriva stanotte",
    );
  });
});
