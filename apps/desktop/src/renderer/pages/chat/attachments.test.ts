import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentRefusal, sendRefusalKey } from "./attachments";

// La casella della Chat nella build app (fetta 4): il controllo prima del
// caricamento. Un file senza tipo (il sistema non lo sa dire) si giudica
// dall'estensione; l'ultima parola resta al server.

beforeEach(() => vi.stubEnv("VITE_STUBWISE_BUILD", "app"));
afterEach(() => vi.unstubAllEnvs());

describe("attachmentRefusal", () => {
  it("tipo ed estensione coerenti: entra; un eseguibile no", () => {
    expect(attachmentRefusal(new File(["x"], "spec.pdf", { type: "application/pdf" }))).toBeNull();
    expect(attachmentRefusal(new File(["x"], "setup.exe", { type: "application/x-msdownload" }))).toBe("type");
  });

  it("senza tipo: decide l'estensione", () => {
    expect(attachmentRefusal(new File(["x"], "notes.pdf", { type: "" }))).toBeNull();
    expect(attachmentRefusal(new File(["x"], "archive.zip", { type: "" }))).toBeNull();
    expect(attachmentRefusal(new File(["x"], "setup.exe", { type: "" }))).toBe("type");
    expect(attachmentRefusal(new File(["x"], "no-extension", { type: "" }))).toBe("type");
  });
});

describe("sendRefusalKey", () => {
  it("i rifiuti dell'upload hanno ognuno la sua frase in «Not sent»", () => {
    for (const [error, key] of [
      ["invalid: attachmentQuota", "chat.attachments.notSent.quota"],
      ["invalid: attachmentName", "chat.attachments.notSent.name"],
      ["invalid: attachmentRate", "chat.attachments.notSent.rate"],
      ["invalid: attachmentFailed", "chat.attachments.notSent.failed"],
    ]) {
      expect(sendRefusalKey(new Error(error)), error).toBe(key);
    }
  });
});

describe("«From the project's Drive»: di quali progetti si scelgono i file", () => {
  it("un canale di progetto il suo; un DM o un privato quelli che vedo; un generale aperto nessuno", async () => {
    const { driveScopeOf } = await import("./attachments");
    expect(driveScopeOf({ kind: "project", visibility: "open", projectId: "p1" })).toEqual(["p1"]);
    expect(driveScopeOf({ kind: "project", visibility: "private", projectId: "p1" })).toEqual(["p1"]);
    expect(driveScopeOf({ kind: "dm", visibility: "private", projectId: null })).toBe("any");
    expect(driveScopeOf({ kind: "general", visibility: "private", projectId: null })).toBe("any");
    expect(driveScopeOf({ kind: "general", visibility: "open", projectId: null })).toBeNull();
  });
});
