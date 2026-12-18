import { t } from "@stubwise/i18n";
import { plainUntrusted, sourceDomains, type AnalysisDraft, type AnalysisFilterResult } from "@stubwise/shared";

type Lang = "it" | "en";
const MAX_DOMAINS = 5;

/** Etichette dei campi per chiave (le dà il contesto; una chiave sconosciuta resta neutralizzata). */
type Labels = ReadonlyMap<string, string>;

/** Un'etichetta o una chiave che viene da Claude: inerte. */
const safeName = (labels: Labels, key: string) => labels.get(key) ?? plainUntrusted(key, 60);

const droppedLine = (lang: Lang, labels: Labels, dropped: AnalysisFilterResult["dropped"]) =>
  dropped
    .slice(0, 10)
    .map((d) => `«${safeName(labels, d.key)}»: ${t(lang, `comment.analysisReason.${d.reason}`)}`)
    .join("; ") + (dropped.length > 10 ? "; …" : "");

/**
 * Il commento di Claude a fine analisi (sviluppo prodotti, fetta 4b;
 * `docs/invariants/task-analysis.md`, punto 4). Testo SEMPLICE: le fonti
 * come soli domini (al più 5 più il conto, mai un link), la sintesi del
 * modello passata da `plainUntrusted` (niente markdown attivo né URL). Gli URL
 * completi, i titoli e le note si leggono solo dalla vista delle bozze.
 */
export function analysisComment(lang: Lang, labels: Labels, drafts: readonly AnalysisDraft[], filtered: AnalysisFilterResult): string {
  const lines = [t(lang, "comment.analysisDone", { count: drafts.length })];
  const estimates = drafts.filter((d) => d.meta.estimate);
  if (estimates.length > 0) lines.push(t(lang, "comment.analysisEstimates", { count: estimates.length, labels: estimates.map((d) => safeName(labels, d.key)).join(", ") }));
  const domains = sourceDomains(drafts.flatMap((d) => d.meta.sources.map((s) => s.url))).map((d) => plainUntrusted(d, 100).replace(/\./g, "\u2024"));
  if (domains.length > 0) {
    const shown = domains.slice(0, MAX_DOMAINS).join(", ");
    lines.push(
      domains.length > MAX_DOMAINS
        ? t(lang, "comment.analysisSourcesMore", { domains: shown, more: domains.length - MAX_DOMAINS })
        : t(lang, "comment.analysisSources", { domains: shown }),
    );
  }
  if (filtered.dropped.length > 0) lines.push(t(lang, "comment.analysisDropped", { count: filtered.dropped.length, items: droppedLine(lang, labels, filtered.dropped) }));
  if (filtered.summary !== "") lines.push("", t(lang, "comment.analysisSummary"), plainUntrusted(filtered.summary));
  return lines.join("\n");
}

/** Il commento quando nessun dato è utilizzabile: niente scritto, e perché. */
export function analysisNoDataComment(lang: Lang, labels: Labels, filtered: AnalysisFilterResult | null): string {
  const items = filtered && filtered.dropped.length > 0 ? t(lang, "comment.analysisDropped", { count: filtered.dropped.length, items: droppedLine(lang, labels, filtered.dropped) }) : "";
  return t(lang, "comment.analysisNoData", { items }).trim();
}
