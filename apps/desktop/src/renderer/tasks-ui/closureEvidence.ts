import type { ClosureEvidence } from "../data/model";

/**
 * La prova di una chiusura del controllo delle voci aperte (`backfill`), in
 * parole: dal server arriva come codice (tipo e sha), qui si traduce. La
 * usano la card di Decide e la storia della task.
 */
export function closureEvidenceLabel(evidence: ClosureEvidence, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (evidence.kind === "commit") return t("home.closures.evidence.commit", { sha: evidence.sha });
  return t(`home.closures.evidence.${evidence.kind}`);
}
