import { describe, expect, it } from "vitest";
import type { DriveFileRow } from "../types";
import { sortDriveRows } from "./sort";

// L'ordine dei file del Drive come lo dà il server (review della PR #192):
// `name` = lower(name) per codice, poi id; `recent` = aggiunto più di recente,
// poi id; `most_used` = aperture, poi aggiunto più di recente, poi id.

const row = (id: string, over: Partial<DriveFileRow>): DriveFileRow =>
  ({ id, code: id, name: id, opens90d: 0, addedAt: "2026-11-01T09:00:00Z", modifiedAt: "2026-11-01T09:00:00Z", lastOpenedAt: null, ...over }) as DriveFileRow;

const ids = (rows: DriveFileRow[]) => rows.map((r) => r.id);

describe("l'ordine del Drive come il server", () => {
  it("recent: per data d'aggiunta, non per l'ultima apertura o modifica", () => {
    const old = row("a", { addedAt: "2026-10-01T09:00:00Z", lastOpenedAt: "2026-12-04T09:00:00Z", modifiedAt: "2026-12-04T09:00:00Z" });
    const fresh = row("b", { addedAt: "2026-11-20T09:00:00Z" });
    expect(ids(sortDriveRows([old, fresh], "recent"))).toEqual(["b", "a"]);
  });

  it("most_used: aperture, poi data d'aggiunta, poi id", () => {
    const rows = [
      row("c", { opens90d: 2, addedAt: "2026-11-01T09:00:00Z" }),
      row("b", { opens90d: 2, addedAt: "2026-11-05T09:00:00Z" }),
      row("a", { opens90d: 5 }),
      row("d", { opens90d: 2, addedAt: "2026-11-01T09:00:00Z" }),
    ];
    expect(ids(sortDriveRows(rows, "most_used"))).toEqual(["a", "b", "c", "d"]);
  });

  it("name: minuscolo per codice (non per lingua), poi id", () => {
    const rows = [row("1", { name: "éclair" }), row("2", { name: "Zeta" }), row("3", { name: "alfa" }), row("0", { name: "ALFA" })];
    expect(ids(sortDriveRows(rows, "name"))).toEqual(["0", "3", "2", "1"]);
  });
});
