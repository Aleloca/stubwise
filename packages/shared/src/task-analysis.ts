import { z } from "zod";
import type { CustomFieldConfig, CustomFieldType } from "./schemas/custom-fields.js";
import { checkCustomFieldValue, isHttpUrl, type CustomFieldDraftMeta, type CustomFieldTableRow, type CustomFieldValue } from "./schemas/custom-field-values.js";

/**
 * Sviluppo prodotti, fetta 4b: il lavoro di analisi di Claude su una task
 * senza codice (piano `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`,
 * invariante `docs/invariants/task-analysis.md`).
 *
 * Qui le regole PURE, le stesse per il worker e per il finto del desktop:
 * la forma dell'uscita del modello con i suoi tetti, il filtro che decide
 * quali dati diventano bozze (e perché gli altri no), e la neutralizzazione
 * del testo non fidato che finisce nel commento di Claude.
 */

/** La strada del lavoro di Claude su una task: dal suo tipo. */
export const CLAUDE_WORK_KINDS = ["code", "analysis"] as const;
export const claudeWorkSchema = z.enum(CLAUDE_WORK_KINDS);
export type ClaudeWork = z.infer<typeof claudeWorkSchema>;

/** I tetti dell'uscita: oltre, il testo si tronca, le fonti in più si lasciano. */
export const ANALYSIS_LIMITS = {
  summary: 2000,
  note: 2000,
  sourceTitle: 200,
  sourceUrl: 2048,
  sourcesPerField: 20,
  fields: 100,
  instructions: 4000,
} as const;

/** Il fornitore delle fonti (P6): il web pubblico in v1; uno a pagamento sarà un valore in più. */
export const ANALYSIS_PROVIDERS = ["web"] as const;
export type AnalysisProvider = (typeof ANALYSIS_PROVIDERS)[number];

/**
 * L'uscita del modello, come arriva: tutto facoltativo e senza limiti, perché
 * il filtro decide campo per campo (un dato sbagliato non deve far perdere gli
 * altri). I tetti li applica `filterAnalysisOutput`.
 */
export const analysisOutputSchema = z.object({
  fields: z
    .array(
      z.object({
        // Tollerante (review A6): una chiave che non è una stringa scarta QUELLA voce, non l'uscita intera.
        key: z.unknown(),
        value: z.unknown().optional(),
        rows: z.unknown().optional(),
        sources: z.array(z.object({ url: z.unknown().optional(), title: z.unknown().optional() }).passthrough()).optional(),
        estimate: z.boolean().optional(),
        note: z.unknown().optional(),
      }),
    )
    .default([]),
  summary: z.unknown().optional(),
});
export type AnalysisOutput = z.infer<typeof analysisOutputSchema>;

/**
 * L'ultimo blocco ```json del testo finale, o il testo intero: il JSON letto,
 * o null se non c'è un JSON con la forma dell'uscita.
 */
export function parseAnalysisOutput(text: string): AnalysisOutput | null {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)].map((m) => m[1]!);
  const candidates = blocks.length > 0 ? [blocks.at(-1)!] : [text.trim()];
  for (const raw of candidates) {
    try {
      const parsed = analysisOutputSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // non è JSON
    }
  }
  return null;
}

/** Un campo che Claude può compilare: le definizioni vive del gruppo del tipo. */
export interface AnalysisFieldDef {
  key: string;
  type: CustomFieldType;
  config: CustomFieldConfig;
}

/** Perché un dato non è diventato una bozza. */
export type AnalysisDropReason =
  | "unknown_key"
  | "not_allowed_type"
  | "duplicate_key"
  | "missing_source"
  | "missing_note"
  | "empty"
  | "invalid_value"
  | "unknown_option";

/** Una bozza pronta per `writeFieldDrafts`: valore (o righe) e meta. */
export interface AnalysisDraft {
  key: string;
  value?: CustomFieldValue;
  rows?: { cells: Record<string, unknown> }[];
  meta: CustomFieldDraftMeta & { provider: AnalysisProvider };
}

export interface AnalysisFilterResult {
  drafts: AnalysisDraft[];
  dropped: { key: string; reason: AnalysisDropReason }[];
  /** La sintesi di Claude, troncata; NON fidata (passa da `plainUntrusted` prima di mostrarla). */
  summary: string;
}

/** I tipi che Claude non compila mai: una persona o un'azienda non si sceglie da dati del web. */
const NOT_FOR_CLAUDE: readonly CustomFieldType[] = ["person", "company"];

const clip = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "") return null;
  return s.length > max ? s.slice(0, max) : s;
};

/** Un'opzione per id, o per etichetta (maiuscole a parte): Claude vede entrambe. */
function optionId(config: CustomFieldConfig, given: unknown): unknown {
  if (typeof given !== "string") return given;
  const live = (config.options ?? []).filter((o) => !o.archived);
  if (live.some((o) => o.id === given)) return given;
  const byLabel = live.find((o) => o.label.trim().toLowerCase() === given.trim().toLowerCase());
  return byLabel ? byLabel.id : given;
}

function normalizeScalar(def: { type: CustomFieldType; config: CustomFieldConfig }, value: unknown): unknown {
  if (def.type === "choice") return optionId(def.config, value);
  if (def.type === "multi_choice" && Array.isArray(value)) return value.map((v) => optionId(def.config, v));
  return value;
}

