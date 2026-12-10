import { afterEach, describe, expect, it, vi } from "vitest";
import { DISPLAY_TIME_ZONE as REAL_DISPLAY_TIME_ZONE } from "../data/backend/real/clock";

// Il fuso in cui il renderer mostra un istante (10 dic 2026). Nel prototipo e
// nei test è UTC, come il seme; nell'app vera è quello di chi guarda: una
// proposta nata alle 16:04 UTC è «17:04» per chi sta a Roma, non «16:04».
// I giorni senza ora (YYYY-MM-DD) restano date: in UTC dappertutto.
// `vitest.config.ts` fissa TZ=UTC; qui lo si cambia apposta, e lo si rimette.

const INSTANT = "2026-12-09T16:04:00.000Z";

afterEach(() => {
  process.env.TZ = "UTC";
  vi.doUnmock("../data/dates");
  vi.resetModules();
});

/** `time.ts` col fuso dell'app vera (`backend/real/clock.ts`): quello locale. */
async function realTime() {
  vi.resetModules();
  vi.doMock("../data/dates", async (original) => ({
    ...(await original<typeof import("../data/dates")>()),
    DISPLAY_TIME_ZONE: REAL_DISPLAY_TIME_ZONE,
  }));
  return import("./time");
}

describe("formatDateTime e formatDate: il fuso di chi guarda", () => {
  it("l'app vera non cabla un fuso: `DISPLAY_TIME_ZONE` è il locale (undefined)", () => {
    expect(REAL_DISPLAY_TIME_ZONE).toBeUndefined();
  });

  it("app vera, a Roma: l'istante si legge nell'ora di Roma, anche la data quando passa la mezzanotte", async () => {
    process.env.TZ = "Europe/Rome";
    const { formatDateTime, formatDate } = await realTime();
    expect(formatDateTime(INSTANT, "en")).toBe("Dec 9, 17:04");
    expect(formatDate("2026-12-09T23:30:00.000Z", "en")).toBe("Dec 10");
  });

  it("app vera, in un fuso negativo: un giorno senza ora resta quel giorno (è una data, non un istante)", async () => {
    process.env.TZ = "America/Los_Angeles";
    const { formatDate, formatDateTime } = await realTime();
    expect(formatDate("2026-10-20", "en")).toBe("Oct 20");
    // La trappola: la stessa data scritta come mezzanotte UTC è un istante, e qui è il giorno prima.
    expect(formatDate("2026-10-20T00:00:00Z", "en")).toBe("Oct 19");
    expect(formatDateTime(INSTANT, "en")).toBe("Dec 9, 08:04");
  });

  it("prototipo e test: UTC anche se la macchina sta a Roma, così il seme e i test non dipendono dal fuso", async () => {
    process.env.TZ = "Europe/Rome";
    vi.resetModules();
    const { formatDateTime, formatDate } = await import("./time");
    expect(formatDateTime(INSTANT, "en")).toBe("Dec 9, 16:04");
    expect(formatDate("2026-12-09T23:30:00.000Z", "en")).toBe("Dec 9");
  });
});
