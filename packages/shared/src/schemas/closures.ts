import { z } from "zod";
import { personRefSchema } from "./person-ref.js";

// Chiusure automatiche (`docs/plans/2026-11-30-chiusure-automatiche-design.md`,
// §2.4 e §4): una proposta della posta, una task o una richiesta che una
// fonte (una mail del thread, un rilascio) dice FATTA. Lo stato vive nella
// tabella `closures`; qui la forma che API, app e MCP leggono. Una foglia: non
// importa altri schemi oltre a `person-ref` (`load-isolated.test.ts`).

/** La voce che si chiude. */
export const closureTargetKindSchema = z.enum(["task", "request", "email_proposal"]);
export type ClosureTargetKind = z.infer<typeof closureTargetKindSchema>;

/**
 * Da dove viene: una mail del thread, un rilascio, o il controllo delle voci
 * aperte (`backfill`, 30 nov 2026: lo script a mano, la cui prova breve sta in
 * `reason.evidence`, come codice). Un valore nuovo qui è additivo per i client che leggono
 * da `readerSchema` (lo aprono e riportano l'ignoto come `UNKNOWN`).
 */
export const closureSourceSchema = z.enum(["email", "release", "backfill"]);
export type ClosureSource = z.infer<typeof closureSourceSchema>;

/**
 * La prova breve di una fonte `backfill`, come CODICE (1 dic 2026: mai testo
 * in una lingua nel database; il client la traduce). In `closures.source_code`:
 * - `commit:<sha corto>` — un commit fuori da ogni rilascio;
 * - `other_thread` — una mail di un altro thread (un'altra casella);
 * - `legacy_note` — una nota di rilascio storica (senza un rilascio).
 */
export const closureEvidenceKindSchema = z.enum(["commit", "other_thread", "legacy_note"]);
export type ClosureEvidenceKind = z.infer<typeof closureEvidenceKindSchema>;
export type ClosureEvidence = { kind: "commit"; sha: string } | { kind: "other_thread" } | { kind: "legacy_note" };

/** Il codice da scrivere in `source_code` per una prova del backfill. */
export function closureEvidenceCode(evidence: ClosureEvidence): string {
  return evidence.kind === "commit" ? `commit:${evidence.sha}` : evidence.kind;
}

/** Il codice letto da `source_code`; null se non è un codice noto (una riga di prima, un valore nuovo). */
export function parseClosureEvidenceCode(code: string | null | undefined): ClosureEvidence | null {
  if (!code) return null;
  if (code === "other_thread" || code === "legacy_note") return { kind: code };
  const commit = /^commit:([0-9a-f]{4,40})$/.exec(code);
  return commit ? { kind: "commit", sha: commit[1]! } : null;
}

/**
 * `suggested` = la card «Sembra fatta: chiudere?»; `applied` = chiusa (da sola
 * o confermata); `dismissed` = «Lascia aperta»; `reopened` = «Riapri».
 */
export const closureStateSchema = z.enum(["suggested", "applied", "dismissed", "reopened"]);
export type ClosureState = z.infer<typeof closureStateSchema>;

/**
 * Il MOTIVO della card, sempre dai dati (mai testo del modello, design §5).
 * Piatto e con i default, così un campo nuovo resta additivo: per la posta
 * mittente, data ed estratto della mail; per un rilascio il suo codice e
 * l'id (il link alla nota). Quello che non vale per la fonte resta null.
 */
export const closureReasonSchema = z.object({
  source: closureSourceSchema,
  fromName: z.string().nullable().default(null),
  fromAddress: z.string().nullable().default(null),
  receivedAt: z.iso.datetime().nullable().default(null),
  /** `email_messages.text_excerpt`, come lo vede il decisore di una proposta passata. */
  excerpt: z.string().nullable().default(null),
  releaseId: z.uuid().nullable().default(null),
  /** Il codice del rilascio (`MEE-V12`). */
  releaseCode: z.string().nullable().default(null),
  /**
   * Solo per `backfill`: il CODICE grezzo della prova (`commit:<sha>`,
   * `other_thread`, `legacy_note`). Additivo; i client leggono i due campi
   * sotto, che il server ne ricava, e traducono.
   */
  evidence: z.string().nullable().default(null),
  /** Solo per `backfill`: il tipo della prova ({@link closureEvidenceKindSchema}). Additivo. */
  evidenceKind: closureEvidenceKindSchema.nullable().default(null),
  /** Solo per una prova `commit`: lo sha corto. Additivo. */
  evidenceSha: z.string().nullable().default(null),
});
export type ClosureReason = z.infer<typeof closureReasonSchema>;

/** Una chiusura come la mostra Decide della Home e il blocco «Chiuse da sole». */
export const closureSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  projectCode: z.string().nullable().default(null),
  target: z.object({
    kind: closureTargetKindSchema,
    id: z.uuid(),
    /** `MEE-12`, `MEE-R3`; null per una proposta della posta. */
    code: z.string().nullable().default(null),
    title: z.string(),
  }),
  reason: closureReasonSchema,
  state: closureStateSchema,
  /** Chiusa da sola (nessuno l'ha decisa). */
  auto: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable().default(null),
  decidedBy: personRefSchema.nullable().default(null),
  reopenedAt: z.iso.datetime().nullable().default(null),
  reopenedBy: personRefSchema.nullable().default(null),
  /** Calcolati dal SERVER (il permesso della voce): il client li legge, non li deduce. */
  canDecide: z.boolean().default(false),
  canReopen: z.boolean().default(false),
});
export type Closure = z.infer<typeof closureSchema>;

/**
 * La chiusura sulla VOCE stessa (revisione di sicurezza, punto 2): la vista di
 * una task, di una richiesta o di una proposta della posta la porta quando la
 * voce è chiusa da una chiusura `applied` (l'ultima), così «Riapri» sta sulla
 * voce e non solo nel blocco «Chiuse da sole» (che tiene 7 giorni e solo le
 * automatiche). `canReopen` lo calcola il SERVER (il permesso della voce; per
 * una proposta: esserne destinatario): il client lo legge, non lo deduce. Una
 * voce toccata dopo la chiusura risponde comunque 409 `changed_after`.
 */
export const itemClosureSchema = z.object({
  id: z.uuid(),
  canReopen: z.boolean().default(false),
  source: closureSourceSchema,
  auto: z.boolean().default(false),
  closedAt: z.iso.datetime().nullable().default(null),
});
export type ItemClosure = z.infer<typeof itemClosureSchema>;

export const closureListResponseSchema = z.object({
  closures: z.array(closureSchema).default([]),
});
export type ClosureListResponse = z.infer<typeof closureListResponseSchema>;
