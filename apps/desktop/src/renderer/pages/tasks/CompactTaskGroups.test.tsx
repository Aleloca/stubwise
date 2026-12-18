import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { failNext, getTaskByCode, listProjectStatuses, resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { setMatchMedia } from "../../test/setup";
import { renderRoute } from "../../test/renderRoute";
import { clearToasts } from "../../tasks-ui/Toast";
import { state } from "../../data/store";

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
});

const groupNames = () =>
  [...document.querySelectorAll<HTMLElement>("[data-task-group]")].map((g) => g.dataset.taskGroup);
const groupOf = (code: string) =>
  document.querySelector(`[data-task-row="${code}"]`)?.closest<HTMLElement>("[data-task-group]")
    ?.dataset.taskGroup;

/** La prima task del primo stato `todo` di MKX. */
async function firstTodo() {
  const statuses = await listProjectStatuses("prj-mkx");
  const todo = statuses.find((s) => s.family === "todo")!;
  await waitFor(() =>
    expect(document.querySelector(`[data-task-group="${todo.id}"] [data-task-row]`)).not.toBeNull(),
  );
  const row = document.querySelector<HTMLElement>(`[data-task-group="${todo.id}"] [data-task-row]`)!;
  return { code: row.dataset.taskRow!, statuses, todo };
}

describe("Tasks nel compatto: elenco raggruppato per stato", () => {
  it("la board diventa gruppi nell'ordine degli stati, senza la board", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const statuses = await listProjectStatuses("prj-mkx");
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    await waitFor(() => expect(groupNames()).toEqual(statuses.map((s) => s.id)));
    expect(document.querySelector("[data-column-header]")).toBeNull();
  });

  it("«Group by» e «Lanes» non ci sono: nel compatto non fanno nulla", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    await waitFor(() => expect(groupNames().length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /^Lanes/ })).toBeNull();
    cleanup();
    renderRoute("/p/MKX/tasks?view=list", "p-giulia");
    await waitFor(() => expect(groupNames().length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /^Group/ })).toBeNull();
  });

  it("anche la vista elenco è a gruppi per stato", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const statuses = await listProjectStatuses("prj-mkx");
    renderRoute("/p/MKX/tasks?view=list", "p-giulia");
    await waitFor(() => expect(groupNames()).toEqual(statuses.map((s) => s.id)));
  });

  it("«⋯ → Sposta in» cambia lo stato; il dettaglio aperto lo mostra (Review 2)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const statuses = await listProjectStatuses("prj-mkx");
    // Uno stato «attivo»: le chiuse escono dall'elenco col filtro di base della pagina.
    const target = [...statuses].reverse().find((s) => s.family === "active")!;
    const user = userEvent.setup();
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    const { code } = await firstTodo();
    // Il dettaglio della task, aperto con un tocco sulla riga.
    await user.click(document.querySelector<HTMLElement>(`[data-task-row="${code}"] [data-task-open]`)!);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-detail-panel]");
      if (!el) throw new Error("dettaglio non aperto");
      return el;
    });
    await user.click(screen.getByRole("button", { name: `Actions for ${code}` }));
    const menu = screen.getByRole("menu", { name: `Actions for ${code}` });
    await user.click(within(menu).getByRole("menuitemradio", { name: target.name }));
    await waitFor(() => expect((async () => (await getTaskByCode(code))!.statusId)()).resolves.toBe(target.id));
    await waitFor(() => expect(groupOf(code)).toBe(target.id));
    // Lo stesso annuncio della board.
    expect(screen.getByTestId("board-announcer")).toHaveTextContent(`${code} moved to ${target.name}.`);
    await waitFor(() => expect(panel).toHaveTextContent(target.name));
  });

  it("fetta 4b (verifica della review, C3): chiudere una task con bozze chiede prima, e «spostata» si annuncia solo dopo la conferma", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const statuses = await listProjectStatuses("prj-mkx");
    const closed = statuses.find((s) => s.family === "closed")!;
    // `t-mkx-1` ha bozze di Claude nel seme; nel seme è chiusa, qui la si riapre perché sia nell'elenco.
    const task = state.tasksById.get("t-mkx-1")!;
    task.statusId = statuses.find((s) => s.family === "todo")!.id;
    const code = task.code;
    const user = userEvent.setup();
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    await waitFor(() => expect(document.querySelector(`[data-task-row="${code}"]`)).not.toBeNull());
    const announcer = () => screen.getByTestId("board-announcer");
    const pick = async () => {
      await user.click(screen.getByRole("button", { name: `Actions for ${code}` }));
      await user.click(within(screen.getByRole("menu", { name: `Actions for ${code}` })).getByRole("menuitemradio", { name: closed.name }));
    };
    await pick();
    await screen.findByRole("dialog", { name: "Close with drafts to confirm?" });
    expect(announcer()).not.toHaveTextContent("moved to");
    await user.click(screen.getByRole("button", { name: "Don't close" }));
    expect(announcer()).not.toHaveTextContent("moved to");
    await pick();
    await user.click(await screen.findByRole("button", { name: "Close anyway" }));
    await waitFor(() => expect(announcer()).toHaveTextContent(`${code} moved to ${closed.name}.`));
  });

  it("se lo spostamento non riesce, la riga resta e il messaggio è quello della board", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    const { code, statuses, todo } = await firstTodo();
    const other = statuses.find((s) => s.id !== todo.id)!;
    failNext("updateTask");
    await user.click(screen.getByRole("button", { name: `Actions for ${code}` }));
    await user.click(screen.getByRole("menuitemradio", { name: other.name }));
    expect(await screen.findByRole("alert")).toHaveTextContent(`Couldn't move ${code}. It's back where it was.`);
    await waitFor(() => expect(groupOf(code)).toBe(todo.id));
  });

  it("senza tickets.edit niente «⋯», ma le righe si aprono", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/p/STW/tasks?view=board", "p-sara");
    await waitFor(() => expect(document.querySelector("[data-task-row]")).not.toBeNull());
    expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
    expect(document.querySelector("[data-task-row] button[data-task-open]")).not.toBeNull();
  });

  it("largo: la board di sempre", async () => {
    renderRoute("/p/MKX/tasks?view=board", "p-giulia");
    await waitFor(() => expect(document.querySelector("[data-column-header]")).not.toBeNull());
    expect(document.querySelector("[data-task-group]")).toBeNull();
  });
});
