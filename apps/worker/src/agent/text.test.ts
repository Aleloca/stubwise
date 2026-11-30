import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FakeAgentRunner } from "./fake.js";
import type { UsageTag } from "./runner.js";
import { capText, diagnoseAgentJson, outputOrThrow, parseAgentJson, runAgentText, runAgentTextRaw } from "./text.js";

const TAG: UsageTag = { operation: "summary", projectId: null };

/**
 * Helper condivisi dei run "di solo testo" dell'agente (report giornaliero,
 * intake/estimate del backlog, riassunti della fase 5). I test coprono il
 * contratto che i tre adottanti davano per scontato quando ognuno aveva la
 * propria copia: exit ≠ 0 → nessun testo, output vuoto → nessun testo, parse
 * JSON difensivo, troncamento marcato.
 */

describe("runAgentTextRaw", () => {
  it("restituisce il risultato grezzo anche su exit ≠ 0: il testo del limite non si perde", async () => {
    const limit = "You've hit your session limit · resets 6pm (UTC)";
    const runner = new FakeAgentRunner({ output: limit, exitCode: 1 });

    const result = await runAgentTextRaw(runner, { usage: TAG, prompt: "riassumi", cwd: "/tmp", timeoutMs: 1000 });

    expect(result.exitCode).toBe(1);
    expect(result.output).toBe(limit);
  });

  it("stesse opzioni del run di runAgentText (plan, 3 turni, dir temporanea propria)", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });

    await runAgentTextRaw(runner, { usage: TAG, prompt: "p", timeoutMs: 1000 });

    expect(runner.calls[0]!.permissionMode).toBe("plan");
    expect(runner.calls[0]!.maxTurns).toBe(3);
    expect(existsSync(runner.calls[0]!.cwd)).toBe(false);
  });

  it("inoltra l'etichetta del run tale e quale", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });
    const usage: UsageTag = { operation: "daily_report", projectId: "p-1", record: false };

    await runAgentTextRaw(runner, { usage, prompt: "p", timeoutMs: 1000 });

    expect(runner.calls[0]!.usage).toEqual(usage);
  });
});

describe("runAgentText", () => {
  it("exit 0 con output → il testo trimmato", async () => {
    const runner = new FakeAgentRunner({ output: "  Riassunto del piano.\n" });

    const text = await runAgentText(runner, { usage: TAG,
      prompt: "riassumi",
      cwd: "/tmp",
      timeoutMs: 1000,
    });

    expect(text).toBe("Riassunto del piano.");
  });

  it("exit ≠ 0 → null (nessun testo da un run crashato)", async () => {
    const runner = new FakeAgentRunner({ output: "output parziale", exitCode: 1 });

    const text = await runAgentText(runner, { usage: TAG,
      prompt: "riassumi",
      cwd: "/tmp",
      timeoutMs: 1000,
    });

    expect(text).toBeNull();
  });

  it("output vuoto → null", async () => {
    const runner = new FakeAgentRunner({ output: "   \n  " });

    const text = await runAgentText(runner, { usage: TAG,
      prompt: "riassumi",
      cwd: "/tmp",
      timeoutMs: 1000,
    });

    expect(text).toBeNull();
  });

  it("permissionMode 'plan' e maxTurns 3 di default", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });

    await runAgentText(runner, { usage: TAG, prompt: "riassumi", cwd: "/tmp", timeoutMs: 1000 });

    expect(runner.calls[0]!.permissionMode).toBe("plan");
    expect(runner.calls[0]!.maxTurns).toBe(3);
  });

  it("session passata solo quando presente", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });
    const session = { sessionId: "s1", label: "pr_summary" as const };

    await runAgentText(runner, { usage: TAG, prompt: "p", cwd: "/tmp", timeoutMs: 1000 });
    await runAgentText(runner, { usage: TAG, prompt: "p", cwd: "/tmp", timeoutMs: 1000, session });

    expect("session" in runner.calls[0]!).toBe(false);
    expect(runner.calls[1]!.session).toEqual(session);
  });

  it("model e provider passati solo quando presenti", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });

    await runAgentText(runner, { usage: TAG, prompt: "p", cwd: "/tmp", timeoutMs: 1000 });
    await runAgentText(runner, { usage: TAG,
      prompt: "p",
      cwd: "/tmp",
      timeoutMs: 1000,
      model: "haiku",
      maxTurns: 5,
    });

    expect("model" in runner.calls[0]!).toBe(false);
    expect("provider" in runner.calls[0]!).toBe(false);
    expect(runner.calls[1]!.model).toBe("haiku");
    expect(runner.calls[1]!.maxTurns).toBe(5);
  });

  it("cwd assente → dir temporanea usata per il run e rimossa alla fine", async () => {
    const runner = new FakeAgentRunner({ output: "ok" });

    const text = await runAgentText(runner, { usage: TAG, prompt: "riassumi", timeoutMs: 1000 });

    expect(text).toBe("ok");
    const usedCwd = runner.calls[0]!.cwd;
    expect(usedCwd).toBeTruthy();
    expect(usedCwd).not.toBe("/tmp");
    expect(existsSync(usedCwd)).toBe(false);
  });

  it("cwd assente → la dir temporanea è rimossa anche se il run lancia", async () => {
    let seenCwd = "";
    const runner = new FakeAgentRunner({
      script: (opts) => {
        seenCwd = opts.cwd;
        throw new Error("boom");
      },
    });

    await expect(
      runAgentText(runner, { usage: TAG, prompt: "riassumi", timeoutMs: 1000 }),
    ).rejects.toThrow(/boom/);
    expect(seenCwd).toBeTruthy();
    expect(existsSync(seenCwd)).toBe(false);
  });
});