/** Le righe di una tabella: le celle delle colonne persona/azienda si TOLGONO, le altre si normalizzano. */
function normalizeRows(config: CustomFieldConfig, rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  const columns = new Map((config.columns ?? []).filter((c) => !c.archived).map((c) => [c.key, c]));
  return rows.map((row) => {
    const cells = row && typeof row === "object" && (row as { cells?: unknown }).cells && typeof (row as { cells: unknown }).cells === "object" ? ((row as { cells: Record<string, unknown> }).cells) : {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cells)) {
      const col = columns.get(k);
      if (col && NOT_FOR_CLAUDE.includes(col.type)) continue;
      out[k] = col ? normalizeScalar({ type: col.type, config: col.config }, v) : v;
    }
    // Mai un id dato dal modello: una riga di Claude è sempre nuova.
    return { cells: out };
  });
}

/**
 * Decide quali dati dell'uscita diventano bozze, nell'ordine dell'invariante:
 * chiave del gruppo, tipo ammesso, chiave non ripetuta, fonte o stima con la
 * nota, valore valido per la definizione (la regola della 1c, che lo
 * normalizza), non vuoto. Ogni scarto ha il suo motivo.
 */
export function filterAnalysisOutput(defs: readonly AnalysisFieldDef[], output: AnalysisOutput): AnalysisFilterResult {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const seen = new Set<string>();
  const drafts: AnalysisDraft[] = [];
  const dropped: AnalysisFilterResult["dropped"] = [];
  for (const entry of output.fields.slice(0, ANALYSIS_LIMITS.fields)) {
    if (typeof entry.key !== "string") {
      dropped.push({ key: "(chiave non valida)", reason: "unknown_key" });
      continue;
    }
    const key = entry.key;
    const def = byKey.get(key);
    if (!def) {
      dropped.push({ key, reason: "unknown_key" });
      continue;
    }
    if (NOT_FOR_CLAUDE.includes(def.type)) {
      dropped.push({ key, reason: "not_allowed_type" });
      continue;
    }
    if (seen.has(key)) {
      dropped.push({ key, reason: "duplicate_key" });
      continue;
    }
    seen.add(key);

    const sources = (entry.sources ?? [])
      .map((s) => ({ url: clip(s.url, ANALYSIS_LIMITS.sourceUrl), title: clip(s.title, ANALYSIS_LIMITS.sourceTitle) }))
      .filter((s): s is { url: string; title: string | null } => s.url !== null && isHttpUrl(s.url))
      .slice(0, ANALYSIS_LIMITS.sourcesPerField)
      .map((s) => (s.title ? { url: s.url, title: s.title } : { url: s.url }));
    const estimate = entry.estimate === true;
    const note = clip(entry.note, ANALYSIS_LIMITS.note);
    if (!estimate && sources.length === 0) {
      dropped.push({ key, reason: "missing_source" });
      continue;
    }
    if (estimate && note === null) {
      dropped.push({ key, reason: "missing_note" });
      continue;
    }

    const raw = def.type === "table" ? normalizeRows(def.config, entry.rows) : normalizeScalar(def, entry.value);
    if (raw === undefined || raw === null) {
      dropped.push({ key, reason: "empty" });
      continue;
    }
    // Una bozza non porta le celle delle colonne archiviate (`archivedFrom: null`, 1e).
    const checked = checkCustomFieldValue(def, raw, null, { archivedFrom: null });
    if (!checked.ok) {
      dropped.push({ key, reason: checked.reason });
      continue;
    }
    if (checked.value === null) {
      dropped.push({ key, reason: "empty" });
      continue;
    }
    const meta = { sources, estimate, note, provider: "web" as const };
    if (def.type === "table") {
      drafts.push({ key, rows: (checked.value as CustomFieldTableRow[]).map((r) => ({ cells: r.cells })), meta });
    } else {
      drafts.push({ key, value: checked.value as CustomFieldValue, meta });
    }
  }
  for (const entry of output.fields.slice(ANALYSIS_LIMITS.fields)) dropped.push({ key: typeof entry.key === "string" ? entry.key : "(chiave non valida)", reason: "unknown_key" });
  return { drafts, dropped, summary: clip(output.summary, ANALYSIS_LIMITS.summary) ?? "" };
}

/**
 * Un testo NON fidato reso inerte per il commento di Claude: niente caratteri
 * di controllo, ogni carattere di markdown con il backslash, gli URL spezzati
 * (`https[:]//`) così che nessun renderer ne faccia un link, e il taglio.
 */
export function plainUntrusted(text: string, max: number = ANALYSIS_LIMITS.summary): string {
  const noControl = Array.from(text)
    .filter((c) => {
      const code = c.codePointAt(0)!;
      return code === 0x0a || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f) && !(code >= 0x200b && code <= 0x200f) && !(code >= 0x202a && code <= 0x202e) && !(code >= 0x2066 && code <= 0x2069));
    })
    .join("");
  const clipped = noControl.length > max ? `${noControl.slice(0, max)}…` : noControl;
  return clipped
    .replace(/[\\`*_[\]()#>!|~<{}+-]/g, (c) => `\\${c}`)
    .replace(/\b([a-z][a-z0-9+.-]*):\/\//gi, "$1[:]//")
    .replace(/\bwww\./gi, "www[.]");
}

/** Un testo su una riga sola per il log del job (review A6): niente a capo né caratteri di controllo, tagliato. */
export function oneLine(text: string, max = 200): string {
  const clean = Array.from(text)
    .map((c) => {
      const code = c.codePointAt(0)!;
      return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f) || (code >= 0x2028 && code <= 0x2029) ? " " : c;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** I domini delle fonti (senza «www.»), deduplicati nell'ordine: nel commento solo questi, mai un link. */
export function sourceDomains(urls: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
      if (host && !out.includes(host)) out.push(host);
    } catch {
      // non è un URL: non compare
    }
  }
  return out;
}
