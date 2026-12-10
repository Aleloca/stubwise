import { ApiError } from "@stubwise/api-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setAppClientForTests } from "./client";
import { installFakeServer } from "./fakeServer";
import { markAllNotificationsRead, markNotification } from "./notifications";

// Area 9, F1, R10: «Restore», «Move to New» e «non letta» dell'Inbox sulle
// rotte nuove del server (`POST /api/inbox/:id/restore|move-to-new|unread`).

const ID = "55555555-5555-4555-8555-555555555555";

beforeEach(() => setAppClientForTests(null));
afterEach(() => setAppClientForTests(null));

describe("i cambi di una card dell'Inbox sul server (area 9, R10)", () => {
  it("da archiviata a nuova è restore; da rinviata a nuova è move-to-new; non letta è unread", async () => {
    const { seen } = installFakeServer({
      [`POST /api/inbox/${ID}/restore`]: { status: 204 },
      [`POST /api/inbox/${ID}/move-to-new`]: { status: 204 },
      [`POST /api/inbox/${ID}/unread`]: { status: 204 },
    });
    await markNotification(ID, { archived: false });
    await markNotification(ID, { snoozedUntil: null });
    await markNotification(ID, { read: false });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /api/inbox/${ID}/restore`,
      `POST /api/inbox/${ID}/move-to-new`,
      `POST /api/inbox/${ID}/unread`,
    ]);
  });

  it("un passaggio che dallo stato attuale non ha senso (409 invalid_state) non rompe: il pannello rilegge", async () => {
    installFakeServer({
      [`POST /api/inbox/${ID}/restore`]: {
        status: 409,
        body: { code: "invalid_state", message: "x" },
      },
    });
    await expect(markNotification(ID, { archived: false })).resolves.toBeUndefined();
  });
});

describe("«Snooze» sul server: le 09:00 di chi guarda come istante (10 dic 2026)", () => {
  it("«domani» e «fra tre giorni» mandano l'istante così com'è; «un'ora» manda la durata 1h", async () => {
    const { seen } = installFakeServer({
      [`POST /api/inbox/${ID}/snooze`]: { status: 200, body: { snoozedUntil: null } },
    });
    const tomorrow = new Date(Date.now() + 20 * 3_600_000).toISOString();
    const days3 = new Date(Date.now() + 70 * 3_600_000).toISOString();
    const hour = new Date(Date.now() + 3_600_000).toISOString();
    await markNotification(ID, { snoozedUntil: tomorrow });
    await markNotification(ID, { snoozedUntil: days3 });
    await markNotification(ID, { snoozedUntil: hour });
    expect(seen.map((r) => r.body)).toEqual([{ until: tomorrow }, { until: days3 }, { until: "1h" }]);
  });
});

describe("«Mark all as read» sul server (1 dic 2026)", () => {
  it("una chiamata sola a POST /api/inbox/read-all, senza filtri, e torna il conteggio", async () => {
    const { seen } = installFakeServer({
      "POST /api/inbox/read-all": { status: 200, body: { count: 4 } },
    });
    await expect(markAllNotificationsRead()).resolves.toBe(4);
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /api/inbox/read-all"]);
  });

  it("un errore del server arriva a chi chiama (il pannello rimette il contatore)", async () => {
    installFakeServer({
      "POST /api/inbox/read-all": { status: 500, body: { code: "internal", message: "x" } },
    });
    await expect(markAllNotificationsRead()).rejects.toBeInstanceOf(ApiError);
  });
});
