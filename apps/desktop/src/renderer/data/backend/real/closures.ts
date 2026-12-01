import { ApiError } from "@stubwise/api-client";
import type { Closure, Reader } from "@stubwise/shared";
import type * as Fake from "../../api";
import type { ClosureView, ClosureWriteResult } from "../../closures/types";
import type { ClosureEvidence } from "../../model";
import { appClient } from "./client";

// Le chiusure automatiche nella build app (design 2026-11-30, §2.4 e §6), sulle
// rotte `/api/closures`: l'elenco per chi guarda (il pubblico lo filtra il
// SERVER), «Chiudi», «Lascia aperta» e «Riapri». `canDecide`/`canReopen`
// vengono dal server: il client li legge, non li deduce. I 409 diventano un
// esito (`changed`, `changed_after`), mai un'eccezione in faccia alla persona.

/** Le rotte che servono, iniettabili nei test. */
export interface ClosuresApi {
  list(state: "suggested" | "applied"): Promise<Reader<Closure>[]>;
  confirm(id: string): Promise<unknown>;
  dismiss(id: string): Promise<unknown>;
  reopen(id: string): Promise<unknown>;
}

/**
 * La prova del backfill come la manda il server (tipo e sha, ricavati dal
 * codice): un tipo ignoto (enum aperto) o un commit senza sha non è una prova
 * da mostrare.
 */
export function evidenceOf(kind: string | null | undefined, sha: string | null | undefined): ClosureEvidence | null {
  if (kind === "commit") return sha ? { kind: "commit", sha } : null;
  if (kind === "other_thread" || kind === "legacy_note") return { kind };
  return null;
}

/** Una chiusura del server nella forma dell'app; un tipo di voce ignoto resta fuori. */
export function toClosureView(c: Reader<Closure>): ClosureView | null {
  if (c.target.kind !== "task" && c.target.kind !== "request" && c.target.kind !== "email_proposal") return null;
  const source = c.reason.source === "email" || c.reason.source === "release" || c.reason.source === "backfill" ? c.reason.source : null;
  if (!source) return null;
  const state = (["suggested", "applied", "dismissed", "reopened"] as const).find((s) => s === c.state);
  if (!state) return null;
  return {
    id: c.id,
    projectId: c.projectId,
    projectCode: c.projectCode ?? null,
    target: { kind: c.target.kind, id: c.target.id, code: c.target.code ?? null, title: c.target.title },
    reason: {
      source,
      fromName: c.reason.fromName ?? null,
      fromAddress: c.reason.fromAddress ?? null,
      receivedAt: c.reason.receivedAt ?? null,
      excerpt: c.reason.excerpt ?? null,
      releaseId: c.reason.releaseId ?? null,
      releaseCode: c.reason.releaseCode ?? null,
      // Additivo: un server di prima non lo manda.
      evidence: evidenceOf(c.reason.evidenceKind, c.reason.evidenceSha),
    },
    state,
    auto: c.auto === true,
    createdAt: c.createdAt,
    decidedAt: c.decidedAt ?? null,
    canDecide: c.canDecide === true,
    canReopen: c.canReopen === true,
  };
}

/** Un errore del server come esito: i 409 dicono che la voce è cambiata. */
function failure(error: unknown): ClosureWriteResult {
  if (!(error instanceof ApiError)) return { ok: false, reason: "failed" };
  if (error.code === "changed_after") return { ok: false, reason: "changed_after" };
  if (error.status === 409) return { ok: false, reason: "changed" };
  if (error.status === 403) return { ok: false, reason: "forbidden" };
  if (error.status === 404) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "failed" };
}

/**
 * Un server di prima delle chiusure non ha `/api/closures` (404): nessuna
 * chiusura, e Decide resta col resto invece di andare in errore.
 */
async function notYetOnServer(read: () => Promise<Reader<Closure>[]>): Promise<Reader<Closure>[]> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
}

export function createRealClosures(api: ClosuresApi): typeof Fake.closures {
  const list = async (state: "suggested" | "applied") =>
    (await notYetOnServer(() => api.list(state))).flatMap((c) => {
      const view = toClosureView(c);
      return view ? [view] : [];
    });
  const write = async (call: () => Promise<unknown>): Promise<ClosureWriteResult> => {
    try {
      await call();
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  };
  return {
    listClosureSuggestions: () => list("suggested"),
    listAutoClosures: () => list("applied"),
    confirmClosure: (id) => write(() => api.confirm(id)),
    dismissClosure: (id) => write(() => api.dismiss(id)),
    reopenClosure: (id) => write(() => api.reopen(id)),
  };
}

export const closures: typeof Fake.closures = createRealClosures({
  list: (state) => appClient().closures.list({ state }),
  confirm: (id) => appClient().closures.confirm(id),
  dismiss: (id) => appClient().closures.dismiss(id),
  reopen: (id) => appClient().closures.reopen(id),
});
