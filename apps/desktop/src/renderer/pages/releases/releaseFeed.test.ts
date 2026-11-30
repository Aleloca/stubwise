import { describe, expect, it } from "vitest";
import type { ReleaseHistoryRowView, ReleaseView } from "../../data/releases";
import { filterReleases, mergeFeed, NO_FEED_FILTER } from "./releaseFeed";

// L'elenco unico dei rilasci (30 nov 2026): le regole pure dell'intreccio
// fra rilasci e note dello storico, e i filtri dei rilasci.

const release = (code: string, mergedAt: string, extra: Partial<ReleaseView> = {}) =>
  ({
    id: `id-${code}`,
    code,
    title: `Title of ${code}`,
    repositoryId: "repo-a",
    mergedAt,
    noteSignificant: null,
    ...extra,
  }) as ReleaseView;

const note = (id: string, writtenAt: string): ReleaseHistoryRowView => ({
  id,
  repositoryId: "repo-a",
  repositoryName: "a",
  title: id,
  significant: true,
  writtenAt,
  excerpt: "",
});

const keys = (items: ReturnType<typeof mergeFeed>) =>
  items.map((i) => (i.kind === "release" ? i.release.code : i.note.id));

describe("mergeFeed", () => {
  const releases = [
    release("V3", "2026-11-20T10:00:00.000Z"),
    release("V2", "2026-11-10T10:00:00Z"),
    release("V1", "2026-10-01T10:00:00Z"),
  ];
  const notes = [note("n2", "2026-11-15T03:00:00Z"), note("n1", "2026-11-05T03:00:00.000Z")];

  it("intreccia per data, dal più recente, con formati ISO diversi", () => {
    expect(keys(mergeFeed(releases, notes, false))).toEqual(["V3", "n2", "V2", "n1", "V1"]);
  });

  it("con altre pagine dello storico, un rilascio più vecchio dell'ultima nota caricata aspetta", () => {
    expect(keys(mergeFeed(releases, notes, true))).toEqual(["V3", "n2", "V2", "n1"]);
  });

  it("alla stessa data della nota più vecchia il rilascio c'è, e sta sopra", () => {
    const same = [release("V9", "2026-11-05T03:00:00Z")];
    expect(keys(mergeFeed(same, notes, true))).toEqual(["n2", "V9", "n1"]);
  });

  it("senza note, tutti i rilasci", () => {
    expect(keys(mergeFeed(releases, [], true))).toEqual(["V3", "V2", "V1"]);
  });
});

describe("filterReleases", () => {
  const releases = [
    release("STW-V1", "2026-11-01T00:00:00Z", { noteSignificant: false, repositoryId: "repo-b" }),
    release("STW-V2", "2026-11-02T00:00:00Z", { noteSignificant: true, title: "Checkout fix" }),
    release("STW-V3", "2026-11-03T00:00:00Z", { noteSignificant: null }),
  ];
  const codes = (rs: ReleaseView[]) => rs.map((r) => r.code);

  it("senza filtri, tutti", () => {
    expect(codes(filterReleases(releases, NO_FEED_FILTER))).toEqual(["STW-V1", "STW-V2", "STW-V3"]);
  });

  it("«Significant only» toglie solo la nota minore; senza nota resta", () => {
    expect(codes(filterReleases(releases, { ...NO_FEED_FILTER, significant: true }))).toEqual([
      "STW-V2",
      "STW-V3",
    ]);
  });

  it("per repository", () => {
    expect(codes(filterReleases(releases, { ...NO_FEED_FILTER, repositoryId: "repo-b" }))).toEqual([
      "STW-V1",
    ]);
  });

  it("la ricerca: codice o titolo, piegati, o un id trovato dalla ricerca (testo della nota)", () => {
    expect(codes(filterReleases(releases, { ...NO_FEED_FILTER, q: "chéckout" }))).toEqual(["STW-V2"]);
    expect(codes(filterReleases(releases, { ...NO_FEED_FILTER, q: "stw-v3" }))).toEqual(["STW-V3"]);
    expect(
      codes(filterReleases(releases, { ...NO_FEED_FILTER, q: "pipeline" }, new Set(["id-STW-V1"]))),
    ).toEqual(["STW-V1"]);
  });
});
