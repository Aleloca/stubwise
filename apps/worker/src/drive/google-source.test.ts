import { generateKeyPairSync, randomUUID } from "node:crypto";
import { driveFolderLinks, encrypt, googleAccounts, googleWorkspaces, instanceSettings, projectMembers, roles, users } from "@stubwise/db";
import { resetServiceAccountTokenCache } from "@stubwise/notifications";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoogleDriveSource, DRIVE_READONLY_SCOPE } from "./google-source.js";

/**
 * La sorgente Google del contenuto (area 6, F5b, B3): si legge SOLO con la
 * casella del riferimento; una casella mancante, disattivata o senza
 * `drive.readonly` non legge (e non chiama Google).
 */

const KEY = Buffer.alloc(32, 8);
let t: TestDb;
let ws: string;
let projectId: string;
beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedRepository(t.db));
  ws = (await t.db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: encrypt("s", KEY) }).returning())[0]!.id;
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

async function box(over: Partial<typeof googleAccounts.$inferInsert> = {}) {
  const [u] = await t.db.insert(users).values({ email: `u-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" }).returning();
  return (await t.db.insert(googleAccounts).values({ userId: u!.id, workspaceId: ws, email: `b-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: encrypt("r", KEY), scopes: ["openid", DRIVE_READONLY_SCOPE], ...over }).returning())[0]!.id;
}

describe("createGoogleDriveSource", () => {
  const calls: string[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "at", expires_in: 3600, token_type: "Bearer" }), { status: 200 });
    return new Response("testo del doc", { status: 200 });
  };

  it("senza casella, disattivata o senza drive.readonly: access_lost, e Google non viene chiamato", async () => {
    calls.length = 0;
    const source = createGoogleDriveSource({ db: t.db, encryptionKey: KEY, fetchImpl });
    const file = { googleFileId: "g1", mime: "application/vnd.google-apps.document" };
    expect(await source({ ...file, googleAccountId: null })).toEqual({ gone: "access_lost" });
    expect(await source({ ...file, googleAccountId: await box({ disabledAt: new Date(), disabledReason: "invalid_grant" }) })).toEqual({ gone: "access_lost" });
    expect(await source({ ...file, googleAccountId: await box({ scopes: ["openid"] }) })).toEqual({ gone: "access_lost" });
    expect(calls).toEqual([]);
  });

  it("con la casella giusta: il token di QUELLA casella e l'export del Doc", async () => {
    calls.length = 0;
    const source = createGoogleDriveSource({ db: t.db, encryptionKey: KEY, fetchImpl });
    const out = await source({ googleFileId: "g1", mime: "application/vnd.google-apps.document", googleAccountId: await box() });
    expect("stream" in out && out.mime).toBe("text/plain");
    if ("stream" in out) {
      const chunks: Buffer[] = [];
      for await (const c of out.stream) chunks.push(c as Buffer);
      expect(Buffer.concat(chunks).toString()).toBe("testo del doc");
    }
    expect(calls.some((u) => u.includes("/drive/v3/files/g1/export"))).toBe(true);
  });

  it("review 4: un file di cartella si legge solo se chi l'ha collegata ha ancora drive.manage nel progetto; senza, access_lost e Google non viene chiamato", async () => {
    calls.length = 0;
    const accountId = await box();
    const [account] = await t.db.select({ userId: googleAccounts.userId }).from(googleAccounts).where(eq(googleAccounts.id, accountId));
    const [link] = await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `f-${randomUUID()}`, name: "Cliente", linkedBy: account!.userId, accountId }).returning();
    const source = createGoogleDriveSource({ db: t.db, encryptionKey: KEY, fetchImpl });
    const file = { googleFileId: "g1", mime: "application/vnd.google-apps.document", googleAccountId: accountId, folderLinkId: link!.id };
    expect(await source(file)).toEqual({ gone: "access_lost" });
    const [dev] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer"));
    await t.db.insert(projectMembers).values({ projectId, userId: account!.userId, roleId: dev!.id });
    expect(await source(file)).toEqual({ gone: "access_lost" });
    expect(calls).toEqual([]);
    const [lead] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
    await t.db.update(projectMembers).set({ roleId: lead!.id }).where(eq(projectMembers.userId, account!.userId));
    expect("stream" in (await source(file))).toBe(true);
  });
});

describe("i file di una cartella del service account (sviluppo prodotti, fetta 5, S6)", () => {
  const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const SA = JSON.stringify({ type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM });
  const auth: string[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2")) {
      const body = new URLSearchParams(String(init?.body));
      return new Response(JSON.stringify({ access_token: body.get("grant_type")?.includes("jwt-bearer") ? "at-sa" : "at-box", expires_in: 3600 }), { status: 200 });
    }
    auth.push(new Headers(init?.headers).get("authorization") ?? "");
    return new Response("testo", { status: 200 });
  };
  const configure = async (on: boolean) => {
    const values = on ? { googleSaKeyEncrypted: encrypt(SA, KEY), googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() } : { googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null };
    await t.db.insert(instanceSettings).values({ id: 1, ...values }).onConflictDoUpdate({ target: instanceSettings.id, set: values });
    resetServiceAccountTokenCache();
  };

  it("si leggono col token del service account, senza casella; tolto il service account sono `access_lost`", async () => {
    await configure(true);
    const [link] = await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `sa-${randomUUID()}`, name: "Lancio", viaServiceAccount: true }).returning();
    const source = createGoogleDriveSource({ db: t.db, encryptionKey: KEY, fetchImpl });
    const file = { googleFileId: "g1", mime: "application/pdf", googleAccountId: null, folderLinkId: link!.id };
    const out = await source(file);
    expect("stream" in out).toBe(true);
    if ("stream" in out) for await (const _ of out.stream) void _;
    expect(auth).toEqual(["Bearer at-sa"]);
    await configure(false);
    expect(await source(file)).toEqual({ gone: "access_lost" });
  });
});