describe("parseAgentJson", () => {
  const schema = z.object({ title: z.string(), n: z.number() });

  it("estrae l'oggetto da un fence ```json", () => {
    const parsed = parseAgentJson(schema, '```json\n{"title":"a","n":1}\n```');
    expect(parsed).toEqual({ title: "a", n: 1 });
  });

  it("estrae l'oggetto con preambolo e postambolo attorno", () => {
    const parsed = parseAgentJson(schema, 'Ecco:\n{"title":"a","n":1}\nFine.');
    expect(parsed).toEqual({ title: "a", n: 1 });
  });

  it("JSON invalido → null", () => {
    expect(parseAgentJson(schema, "non è json")).toBeNull();
  });

  it("JSON valido ma non conforme allo schema → null", () => {
    expect(parseAgentJson(schema, '{"title":"a"}')).toBeNull();
  });
});

describe("capText", () => {
  it("testo sotto il tetto → invariato, nessun marcatore", () => {
    expect(capText("riga1\nriga2", 100, "[troncato]")).toBe("riga1\nriga2");
  });

  it("testo sopra il tetto → troncato con marcatore, senza spezzare una riga", () => {
    const text = ["riga uno", "riga due", "riga tre"].join("\n");

    const capped = capText(text, 20, "[troncato]");

    expect(capped).toContain("[troncato]");
    expect(capped).not.toContain("riga tre");
    // Nessuna riga tagliata a metà: ogni riga presente lo è per intero.
    for (const line of capped.split("\n")) {
      if (line === "" || line === "[troncato]") continue;
      expect(text.split("\n")).toContain(line);
    }
  });

  it("prima riga più lunga del tetto → tenuta comunque, col marcatore", () => {
    const text = "una riga molto molto lunga\nseconda";

    const capped = capText(text, 5, "[troncato]");

    expect(capped).toContain("una riga molto molto lunga");
    expect(capped).toContain("[troncato]");
    expect(capped).not.toContain("seconda");
  });
});

describe("outputOrThrow", () => {
  it("exit 0 → l'output grezzo", () => {
    expect(outputOrThrow({ output: " {\"a\":1} ", exitCode: 0 }, "intake")).toBe(' {"a":1} ');
  });

  it("exit ≠ 0 → lancia con etichetta ed exit code", () => {
    expect(() => outputOrThrow({ output: "x", exitCode: 1 }, "intake (merge)")).toThrow(
      /intake \(merge\).*exit 1/,
    );
  });
});

describe("diagnoseAgentJson: la forma di un output scartato, mai il suo testo", () => {
  const schema = z.object({ importance: z.enum(["high", "normal", "low"]), summary: z.string(), projects: z.array(z.object({ projectId: z.string() })) }).strict();
  const SECRET = "Il codice IBAN del cliente Rossi è IT60X0542811101000000123456";

  it("non json: solo la lunghezza", () => {
    expect(diagnoseAgentJson(schema, SECRET)).toBe(`non è json (lunghezza ${SECRET.length})`);
  });

  it("un enum sbagliato, un campo mancante e chiavi in più: percorso, codice e valori attesi dallo schema", () => {
    const raw = JSON.stringify({ importance: "urgente", projects: [{}], [SECRET]: 1 });
    const out = diagnoseAgentJson(schema, raw);
    expect(out).toContain("json fuori schema");
    expect(out).toContain(`importance: invalid_value, valori "high"|"normal"|"low"`);
    expect(out).toContain("summary: invalid_type, atteso string");
    expect(out).toContain("projects.0.projectId: invalid_type, atteso string");
    expect(out).toContain("1 chiavi in più");
    // Niente del contenuto dell'output: né il valore sbagliato né una chiave scelta dal modello.
    expect(out).not.toContain("urgente");
    expect(out).not.toContain("IBAN");
    expect(out).not.toContain("Rossi");
  });

  it("json dentro altro testo, o in un recinto: lo dice, e il testo intorno non compare", () => {
    expect(diagnoseAgentJson(schema, `Ecco: ${SECRET} {"importance":"low"}`)).toMatch(/^json dentro altro testo fuori schema/);
    expect(diagnoseAgentJson(schema, `Ecco: ${SECRET} {"importance":"low"}`)).not.toContain("Rossi");
    expect(diagnoseAgentJson(schema, '```json\n{"importance":"low","summary":"x","projects":[]}\n```')).toMatch(/^json in un recinto valido/);
  });
});
