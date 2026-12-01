import type { ItemClosure } from "../../types";

// Chiusure automatiche (revisione del 30 nov 2026, punto 2): «Riapri» sulla
// voce stessa. Le viste di task, richiesta e proposta portano `closure`; qui
// diventa la forma dell'app, in un modulo puro (nessun client) perché lo
// usano mappatori puri come `mailProposalView.ts`.

/**
 * La chiusura sulla voce (`closure` della vista di task, richiesta o proposta)
 * nella forma dell'app; una fonte ignota resta `null`, mai un'altra fonte.
 * Assente da un server più vecchio: nessun «Riapri» sulla voce.
 */
export function itemClosureOf(c: { id: string; canReopen?: boolean; source: string; auto?: boolean; closedAt?: string | null } | null | undefined): { closure?: ItemClosure } {
  if (!c) return {};
  return {
    closure: {
      id: c.id,
      canReopen: c.canReopen === true,
      source: c.source === "email" || c.source === "release" || c.source === "backfill" ? c.source : null,
      auto: c.auto === true,
      closedAt: c.closedAt ?? null,
    },
  };
}
