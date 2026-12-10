import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessageView } from "../data/types";

// Gli orari del desktop nel fuso di chi guarda (10 dic 2026, la PR dopo la
// #204). Nel prototipo e nei test `DISPLAY_TIME_ZONE` è UTC; nell'app vera è
// `undefined`, il fuso locale. Qui si simula l'app vera (il valore di
// `backend/real/clock.ts`) su due fusi, uno positivo e uno negativo: l'ora,
// il giorno (gruppi, «oggi», «ieri») e le frasi i18n che dicono un istante.
// L'adesso è quello fermo del prototipo: 23 ottobre 2026, 12:00 UTC.

afterEach(() => {
  process.env.TZ = "UTC";
  vi.doUnmock("@backend/clock");
  vi.resetModules();
});

/** I moduli col fuso dell'app vera, a `tz`. */
async function real(tz: string) {
  process.env.TZ = tz;
  vi.resetModules();
  vi.doMock("@backend/clock", async (original) => ({
    ...(await original<typeof import("@backend/clock")>()),
    DISPLAY_TIME_ZONE: undefined,
  }));
}

/** Gli stessi moduli nel prototipo (UTC), anche con la macchina in un altro fuso. */
async function prototype(tz: string) {
  process.env.TZ = tz;
  vi.doUnmock("@backend/clock");
  vi.resetModules();
}

const t = ((key: string, p?: Record<string, unknown>) => (p ? `${key}:${JSON.stringify(p)}` : key)) as never;

function msg(id: string, at: string): ChatMessageView {
  return {
    id, channelId: "ch", threadOf: null, authorId: "p-marco", kind: "person", text: id, attachments: [], citations: [],
    reactions: [], asksReplyOf: [], linkedCodes: [], createdAt: at, editedAt: null, deletedAt: null, deletedById: null,
    thread: null, answeredIds: [], mentionsViewer: false, linkedRefs: [],
  };
}

describe("il giorno e l'ora di chi guarda", () => {
  it("Roma: le 23:30 UTC sono già il giorno dopo; l'ora è quella di Roma", async () => {
    await real("Europe/Rome");
    const { displayDay, displayClock } = await import("./time");
    expect(displayDay("2026-10-22T23:30:00Z")).toBe("2026-10-23");
    expect(displayClock("2026-10-22T23:30:00Z", "en")).toBe("01:30");
    // Un giorno senza ora resta quel giorno.
    expect(displayDay("2026-10-22")).toBe("2026-10-22");
  });

  it("relativeTime: «Yesterday» è il giorno prima per chi guarda (Los Angeles), non in UTC", async () => {
    // Le 03:00 UTC del 23 sono le 20:00 del 22 a Los Angeles; adesso là sono le 05:00 del 23.
    await real("America/Los_Angeles");
    expect((await import("./time")).relativeTime("2026-10-23T03:00:00Z", t, "en")).toBe("notifications.time.yesterday");
    await prototype("America/Los_Angeles");
    expect((await import("./time")).relativeTime("2026-10-23T03:00:00Z", t, "en")).toBe('notifications.time.hours:{"n":9}');
  });
});

describe("la Posta", () => {
  it("Roma: una mail delle 23:30 UTC di ieri è di OGGI, alle 01:30; nel prototipo è «Oct 22»", async () => {
    await real("Europe/Rome");
    const real_ = await import("../pages/mail/format");
    expect(real_.whenLabel("2026-10-22T23:30:00Z", "en")).toBe("01:30");
    expect(real_.relativeDay("2026-10-22T23:30:00Z", "en", { today: "Today", yesterday: "Yesterday" })).toBe("Today");
    expect(real_.whenWithTime("2026-10-21T10:00:00Z", "en")).toBe("Oct 21, 12:00");
    await prototype("Europe/Rome");
    expect((await import("../pages/mail/format")).whenLabel("2026-10-22T23:30:00Z", "en")).toBe("Oct 22");
  });

  it("Los Angeles: «Yesterday» per una mail che in UTC è di oggi", async () => {
    await real("America/Los_Angeles");
    const { relativeDay, dayLabel } = await import("../pages/mail/format");
    expect(relativeDay("2026-10-23T03:00:00Z", "en", { today: "Today", yesterday: "Yesterday" })).toBe("Yesterday");
    // Una data senza ora (una scadenza) resta quel giorno.
    expect(dayLabel("2026-10-29", "en")).toBe("Oct 29");
  });
});

