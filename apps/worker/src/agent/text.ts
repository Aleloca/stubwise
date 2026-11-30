import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import type { AgentRunner, AgentRunOptions, AgentRunResult, AgentRunSession, UsageTag } from "./runner.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { NATIVE_TOOLS } from "./native-tools.js";

/**
 * Helper CONDIVISI dei run "di solo testo" dell'agente.
 *
 * Prima della fase 5 questo pattern era triplicato: `textFromRun` nel report
 * giornaliero, `outputOrThrow` + `parseAgentJson` nell'intake e (di nuovo, con
 * un altro prefisso d'errore) nella stima del backlog. Sono run senza tool e
 * senza working tree: prompt dentro, testo fuori. Qui vive una sola copia.
 *
 * Contratto (identico a quello che i tre adottanti già avevano):
 * - `runner.run` RISOLVE anche su exit non-zero (è un risultato, non un
 *   errore): un exit ≠ 0 non produce MAI testo, perché un output parziale di
 *   un run crashato è peggio di nessun output;
 * - un output vuoto (o solo spazi) equivale a nessun output;
 * - le eccezioni del runner (timeout, spawn, limite) NON vengono ingoiate: chi
 *   chiama decide se sono best-effort (report, riassunti → catch e null) o
 *   fatali (intake, stima → il job va in retry).
 */

/** Turni massimi di default: un run di solo testo non ne usa di più. */
const DEFAULT_MAX_TURNS = 3;

export interface RunAgentTextOptions {
  /** Prompt completo (può contenere contenuto NON fidato). */
  prompt: string;
  /**
   * Working directory del run. Assente → una dir temporanea vuota creata qui e
   * rimossa alla fine: i run di solo testo non leggono il disco, ma il CLI una
   * cwd la vuole comunque.
   */
  cwd?: string;
  /** Modello (es. "haiku"); omesso = default del CLI. */
  model?: string;
  /** Credenziale del provider AI risolta dalla catena; omessa = env/OAuth. */
  provider?: ResolvedProvider;
  /** Timeout complessivo del run in millisecondi. */
  timeoutMs: number;
  /** Turni agentici massimi (default 3). */
  maxTurns?: number;
  /**
   * Permission mode del run. Default "plan" (sola analisi): è la modalità
   * giusta per un run che deve solo scrivere testo. L'intake e la stima del
   * backlog usano storicamente "default" e restano tali.
   */
  permissionMode?: "default" | "acceptEdits" | "plan";
  /**
   * I tool nativi del run (`native-tools.ts`). Default: nessuno
   * (`NATIVE_TOOLS.text`), il materiale di un run di testo sta nel prompt.
   */
  builtinTools?: AgentRunOptions["builtinTools"];
  /** Sessione a cui appartiene il run (vedi AgentRunSession). */
  session?: AgentRunSession;
  /** Etichetta del run (operazione, progetto, owner), inoltrata tale e quale. */
  usage: UsageTag;
}

/**
 * Esegue un run di solo testo e ne restituisce l'output trimmato, oppure null
 * se il run è uscito con exit ≠ 0 o non ha prodotto testo utile.
 */
export async function runAgentText(
  runner: AgentRunner,
  opts: RunAgentTextOptions,
): Promise<string | null> {
  return textFromRun(await runAgentTextRaw(runner, opts));
}

/**
 * Come {@link runAgentText}, ma restituisce il risultato GREZZO del run (output
 * anche su exit ≠ 0). Serve a chi deve riconoscere il limite del provider
 * (`limitTextOfRun`, providers/select.ts): `runAgentText` scarta l'output di un
 * exit ≠ 0, e con lui il testo del limite e la sua ora di reset.
 */
export async function runAgentTextRaw(
  runner: AgentRunner,
  opts: RunAgentTextOptions,
): Promise<AgentRunResult> {
  const ownTmpDir = opts.cwd === undefined ? await mkdtemp(join(tmpdir(), "stubwise-agent-text-")) : null;
  const cwd = opts.cwd ?? ownTmpDir!;
  try {
    return await runner.run({
      cwd,
      prompt: opts.prompt,
      usage: opts.usage,
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
      permissionMode: opts.permissionMode ?? "plan",
      builtinTools: opts.builtinTools ?? NATIVE_TOOLS.text,
      maxTurns: opts.maxTurns ?? DEFAULT_MAX_TURNS,
      timeoutMs: opts.timeoutMs,
      ...(opts.session !== undefined ? { session: opts.session } : {}),
    });
  } finally {
    if (ownTmpDir) await rm(ownTmpDir, { recursive: true, force: true });
  }
}

