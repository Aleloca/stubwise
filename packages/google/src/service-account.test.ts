import { generateKeyPairSync, createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDriveFolder, findFoldersByAppProperty, getFolderForCreation, listSubfolders } from "./drive.js";
import { parseServiceAccountKey, serviceAccountAssertion, serviceAccountToken, SERVICE_ACCOUNT_DRIVE_SCOPE } from "./service-account.js";
import { fakeFetch, jsonResponse } from "./test-support.js";

/**
 * Sviluppo prodotti, fetta 5, task 2: il service account dell'istanza (JWT
 * RS256, mai `sub`) e le scritture del Drive (le cartelle dei traguardi).
 */

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keyJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "service_account", project_id: "p", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM, ...over });
const KEY = { clientEmail: "sa@p.iam.gserviceaccount.com", privateKey: PEM, projectId: "p" };
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString()) as Record<string, unknown>;

describe("parseServiceAccountKey", () => {
  it("legge email e chiave", () => {
    expect(parseServiceAccountKey(keyJson())).toEqual({ ok: true, key: KEY });
  });

  it.each([
    ["non JSON", "{", "invalid_json"],
    ["un'altra credenziale", keyJson({ type: "authorized_user" }), "not_service_account"],
    ["senza email", keyJson({ client_email: "" }), "missing_fields"],
    ["senza chiave", keyJson({ private_key: undefined }), "missing_fields"],
    ["una chiave che non è una PEM", keyJson({ private_key: "-----BEGIN PRIVATE KEY-----\nxx\n-----END PRIVATE KEY-----" }), "invalid_private_key"],
  ])("%s → %s", (_, json, error) => {
    const r = parseServiceAccountKey(json);
    expect(r).toEqual({ ok: false, error });
    expect(JSON.stringify(r)).not.toContain("BEGIN");
  });
});

describe("serviceAccountAssertion", () => {
  it("RS256, iss, scope drive, aud dell'endpoint, un'ora; MAI `sub` (niente delega di dominio, D6)", () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const jwt = serviceAccountAssertion(KEY, [SERVICE_ACCOUNT_DRIVE_SCOPE], now);
    const [h, c, sig] = jwt.split(".");
    expect(decode(h!)).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = decode(c!);
    expect(claims).toEqual({ iss: KEY.clientEmail, scope: "https://www.googleapis.com/auth/drive", aud: "https://oauth2.googleapis.com/token", iat: 1797588000, exp: 1797588000 + 3600 });
    expect(claims).not.toHaveProperty("sub");
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("sul sorgente: il modulo non scrive mai il claim `sub` né `subject`", () => {
    const src = readFileSync(new URL("./service-account.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(src).not.toMatch(/\bsub\b|subject/);
  });
});

describe("serviceAccountToken", () => {
  it("il grant jwt-bearer sull'endpoint dei token", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ access_token: "at-sa", expires_in: 3599, token_type: "Bearer" })]);
    const t = await serviceAccountToken({ key: KEY }, { fetchImpl: impl });
    expect(t.accessToken).toBe("at-sa");
    const body = new URLSearchParams(calls[0]!.body!);
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(body.get("assertion")?.split(".")).toHaveLength(3);
  });

  it("un rifiuto di Google è un errore col suo codice, senza chiave né asserzione", async () => {
    const { impl } = fakeFetch([jsonResponse({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, { status: 400 })]);
    const err = await serviceAccountToken({ key: KEY }, { fetchImpl: impl }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400 });
    expect(String((err as Error).message)).not.toContain("BEGIN");
    expect(JSON.stringify(err)).not.toContain("eyJ");
  });
});

describe("le scritture del Drive (fetta 5)", () => {
  const BASE = "https://www.googleapis.com/drive/v3/files";

  it("la madre vista per crearci dentro: Drive condiviso e permesso", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ id: "m", name: "Prodotti", mimeType: "application/vnd.google-apps.folder", driveId: "d1", capabilities: { canAddChildren: true } })]);
    expect(await getFolderForCreation({ accessToken: "at", folderId: "m" }, { fetchImpl: impl })).toEqual({ id: "m", name: "Prodotti", isFolder: true, trashed: false, driveId: "d1", canAddChildren: true });
    expect(calls[0]!.params.get("supportsAllDrives")).toBe("true");
  });

  it("la madre sparita è `file_not_found`", async () => {
    const { impl } = fakeFetch([jsonResponse({ error: { code: 404, message: "File not found" } }, { status: 404 })]);
    await expect(getFolderForCreation({ accessToken: "at", folderId: "x" }, { fetchImpl: impl })).rejects.toMatchObject({ code: "file_not_found" });
  });

  it("crea una cartella nella madre, con le appProperties, sui Drive condivisi", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ id: "c1", name: "Lancio" })]);
    expect(await createDriveFolder({ accessToken: "at", name: "Lancio", parentId: "m", appProperties: { stubwiseCreation: "k1" } }, { fetchImpl: impl })).toEqual({ id: "c1", name: "Lancio" });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.startsWith(BASE)).toBe(true);
    expect(calls[0]!.params.get("supportsAllDrives")).toBe("true");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ name: "Lancio", mimeType: "application/vnd.google-apps.folder", parents: ["m"], appProperties: { stubwiseCreation: "k1" } });
  });

  it("ritrova una cartella per proprietà, e le sottocartelle per nome", async () => {
    const { impl, calls } = fakeFetch([jsonResponse({ files: [{ id: "c1", name: "Lancio" }] }), jsonResponse({ files: [{ id: "s1", name: "Analisi" }] })]);
    expect(await findFoldersByAppProperty({ accessToken: "at", parentId: "m", key: "stubwiseCreation", value: "k'1" }, { fetchImpl: impl })).toEqual([{ id: "c1", name: "Lancio" }]);
    expect(calls[0]!.params.get("q")).toBe("trashed = false and mimeType = 'application/vnd.google-apps.folder' and 'm' in parents and appProperties has { key='stubwiseCreation' and value='k\\'1' }");
    expect(calls[0]!.params.get("corpora")).toBe("allDrives");
    expect(await listSubfolders({ accessToken: "at", parentId: "c1", max: 10 }, { fetchImpl: impl })).toEqual([{ id: "s1", name: "Analisi" }]);
  });

  it("le sottocartelle si leggono pagina dopo pagina, fino al tetto (review della #228, 5)", async () => {
    const { impl, calls } = fakeFetch([
      jsonResponse({ files: [{ id: "a", name: "A" }, { id: "b", name: "B" }], nextPageToken: "p2" }),
      jsonResponse({ files: [{ id: "c", name: "C" }], nextPageToken: "p3" }),
    ]);
    expect((await listSubfolders({ accessToken: "at", parentId: "c1", max: 3 }, { fetchImpl: impl })).map((f) => f.id)).toEqual(["a", "b", "c"]);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.params.get("pageToken")).toBe("p2");
  });
});
