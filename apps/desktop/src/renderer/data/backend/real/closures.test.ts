import { ApiError, createStubwiseClient } from "@stubwise/api-client";
import type { Closure, InboxItem, Reader } from "@stubwise/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRealClosures, toClosureView, type ClosuresApi } from "./closures";
import { itemClosureOf } from "./itemClosure";
import { presentInboxItem } from "./notifications";

// Le chiusure automatiche nella build app (design 2026-11-30, §2.4 e §6): le
// rotte `/api/closures`, le viste nella forma dell'app, i 409 come esiti, e la
// notifica `closure.applied` che apre la voce.

const PRJ = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";

const closure = (over: Record<string, unknown> = {}) =>
  ({
    id: ID,
    projectId: PRJ,
    projectCode: "MEE",
    target: { kind: "task", id: TASK, code: "MEE-12", title: "Export CSV" },
    reason: {
      source: "email",
      fromName: "Elena",
      fromAddress: "elena@acme.test",
      receivedAt: "2026-11-29T10:00:00.000Z",
      excerpt: "È online.",
      releaseId: null,
      releaseCode: null,
    },
    state: "suggested",
    auto: false,
    createdAt: "2026-11-29T10:05:00.000Z",
    decidedAt: null,
    decidedBy: null,
    reopenedAt: null,
    reopenedBy: null,
    canDecide: true,
    canReopen: false,
    ...over,
  }) as unknown as Reader<Closure>;

function fakeApi(over: Partial<ClosuresApi> = {}): ClosuresApi {
  return {
    list: vi.fn(async () => [closure()]),
    confirm: vi.fn(async () => closure({ state: "applied" })),
    dismiss: vi.fn(async () => closure({ state: "dismissed" })),
    reopen: vi.fn(async () => closure({ state: "reopened" })),
    ...over,
  };
}

const conflict = (code: string) => {
  throw new ApiError(409, code, code);
};

describe("le rotte del client (api-client)", () => {
  it("elenco con state e progetto; Chiudi, Lascia aperta e Riapri sono POST sotto /api/closures/:id", async () => {
    const calls: [string, string, unknown][] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", url, init?.body ? JSON.parse(String(init.body)) : undefined]);
      const body = url.includes("/api/closures?") ? { closures: [] } : closure();
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const closures = createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetch as never }).closures;
    await closures.list({ state: "applied", project: PRJ });
    await closures.confirm(ID);
    await closures.dismiss(ID);
    await closures.reopen(ID);
    expect(calls).toEqual([
      ["GET", `/api/closures?state=applied&project=${PRJ}`, undefined],
      ["POST", `/api/closures/${ID}/confirm`, {}],
      ["POST", `/api/closures/${ID}/dismiss`, {}],
      ["POST", `/api/closures/${ID}/reopen`, {}],
    ]);
  });
});

