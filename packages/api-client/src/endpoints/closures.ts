import { closureListResponseSchema, closureSchema } from "@stubwise/shared";
import type { Closure, Reader } from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * Le chiusure automatiche (`docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §2.4 e §6): le card «Sembra fatta: chiudere?» (`suggested`), le chiuse da
 * sole degli ultimi 7 giorni (`applied`), «Chiudi», «Lascia aperta» e
 * «Riapri». I 409 (`changed`, `not_suggested`, `changed_after`,
 * `not_applied`) arrivano come `ApiError` col loro `code`.
 */
export function createClosuresEndpoints(request: ApiRequest) {
  return {
    async list(filters: { state?: "suggested" | "applied"; project?: string } = {}): Promise<Reader<Closure>[]> {
      const query = toQuery({ state: filters.state, project: filters.project });
      const res = await request("GET", `/api/closures${query}`, undefined, closureListResponseSchema);
      return res.closures;
    },
    confirm(id: string): Promise<Reader<Closure>> {
      return request("POST", `/api/closures/${seg(id)}/confirm`, {}, closureSchema);
    },
    dismiss(id: string): Promise<Reader<Closure>> {
      return request("POST", `/api/closures/${seg(id)}/dismiss`, {}, closureSchema);
    },
    reopen(id: string): Promise<Reader<Closure>> {
      return request("POST", `/api/closures/${seg(id)}/reopen`, {}, closureSchema);
    },
  };
}
