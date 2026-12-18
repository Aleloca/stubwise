import { describe, expect, it } from "vitest";
import {
  DATA_EVENT_CATALOG,
  DATA_EVENT_TYPES,
  dataEventEnvelopeSchema,
  WEBHOOK_RENDER_ROUTES,
  WEBHOOK_RETRY_DELAYS_MS,
} from "./data-events.js";

// Gli eventi sui dati dei webhook delle chiavi API (fetta 3 di «API pubbliche»).

describe("il catalogo degli eventi sui dati", () => {
  it("ogni tipo ha la sua voce, e nessuna voce è di troppo", () => {
    expect(Object.keys(DATA_EVENT_CATALOG).sort()).toEqual([...DATA_EVENT_TYPES].sort());
  });

  it("le cancellazioni sono esattamente cinque, e non hanno una rotta di resa", () => {
    const deletions = DATA_EVENT_TYPES.filter((t) => DATA_EVENT_CATALOG[t].deletion);
    // `milestone.deleted` (fetta 7): la fotografia `{ id, projectId, name }` scritta dal trigger.
    expect(deletions.sort()).toEqual(["comment.deleted", "doc_page.deleted", "milestone.deleted", "product_page.deleted", "task.deleted"]);
    for (const t of deletions) expect(DATA_EVENT_CATALOG[t].render).toBeNull();
  });

  it("le rotte di resa stanno tutte nell'allowlist del token, e ogni rotta dell'allowlist serve a un tipo", () => {
    const used = new Set(DATA_EVENT_TYPES.map((t) => DATA_EVENT_CATALOG[t].render).filter((r): r is string => r !== null));
    expect([...used].sort()).toEqual([...WEBHOOK_RENDER_ROUTES].sort());
  });

  it("i tentativi coprono fra 23 e 24 ore", () => {
    const total = WEBHOOK_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(23 * 3_600_000);
    expect(total).toBeLessThanOrEqual(24 * 3_600_000);
  });

  it("l'involucro: `changes` è facoltativo, un tipo sconosciuto no", () => {
    const base = { id: "7f1c2a1e-0000-4000-8000-0000000000a1", type: "task.updated", occurredAt: "2026-12-07T10:00:00.000Z", projectId: "7f1c2a1e-0000-4000-8000-0000000000b1", data: {} };
    expect(dataEventEnvelopeSchema.safeParse(base).success).toBe(true);
    expect(dataEventEnvelopeSchema.parse({ ...base, changes: ["statusId"] }).changes).toEqual(["statusId"]);
    expect(dataEventEnvelopeSchema.safeParse({ ...base, type: "task.exploded" }).success).toBe(false);
  });

  it("fetta 7: i tipi dell'app esterna nei loro gruppi, `company.archived` non è una cancellazione (la riga resta)", () => {
    const groupOf = (g: string) => DATA_EVENT_TYPES.filter((t) => DATA_EVENT_CATALOG[t].group === g);
    expect(groupOf("milestones")).toEqual(["milestone.created", "milestone.updated", "milestone.deleted"]);
    expect(groupOf("decisions")).toEqual([
      "decision_request.created",
      "decision_request.answered",
      "decision_request.withdrawn",
      "decision.recorded",
      "decision.updated",
    ]);
    expect(groupOf("companies")).toEqual(["company.created", "company.updated", "company.archived"]);
    expect(DATA_EVENT_CATALOG["company.archived"]).toMatchObject({ deletion: false, render: "/api/projects/:projectId/clients/:clientId" });
    expect(DATA_EVENT_TYPES.at(-1)).toBe("webhook.ping");
  });
});
