import { randomBytes, randomUUID } from "node:crypto";
import { driveFiles, emailBodies, emailMessages, encrypt, googleAccounts, googleWorkspaces, instanceSettings } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { GoogleApiError, type GmailPayload } from "@stubwise/google";
import { DRIVE_FILE_MAX_BYTES } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import type { ObjectStorage } from "../storage/index.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";
import type { MailOriginalClient } from "./me-mail.js";

// «Save to Drive» da un allegato di un'email (29 nov 2026): si scarica da
// Gmail con l'account della casella e va nel Drive del progetto, e SOLO lì.
// Lo può fare il proprietario della casella (mai un admin su una casella
// altrui) con `drive.upload` nel progetto.

const ENCRYPTION_KEY = randomBytes(32);
const FAKE_TOKENS = { accessToken: "at", expiresInSeconds: 3600, refreshToken: null, scopes: [], tokenType: "Bearer", idToken: null };
const PDF = Buffer.from("%PDF-1.4 il preventivo");

function fakeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    origin: "https://bucket.example",
    putObject: vi.fn(async (key: string, body: Buffer) => void objects.set(key, body)),
    putObjectStream: vi.fn(async (key: string, body: AsyncIterable<Buffer>) => {
      const parts: Buffer[] = [];
      for await (const c of body) parts.push(c);
      objects.set(key, Buffer.concat(parts));
    }),
    copyObject: vi.fn(async () => {
      throw new Error("copyObject non previsto");
    }),
    getSignedDownloadUrl: vi.fn(async (key: string) => `https://bucket.example/${key}`),
    getObjectBytes: async () => {
      throw new Error("getObjectBytes non previsto");
    },
    deleteObject: vi.fn(async (key: string) => void objects.delete(key)),
  };
}

const payload: GmailPayload = {
  mimeType: "multipart/mixed",
  parts: [
    { mimeType: "text/plain", body: { data: Buffer.from("Ciao, in allegato.").toString("base64url") } },
    { mimeType: "application/pdf", filename: "preventivo.pdf", body: { attachmentId: "att-1", size: PDF.length } },
  ],
};

const google = {
  refreshAccessToken: vi.fn(async () => FAKE_TOKENS),
  getMessageFull: vi.fn(async () => ({
    id: "gmail-1",
    threadId: "t1",
    labelIds: [],
    snippet: "",
    historyId: null,
    internalDate: null,
    headers: {},
    payload,
  })),
  modifyThread: vi.fn(async () => {
    throw new Error("modifyThread non previsto");
  }),
  getAttachmentBytes: vi.fn(async () => PDF),
};

const messageWith = (p: GmailPayload) => ({ id: "gmail-1", threadId: "t1", labelIds: [], snippet: "", historyId: null, internalDate: null, headers: {}, payload: p });
const withPart = (part: GmailPayload) => messageWith({ mimeType: "multipart/mixed", parts: [part] });

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let storage: ReturnType<typeof fakeStorage>;
let active: ObjectStorage | null;
let projectId: string;
let otherProjectId: string;
let adminCookie: string;
let adminId: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let owner: U;
let viewerOwner: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({
    db: t.db,
    sessionSecret: "x".repeat(40),
    encryptionKey: ENCRYPTION_KEY.toString("base64"),
    storageFactory: async () => active,
    mailGoogleClient: google as unknown as MailOriginalClient,
  });
  ({ adminCookie, adminId } = await seedUsers(app));
  ({ projectId } = await seedRepository(t.db));
  ({ projectId: otherProjectId } = await seedRepository(t.db));
  owner = await createUserWithSession(app, "owner-mail@example.com");
  viewerOwner = await createUserWithSession(app, "viewer-mail@example.com");
  await addMember(app, projectId, owner.id, "developer");
  await addMember(app, projectId, viewerOwner.id, "viewer");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

beforeEach(() => {
  storage = fakeStorage();
  active = storage;
  vi.clearAllMocks();
});