describe("createRealClosures", () => {
  it("le card chiedono state=suggested, il blocco state=applied; la vista porta motivo e permessi del server", async () => {
    const api = fakeApi();
    const real = createRealClosures(api);
    const [view] = await real.listClosureSuggestions();
    expect(api.list).toHaveBeenCalledWith("suggested");
    expect(view).toEqual({
      id: ID,
      projectId: PRJ,
      projectCode: "MEE",
      target: { kind: "task", id: TASK, code: "MEE-12", title: "Export CSV" },
      reason: {
        source: "email",
        fromName: "Elena",
        fromAddress: "elena@acme.test",
        receivedAt: "2026-11-29T10:00:00.000Z",
        excerpt: "È online.",
        releaseId: null,
        releaseCode: null,
        // La fixture non ha `evidence` apposta: un server di prima non lo manda.
        evidence: null,
      },
      state: "suggested",
      auto: false,
      createdAt: "2026-11-29T10:05:00.000Z",
      decidedAt: null,
      canDecide: true,
      canReopen: false,
    });
    await real.listAutoClosures();
    expect(api.list).toHaveBeenLastCalledWith("applied");
  });

  it("il controllo delle voci aperte (`backfill`): la fonte e la prova breve arrivano alla vista; anche sulla voce e nella storia", () => {
    const view = toClosureView(closure({ reason: { source: "backfill", evidence: "commit:4f9c2e1", evidenceKind: "commit", evidenceSha: "4f9c2e1" } }));
    expect(view?.reason).toMatchObject({ source: "backfill", evidence: { kind: "commit", sha: "4f9c2e1" }, releaseCode: null, fromAddress: null });
    // Il codice grezzo non si mostra mai: senza il tipo (un server di prima, un tipo nuovo) la prova non c'è.
    expect(toClosureView(closure({ reason: { source: "backfill", evidence: "commit:4f9c2e1" } }))?.reason.evidence).toBeNull();
    expect(toClosureView(closure({ reason: { source: "backfill", evidence: "x", evidenceKind: "UNKNOWN" as never } }))?.reason.evidence).toBeNull();
    expect(toClosureView(closure({ reason: { source: "backfill", evidence: "other_thread", evidenceKind: "other_thread" } }))?.reason.evidence).toEqual({ kind: "other_thread" });
    expect(itemClosureOf({ id: ID, canReopen: true, source: "backfill", auto: false, closedAt: null })).toEqual({
      closure: { id: ID, canReopen: true, source: "backfill", auto: false, closedAt: null },
    });
  });

  it("un server di prima delle chiusure (404 sull'elenco): nessuna chiusura, nessun errore", async () => {
    const real = createRealClosures(
      fakeApi({
        list: vi.fn(async () => {
          throw new ApiError(404, "not_found", "not_found");
        }),
      }),
    );
    expect(await real.listClosureSuggestions()).toEqual([]);
    expect(await real.listAutoClosures()).toEqual([]);
  });

  it("una fonte o un tipo di voce che l'app non conosce restano fuori, senza rompere l'elenco; una proposta della posta entra (destinatari)", () => {
    expect(toClosureView(closure({ target: { kind: "email_proposal", id: TASK, code: null, title: "x" } }))).toMatchObject({ target: { kind: "email_proposal", code: null, title: "x" } });
    expect(toClosureView(closure({ target: { kind: "UNKNOWN", id: TASK, code: null, title: "x" } }))).toBeNull();
    expect(toClosureView(closure({ reason: { ...closure().reason, source: "UNKNOWN" } }))).toBeNull();
    expect(toClosureView(closure())).not.toBeNull();
  });

  it("Chiudi, Lascia aperta e Riapri: riuscite → ok; 409 changed → changed; 409 changed_after → changed_after; 403 → forbidden", async () => {
    const real = createRealClosures(
      fakeApi({
        confirm: vi.fn(async () => conflict("changed")),
        dismiss: vi.fn(async () => conflict("not_suggested")),
        reopen: vi.fn(async () => conflict("changed_after")),
      }),
    );
    expect(await real.confirmClosure(ID)).toEqual({ ok: false, reason: "changed" });
    expect(await real.dismissClosure(ID)).toEqual({ ok: false, reason: "changed" });
    expect(await real.reopenClosure(ID)).toEqual({ ok: false, reason: "changed_after" });
    const forbidden = createRealClosures(
      fakeApi({
        confirm: vi.fn(async () => {
          throw new ApiError(403, "forbidden", "forbidden");
        }),
      }),
    );
    expect(await forbidden.confirmClosure(ID)).toEqual({ ok: false, reason: "forbidden" });
    expect(await createRealClosures(fakeApi()).reopenClosure(ID)).toEqual({ ok: true });
  });
});

describe("la chiusura sulla voce (`closure` delle viste)", () => {
  it("la forma dell'app; una fonte ignota diventa null; un server vecchio (assente) non dà «Riapri»", () => {
    expect(itemClosureOf({ id: ID, canReopen: true, source: "email", auto: true, closedAt: "2026-11-29T10:00:00.000Z" })).toEqual({
      closure: { id: ID, canReopen: true, source: "email", auto: true, closedAt: "2026-11-29T10:00:00.000Z" },
    });
    expect(itemClosureOf({ id: ID, source: "UNKNOWN" })).toEqual({ closure: { id: ID, canReopen: false, source: null, auto: false, closedAt: null } });
    expect(itemClosureOf(undefined)).toEqual({});
  });
});

describe("la notifica closure.applied nel pannello", () => {
  afterEach(() => vi.unstubAllEnvs());
  const item = (over: Record<string, unknown>) =>
    ({
      id: "44444444-4444-4444-8444-444444444444",
      kind: "closure.applied",
      projectId: PRJ,
      text: "Closed on its own: MEE-12 Export CSV",
      summary: null,
      actions: ["open", "snooze", "handled"],
      readAt: null,
      status: "open",
      snoozedUntil: null,
      ticketId: null,
      jobId: null,
      createdAt: "2026-11-29T10:06:00.000Z",
      ...over,
    }) as unknown as InboxItem;

  it("una task: apre il pannello della task dal link del server; nessuna decisione", () => {
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    const n = presentInboxItem(item({ url: "/#/p/MEE/tasks?task=MEE-12" }), {
      taskCodes: new Map(),
      projectCodes: new Map([[PRJ, "MEE"]]),
    });
    expect(n.link).toBe("#/p/MEE/tasks?task=MEE-12");
    expect(n.title).toBe("Closed on its own: MEE-12 Export CSV");
    expect(n.kind).toBe("closure.applied");
  });

  it("una richiesta: apre la richiesta nel suo progetto", () => {
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    const n = presentInboxItem(item({ url: `/#/p/MEE/requests?request=${TASK}` }), {
      taskCodes: new Map(),
      projectCodes: new Map([[PRJ, "MEE"]]),
    });
    expect(n.link).toBe(`#/p/MEE/requests?request=${TASK}`);
  });
});