describe("la chat", () => {
  it("Roma: due messaggi a cavallo della mezzanotte UTC stanno nello stesso giorno, con l'ora di Roma", async () => {
    await real("Europe/Rome");
    const { flowDays, hm } = await import("../pages/chat/flow");
    const days = flowDays([msg("a", "2026-10-22T23:30:00Z"), msg("b", "2026-10-23T00:10:00Z")], { viewerId: "p-giulia", lastReadAt: null });
    expect(days.map((d) => d.day)).toEqual(["2026-10-23"]);
    expect(hm("2026-10-22T23:30:00Z", "en")).toBe("01:30");
    await prototype("Europe/Rome");
    const proto = await import("../pages/chat/flow");
    expect(proto.flowDays([msg("a", "2026-10-22T23:30:00Z"), msg("b", "2026-10-23T00:10:00Z")], { viewerId: "p-giulia", lastReadAt: null }).map((d) => d.day)).toEqual(["2026-10-22", "2026-10-23"]);
  });
});

describe("lo stato dell'istanza", () => {
  it("Roma: «today at 01:30» per le 23:30 UTC di ieri (prima diceva «yesterday at 23:30»)", async () => {
    await real("Europe/Rome");
    const { whenWords } = await import("../pages/admin/instance/QueueTable");
    expect(whenWords(t, "2026-10-22T23:30:00Z", "2026-10-23T08:00:00Z", "en")).toBe('admin.status.at.today:{"time":"01:30"}');
  });
});

describe("le frasi i18n che dicono un istante (`instant`)", () => {
  it("Roma: «Dec 9, 17:04»; una data senza ora (`datetime` UTC) resta quel giorno anche a Los Angeles", async () => {
    await real("Europe/Rome");
    const i18n = (await import("../i18n")).default;
    expect(i18n.t("productDocs.mark.at", { date: Date.parse("2026-12-09T16:04:00Z") })).toBe("Dec 9, 17:04");
    expect(i18n.t("claude.answers.stalled.readAt", { at: new Date("2026-12-09T16:04:00Z") })).toBe("Read at 17:04.");
    await real("America/Los_Angeles");
    const la = (await import("../i18n")).default;
    expect(la.t("claude.answers.date", { date: new Date("2026-10-20T00:00:00Z") })).toBe("Oct 20");
    expect(la.t("productDocs.mark.date", { date: Date.parse("2026-10-20T03:00:00Z") })).toBe("Oct 19");
  });

  it("prototipo: le stesse frasi in UTC, anche con la macchina a Roma", async () => {
    await prototype("Europe/Rome");
    const i18n = (await import("../i18n")).default;
    expect(i18n.t("productDocs.mark.at", { date: Date.parse("2026-12-09T16:04:00Z") })).toBe("Dec 9, 16:04");
  });
});

describe("il periodo della spesa di Claude: il mese del budget, in UTC (review della #205, 1)", () => {
  it("«From Nov 1 to Nov 1» a Los Angeles, «From Oct 1 to Oct 31» a Roma: `to` è il giorno UTC, l'ora è di chi guarda", async () => {
    await real("America/Los_Angeles");
    const la = (await import("../i18n")).default;
    const { spendDetails } = await import("../domain/claude/intents/spend");
    expect(spendDetails(la.t.bind(la) as never, "2026-11-01T03:00:00Z")).toBe("From Nov 1 to Nov 1, 20:00. The same totals as Usage.");
    await real("Europe/Rome");
    const rome = (await import("../i18n")).default;
    const again = await import("../domain/claude/intents/spend");
    expect(again.spendDetails(rome.t.bind(rome) as never, "2026-10-31T23:30:00Z")).toBe("From Oct 1 to Oct 31, 00:30. The same totals as Usage.");
  });
});

