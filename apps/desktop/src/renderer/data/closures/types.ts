// Le chiusure automatiche (`docs/plans/2026-11-30-chiusure-automatiche-design.md`
// §2.4, §5, §6): una task o una richiesta che una fonte (una mail del thread,
// un rilascio) dice FATTA. In Home: la card «Sembra fatta: chiudere?» in
// Decide (`suggested`) e il blocco «Chiuse da sole» (le automatiche degli
// ultimi 7 giorni, con «Riapri»).

import type { ClosureEvidence } from "../model";

/** `backfill` = il controllo delle voci aperte (30 nov 2026): la prova sta in `reason.evidence`. */
export type ClosureSource = "email" | "release" | "backfill";
export type ClosureState = "suggested" | "applied" | "dismissed" | "reopened";

/** Il motivo, sempre dai dati (mai testo del modello): per la posta mittente, data ed estratto; per un rilascio il codice. */
export interface ClosureReason {
  source: ClosureSource;
  fromName: string | null;
  fromAddress: string | null;
  receivedAt: string | null;
  excerpt: string | null;
  releaseId: string | null;
  /** `AUD-V3`. */
  releaseCode: string | null;
  /** Solo per `backfill`: la prova (un commit, una mail di un altro thread, una nota storica), da tradurre. */
  evidence?: ClosureEvidence | null;
}

/** Una chiusura come la legge chi guarda. */
export interface ClosureView {
  id: string;
  projectId: string;
  projectCode: string | null;
  target: {
    /** Una proposta della posta compare solo nella build app, in «Chiuse da sole», per i suoi destinatari. */
    kind: "task" | "request" | "email_proposal";
    id: string;
    /** `AUD-12`, `AUD-R3`; null per una proposta. */
    code: string | null;
    title: string;
  };
  reason: ClosureReason;
  state: ClosureState;
  /** Chiusa da sola (nessuno l'ha decisa). */
  auto: boolean;
  createdAt: string;
  decidedAt: string | null;
  /** Calcolati dal server (il permesso della voce): il client li legge, non li deduce. */
  canDecide: boolean;
  canReopen: boolean;
}

/**
 * L'esito di «Chiudi», «Lascia aperta» o «Riapri»:
 * - `changed`: la voce è cambiata nel frattempo (409 `changed`, o la card è già decisa);
 * - `changed_after`: «Riapri» su una voce toccata dopo la chiusura (va riaperta a mano);
 * - `forbidden`, `not_found`, `failed`: il resto.
 */
export type ClosureWriteResult =
  | { ok: true }
  | { ok: false; reason: "changed" | "changed_after" | "forbidden" | "not_found" | "failed" };

/** Una chiusura come la scrive il seme (e lo stato del prototipo). */
export interface ClosureDef {
  id: string;
  projectId: string;
  target: { kind: "task" | "request"; id: string };
  reason: ClosureReason;
  /**
   * Le persone della card oltre ad assegnatario e richiedenti: i destinatari
   * della mail che è la fonte (sul server, gli indirizzi del messaggio).
   */
  mailPersonIds: string[];
  state: ClosureState;
  auto: boolean;
  createdAt: string;
  decidedAt: string | null;
  decidedById: string | null;
  reopenedAt: string | null;
  reopenedById: string | null;
  /** Lo stato di prima, per «Riapri»; e quello scritto dalla chiusura, per sapere se qualcuno l'ha toccata dopo. */
  previous: { statusId?: string; requestStatus?: "new" | "refining" | "ready" } | null;
  applied: { statusId?: string } | null;
}
