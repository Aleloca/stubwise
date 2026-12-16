import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { claudeRunText } from "./claudeRun";

// Sviluppo prodotti, fetta 2 (review della #220, D2): nella build app, una task assegnata a Claude
// ma bloccata torna con `claudeRun: "refused:blocked_by_open"`, e la frase lo dice.
describe("claudeRunText: il blocco vero", () => {
  it("una task bloccata assegnata a Claude dice perché il lavoro non è partito", () => {
    const text = claudeRunText(i18n.t.bind(i18n), { code: "MKX-14", claudeRun: "refused:blocked_by_open" } as never);
    expect(text).toBe("MKX-14 is assigned to Claude, but the work didn't start: it's blocked by a task that's still open.");
  });
});