async function seedMailbox(userId: string, opts: { disabled?: boolean } = {}): Promise<string> {
  const [workspace] = await t.db
    .insert(googleWorkspaces)
    .values({ name: "Acme", domains: ["acme.test"], clientId: "client-id", clientSecretEncrypted: encrypt("client-secret", ENCRYPTION_KEY) })
    .returning({ id: googleWorkspaces.id });
  const [account] = await t.db
    .insert(googleAccounts)
    .values({
      userId,
      workspaceId: workspace!.id,
      email: `mailbox-${randomUUID()}@acme.test`,
      googleSub: `sub-${randomUUID()}`,
      refreshTokenEncrypted: encrypt("refresh-token", ENCRYPTION_KEY),
      ...(opts.disabled ? { disabledAt: new Date() } : {}),
    })
    .returning({ id: googleAccounts.id });
  const [message] = await t.db
    .insert(emailMessages)
    .values({
      accountId: account!.id,
      gmailMessageId: `m-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      fromAddress: "laura@cliente.test",
      subject: "Il preventivo",
      receivedAt: new Date("2026-11-20T08:00:00.000Z"),
      status: "new",
    })
    .returning({ id: emailMessages.id });
  return message!.id;
}

const save = (cookie: string, messageId: string, index: number, body: unknown) =>
  app.inject({
    method: "POST",
    url: `/api/me/mail/email_triage/${messageId}/attachments/${index}/save-to-drive`,
    headers: { cookie },
    payload: body as Record<string, unknown>,
  });

describe("POST /api/me/mail/:source/:id/attachments/:index/save-to-drive", () => {
  it("il proprietario con drive.upload: il file arriva nel Drive, scaricato con l'account della casella", async () => {
    const messageId = await seedMailbox(owner.id);
    const res = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect(res.statusCode, res.body).toBe(201);
    const out = res.json() as { file: { id: string; name: string; projectId: string } };
    expect(out.file.name).toBe("preventivo.pdf");
    expect(out.file.projectId).toBe(projectId);

    expect(google.getAttachmentBytes).toHaveBeenCalledOnce();
    const [row] = await t.db.select().from(driveFiles).where(eq(driveFiles.id, out.file.id));
    expect(row?.mime).toBe("application/pdf");
    expect(row?.addedBy).toBe(owner.id);
    expect(storage.objects.get(row!.storageKey!)).toEqual(PDF);
    // Nient'altro conserva l'allegato: solo l'oggetto del Drive, nessuna cache del corpo.
    expect([...storage.objects.keys()]).toEqual([row!.storageKey]);
    expect(await t.db.select().from(emailBodies).where(eq(emailBodies.emailMessageId, messageId))).toHaveLength(0);
  });

  it("il full admin su una casella NON sua: 404, e Google non si chiama", async () => {
    const messageId = await seedMailbox(owner.id);
    const res = await save(adminCookie, messageId, 0, { projectId });
    expect(res.statusCode).toBe(404);
    expect(google.refreshAccessToken).not.toHaveBeenCalled();
    expect(google.getAttachmentBytes).not.toHaveBeenCalled();
    expect(storage.objects.size).toBe(0);
    expect(adminId).toBeTruthy();
  });

  it("senza drive.upload nel progetto: 403, e Google non si chiama", async () => {
    const messageId = await seedMailbox(viewerOwner.id);
    const res = await save(viewerOwner.headers.cookie, messageId, 0, { projectId });
    expect(res.statusCode).toBe(403);
    expect(google.refreshAccessToken).not.toHaveBeenCalled();
    expect(storage.objects.size).toBe(0);
  });

  it("un progetto di cui non è membro: 404 come uno che non c'è", async () => {
    const messageId = await seedMailbox(owner.id);
    const res = await save(owner.headers.cookie, messageId, 0, { projectId: otherProjectId });
    expect(res.statusCode).toBe(404);
    expect(google.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("una posizione senza allegato: 404 attachment_not_found, niente nel Drive", async () => {
    const messageId = await seedMailbox(owner.id);
    const res = await save(owner.headers.cookie, messageId, 1, { projectId });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { code: string }).code).toBe("attachment_not_found");
    expect(storage.objects.size).toBe(0);
  });

  it("il messaggio sparito da Gmail: 409 message_gone; il token revocato: 409 token_expired", async () => {
    const messageId = await seedMailbox(owner.id);
    google.getMessageFull.mockRejectedValueOnce(new GoogleApiError({ api: "gmail.messages.get.full", status: 404, code: "not_found", reason: "notFound" }));
    expect((await save(owner.headers.cookie, messageId, 0, { projectId })).json()).toMatchObject({ code: "message_gone" });
    google.refreshAccessToken.mockRejectedValueOnce(new GoogleApiError({ api: "oauth.token.refresh_token", status: 400, code: "invalid_grant", reason: "invalid_grant" }));
    expect((await save(owner.headers.cookie, messageId, 0, { projectId })).json()).toMatchObject({ code: "token_expired" });
    expect(storage.objects.size).toBe(0);
  });

  it("un allegato oltre i 100 MB DICHIARATI: 413 senza scaricarlo", async () => {
    const messageId = await seedMailbox(owner.id);
    google.getMessageFull.mockResolvedValueOnce(
      withPart({ mimeType: "application/pdf", filename: "enorme.pdf", body: { attachmentId: "att-big", size: DRIVE_FILE_MAX_BYTES + 1 } }),
    );
    const res = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect(res.statusCode).toBe(413);
    expect(google.getAttachmentBytes).not.toHaveBeenCalled();
    expect(storage.objects.size).toBe(0);
  });

  it("al più due in volo per persona: la terza insieme è 429", async () => {
    const messageId = await seedMailbox(owner.id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    google.getAttachmentBytes.mockImplementation(async () => {
      await gate;
      return PDF;
    });
    const first = save(owner.headers.cookie, messageId, 0, { projectId });
    const second = save(owner.headers.cookie, messageId, 0, { projectId });
    await vi.waitFor(() => expect(google.getAttachmentBytes).toHaveBeenCalledTimes(2));
    const third = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect(third.statusCode).toBe(429);
    release();
    expect((await first).statusCode).toBe(201);
    expect((await second).statusCode).toBe(201);
    google.getAttachmentBytes.mockImplementation(async () => PDF);
    // Finite le due, si riparte.
    expect((await save(owner.headers.cookie, messageId, 0, { projectId })).statusCode).toBe(201);
  });

  it("una parte senza byte (né da scaricare né in linea): 404 attachment_not_found", async () => {
    const messageId = await seedMailbox(owner.id);
    google.getMessageFull.mockResolvedValueOnce(withPart({ mimeType: "application/pdf", filename: "vuoto.pdf", body: { size: 0 } }));
    const res = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect((res.json() as { code: string }).code).toBe("attachment_not_found");
    expect(google.getAttachmentBytes).not.toHaveBeenCalled();
  });

  it("il tipo: in minuscolo, e dall'estensione quando Gmail dice octet-stream", async () => {
    const messageId = await seedMailbox(owner.id);
    google.getMessageFull.mockResolvedValueOnce(
      withPart({ mimeType: "application/octet-stream", filename: "offerta.pdf", body: { attachmentId: "a", size: PDF.length } }),
    );
    const one = (await save(owner.headers.cookie, messageId, 0, { projectId })).json() as { file: { id: string } };
    google.getMessageFull.mockResolvedValueOnce(
      withPart({ mimeType: "Application/PDF", filename: "maiuscolo.pdf", body: { attachmentId: "b", size: PDF.length } }),
    );
    const two = (await save(owner.headers.cookie, messageId, 0, { projectId })).json() as { file: { id: string } };
    const rows = await t.db.select({ id: driveFiles.id, mime: driveFiles.mime }).from(driveFiles);
    expect(rows.find((r) => r.id === one.file.id)?.mime).toBe("application/pdf");
    expect(rows.find((r) => r.id === two.file.id)?.mime).toBe("application/pdf");
  });

  it("gli allegati spenti sull'istanza: 409 attachments_off, e Google non si chiama", async () => {
    const messageId = await seedMailbox(owner.id);
    await t.db.insert(instanceSettings).values({ id: 1, attachmentsSwitch: false }).onConflictDoUpdate({ target: instanceSettings.id, set: { attachmentsSwitch: false } });
    try {
      const res = await save(owner.headers.cookie, messageId, 0, { projectId });
      expect(res.statusCode).toBe(409);
      expect((res.json() as { code: string }).code).toBe("attachments_off");
      expect(google.refreshAccessToken).not.toHaveBeenCalled();
    } finally {
      await t.db.update(instanceSettings).set({ attachmentsSwitch: true }).where(eq(instanceSettings.id, 1));
    }
  });

  it("una casella disattivata: 409 account_unavailable, e Google non si chiama", async () => {
    const messageId = await seedMailbox(owner.id, { disabled: true });
    const res = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { code: string }).code).toBe("account_unavailable");
    expect(google.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("senza storage configurato: 400 storage_not_configured", async () => {
    active = null;
    const messageId = await seedMailbox(owner.id);
    const res = await save(owner.headers.cookie, messageId, 0, { projectId });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("storage_not_configured");
  });
});
