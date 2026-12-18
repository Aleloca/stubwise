import { describe, expect, it } from "vitest";
import { buildCliArgs } from "./cli-args.js";
import { toolEventsOf } from "./streaming-cli.js";

/**
 * Due pezzi del runner nati con la fetta 4b (il lavoro di analisi): gli eventi
 * degli strumenti dallo stream (`onToolEvent`) e il file di settings del run
 * (`--settings`, dove sta la guardia di WebFetch).
 */
describe("toolEventsOf", () => {
  it("una chiamata dall'assistente e il suo risultato col nome; l'eco di un intervento no", () => {
    const names = new Map<string, string>();
    expect(
      toolEventsOf({ type: "assistant", message: { content: [{ type: "text", text: "cerco" }, { type: "tool_use", id: "t1", name: "WebFetch", input: { url: "https://example.com" } }] } }, names),
    ).toEqual([{ kind: "use", id: "t1", name: "WebFetch", input: { url: "https://example.com" } }]);
    expect(
      toolEventsOf({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: [{ type: "text", text: "negato" }, { type: "text", text: "davvero" }] }] } }, names),
    ).toEqual([{ kind: "result", id: "t1", name: "WebFetch", isError: true, text: "negato\ndavvero" }]);
    expect(toolEventsOf({ type: "user", isReplay: true, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] } }, names)).toEqual([]);
    expect(toolEventsOf({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "ignoto", content: "x" }] } }, names)).toEqual([
      { kind: "result", id: "ignoto", name: null, isError: false, text: "x" },
    ]);
    expect(toolEventsOf({ type: "result" }, names)).toEqual([]);
  });
});

describe("--settings", () => {
  const base = { usage: { operation: "task_analysis" as const, projectId: null }, cwd: "/tmp/x", prompt: "p", maxTurns: 1, timeoutMs: 1000 };
  it("solo se il run ha il suo file, dopo le sorgenti spente", () => {
    expect(buildCliArgs(base, "json")).not.toContain("--settings");
    const args = buildCliArgs({ ...base, settingSources: "", settingsFile: "/tmp/s.json" }, "json");
    expect(args.indexOf("--settings")).toBe(args.indexOf("--setting-sources") + 2);
    expect(args[args.indexOf("--settings") + 1]).toBe("/tmp/s.json");
  });
});