/**
 * Testo utile da un risultato di run: l'output trimmato se exit 0 e non vuoto,
 * altrimenti null. Estratto perché chi fa il run per conto proprio (con opzioni
 * che `runAgentText` non copre) possa comunque condividere la regola.
 */
export function textFromRun(result: AgentRunResult): string | null {
  if (result.exitCode !== 0) return null;
  const out = result.output.trim();
  return out.length > 0 ? out : null;
}

/**
 * Output grezzo di un run, o eccezione se exit ≠ 0. È la variante FATALE di
 * `textFromRun`, usata dai job che devono andare in retry invece di degradare
 * (intake e stima del backlog). `label` finisce nel messaggio d'errore e
 * identifica la fase (es. "intake (merge)").
 */
export function outputOrThrow(result: Pick<AgentRunResult, "output" | "exitCode">, label: string): string {
  if (result.exitCode !== 0) {
    throw new Error(`${label}: agente uscito con exit ${result.exitCode}`);
  }
  return result.output;
}

/**
 * Estrae e parsa l'oggetto JSON dall'output dell'agente, in modo DIFENSIVO:
 * tollera un fence ```json … ``` e un pre/postambolo attorno all'oggetto (fetta
 * tra la prima `{` e l'ultima `}`), poi valida contro `schema`. Null se non
 * parsabile o non conforme.
 */
export function parseAgentJson<T>(schema: z.ZodType<T>, raw: string): T | null {
  let text = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1]!.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  const result = schema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * PERCHÉ un output non è passato da {@link parseAgentJson}, SENZA il suo testo
 * (revisione dopo la #164, 30 nov 2026): l'output di un run che legge una mail
 * ne cita il contenuto, e i log non sono un posto per il contenuto della posta.
 * Dice solo la FORMA: se era JSON (intero, in un recinto, dentro altro testo, o
 * niente), la lunghezza, e per ogni problema dello schema il percorso, il
 * codice e i valori attesi — che vengono dallo SCHEMA, mai dall'output. Una
 * chiave del percorso che non ha la faccia di un nome di campo (una chiave
 * scelta dal modello) diventa `?`, e le chiavi in più si contano soltanto.
 */
export function diagnoseAgentJson(schema: z.ZodType<unknown>, raw: string): string {
  let text = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1]!.trim();
  let shape: string;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
    shape = fence ? "json in un recinto" : "json";
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    try {
      if (start === -1 || end <= start) throw new Error("no object");
      parsed = JSON.parse(text.slice(start, end + 1));
      shape = "json dentro altro testo";
    } catch {
      return `non è json (lunghezza ${raw.length})`;
    }
  }
  const result = schema.safeParse(parsed);
  if (result.success) return `${shape} valido (lunghezza ${raw.length})`;
  const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
  const issues = result.error.issues.slice(0, 10).map((issue) => {
    const path = issue.path.map((p) => (typeof p === "number" ? String(p) : typeof p === "string" && FIELD.test(p) ? p : "?")).join(".") || "(radice)";
    const details: string[] = [issue.code];
    const extra = issue as { expected?: unknown; values?: unknown; keys?: unknown };
    if (typeof extra.expected === "string") details.push(`atteso ${extra.expected}`);
    if (Array.isArray(extra.values)) details.push(`valori ${extra.values.map((v) => JSON.stringify(v)).join("|")}`);
    if (Array.isArray(extra.keys)) details.push(`${extra.keys.length} chiavi in più`);
    return `${path}: ${details.join(", ")}`;
  });
  const more = result.error.issues.length > 10 ? ` (+${result.error.issues.length - 10})` : "";
  return `${shape} fuori schema (lunghezza ${raw.length}): ${issues.join("; ")}${more}`;
}

/**
 * Tronca `text` a `maxChars` caratteri **senza spezzare una riga a metà** e
 * appende `marker` quando qualcosa è stato tolto. La prima riga è sempre
 * tenuta, anche se da sola supera il tetto: meglio un input parziale e
 * dichiarato che un prompt senza contenuto.
 */
export function capText(text: string, maxChars: number, marker: string): string {
  if (text.length <= maxChars) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (kept.length > 0 && used + line.length + 1 > maxChars) break;
    kept.push(line);
    used += line.length + 1; // +1 per il "\n" del join
  }
  if (kept.length === lines.length) return text;
  return `${kept.join("\n")}\n\n${marker}`;
}