describe("il Drive e la timeline del progetto (review della #205, 2)", () => {
  it("Drive: le 23:30 UTC di ieri sono di oggi a Roma («h ago»); a Los Angeles le 03:00 UTC di oggi sono ieri (la data)", async () => {
    await real("Europe/Rome");
    expect((await import("../pages/drive/format")).modifiedLabel("2026-10-22T23:30:00Z", t, "en")).toBe('drive.time.hours:{"count":12}');
    await real("America/Los_Angeles");
    expect((await import("../pages/drive/format")).modifiedLabel("2026-10-23T03:00:00Z", t, "en")).toBe("Oct 22");
    await prototype("Europe/Rome");
    expect((await import("../pages/drive/format")).modifiedLabel("2026-10-22T23:30:00Z", t, "en")).toBe("Oct 22");
  });

  it("timeline: a Roma le 23:30 UTC di oggi sono domani («Upcoming»); a Los Angeles un lunedì alle 03:00 UTC è la domenica della settimana prima", async () => {
    const ev = (at: string) => ({ kind: "milestone" as const, at, milestoneId: "m" });
    await real("Europe/Rome");
    const rome = (await import("../pages/overview/ProjectTimeline")).groupByWeek([ev("2026-10-23T23:30:00Z")]);
    expect(rome.map((g) => g.key)).toEqual(["upcoming"]);
    await real("America/Los_Angeles");
    const la = (await import("../pages/overview/ProjectTimeline")).groupByWeek([ev("2026-10-19T03:00:00Z")]);
    expect(la.map((g) => g.key)).toEqual(["2026-W42"]);
    await prototype("America/Los_Angeles");
    const proto = (await import("../pages/overview/ProjectTimeline")).groupByWeek([ev("2026-10-23T23:30:00Z"), ev("2026-10-19T03:00:00Z")]);
    expect(proto.map((g) => g.key)).toEqual(["2026-W43"]);
  });
});


describe("«Snooze → Tomorrow / In 3 days»: le 09:00 di chi guarda (lo snooze a un istante, 10 dic 2026)", () => {
  it("a Roma le 9 sono le 07:00 UTC, e dopo il cambio d'ora del 25 ottobre le 08:00", async () => {
    await real("Europe/Rome");
    const { snoozeTarget } = await import("./time");
    expect(snoozeTarget("tomorrow")).toBe("2026-10-24T07:00:00Z");
    expect(snoozeTarget("days3")).toBe("2026-10-26T08:00:00Z");
  });

  it("a Los Angeles le 9 sono le 16:00 UTC", async () => {
    await real("America/Los_Angeles");
    const { snoozeTarget } = await import("./time");
    expect(snoozeTarget("tomorrow")).toBe("2026-10-24T16:00:00Z");
    expect(snoozeTarget("days3")).toBe("2026-10-26T16:00:00Z");
  });

  it("«domani» è il domani di chi guarda: ad Auckland è già il 24, quindi le 9 del 25", async () => {
    await real("Pacific/Auckland");
    const { snoozeTarget } = await import("./time");
    expect(snoozeTarget("tomorrow")).toBe("2026-10-24T20:00:00Z");
  });

  it("«un'ora» non dipende dal fuso; il prototipo resta alle 09:00 UTC anche a Los Angeles", async () => {
    await real("America/Los_Angeles");
    expect((await import("./time")).snoozeTarget("hour")).toBe("2026-10-23T13:00:00Z");
    await prototype("America/Los_Angeles");
    const { snoozeTarget } = await import("./time");
    expect(snoozeTarget("tomorrow")).toBe("2026-10-24T09:00:00Z");
    expect(snoozeTarget("days3")).toBe("2026-10-26T09:00:00Z");
  });
});

describe("lo snooze a ovest di UTC, la notte del cambio d'ora (review della #206, 1)", () => {
  /** L'app vera a `tz`, con l'adesso a `at`. */
  async function realAt(tz: string, at: string) {
    await real(tz);
    vi.doMock("@backend/runtime", async (original) => ({
      ...(await original<typeof import("@backend/runtime")>()),
      now: () => at,
    }));
  }
  afterEach(() => vi.doUnmock("@backend/runtime"));

  it("Los Angeles, «domani» scelto il 7 marzo 2026: le 9 dell'8 (PDT) sono le 16:00 UTC, non le 10:00", async () => {
    await realAt("America/Los_Angeles", "2026-03-07T20:00:00Z");
    expect((await import("./time")).snoozeTarget("tomorrow")).toBe("2026-03-08T16:00:00Z");
  });

  it("Anchorage, «domani» scelto il 31 ottobre 2026: le 9 dell'1 novembre (AKST) sono le 18:00 UTC, non le 08:00", async () => {
    await realAt("America/Anchorage", "2026-10-31T20:00:00Z");
    expect((await import("./time")).snoozeTarget("tomorrow")).toBe("2026-11-01T18:00:00Z");
  });
});
