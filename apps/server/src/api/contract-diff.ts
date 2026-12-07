import { addMonthsUtc } from "./deprecation.js";
import type { OpenApiDoc } from "./public-openapi.js";

/**
 * Il DIFF del contratto dell'API pubblica (fetta 2 di «API pubbliche», 7 dic
 * 2026; invariante `docs/invariants/public-api.md`). Modulo PURO: due spec
 * pubbliche dentro, l'elenco dei cambi fuori. La regola: solo cambi additivi;
 * si rompe solo ciò che nella spec di PRIMA porta un `x-sunset` (sul nodo o su
 * un antenato) già passato. Limiti dichiarati: un'unione (`anyOf`/`oneOf`) si
 * confronta sui rami INSIEME (proprietà, tipi e valori di tutti i rami); un
 * nodo `x-stubwise-opaque` non si apre.
 */

export type ChangeKind = "added" | "deprecated" | "removed" | "now_required" | "no_longer_required" | "type_changed";

export interface ContractChange {
  kind: ChangeKind;
  breaking: boolean;
  /** `GET /api/tasks/{}`, `… param:query:projectIds`, `… request:priority`, `… 200:items[].client.id`, `… 200:items[].status=enum:"done"`. */
  where: string;
  /** Rottura: il sunset del marcatore nella spec di PRIMA; deprecazione nuova: quello nuovo. */
  sunset?: string;
}

export interface ChangelogEntry {
  date: string;
  changes: { kind: ChangeKind; where: string; sunset?: string }[];
  note?: string;
}

type Json = Record<string, unknown>;
type Side = "request" | "response";

const METHODS = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];
const isObj = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const sunsetOf = (v: unknown): string | undefined => (isObj(v) && typeof v["x-sunset"] === "string" ? v["x-sunset"] : undefined);

/** Un nodo appiattito di uno schema: tipi, valori, obbligatorietà, marcatori. */
interface Node {
  types: Set<string>;
  values: Set<string>;
  /** I valori deprecati (`x-deprecated-values`), col loro sunset. */
  deprecatedValues: Map<string, string>;
  required: boolean;
  /** Il proprio `x-sunset`. */
  ownSunset?: string;
  /** Il sunset in vigore: il proprio o quello dell'antenato più vicino. */
  sunset?: string;
  /** `x-becomes-required`: il sunset da cui diventa obbligatorio. */
  becomesRequired?: string;
  opaque: boolean;
}

function typesOf(schema: Json): string[] {
  const t = schema.type;
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === "string");
  if (typeof t === "string") return [t];
  return [];
}

/** I rami di un'unione (anche annidata), più lo schema stesso. */
function branches(schema: Json): Json[] {
  const out: Json[] = [schema];
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const list = schema[key];
    if (Array.isArray(list)) for (const b of list) if (isObj(b)) out.push(...branches(b));
  }
  return out;
}

/** Appiattisce uno schema in `path → Node` (`""` è la radice, `a.b`, `a[]`). */
function flatten(schema: unknown, path: string, required: boolean, inherited: string | undefined, out: Map<string, Node>): void {
  if (!isObj(schema)) return;
  const all = branches(schema);
  const own = all.map(sunsetOf).find((s) => s !== undefined);
  const sunset = own ?? inherited;
  const node: Node = { types: new Set(), values: new Set(), deprecatedValues: new Map(), required, sunset, opaque: false, ...(own ? { ownSunset: own } : {}) };
  const properties = new Map<string, unknown>();
  const requiredProps = new Set<string>();
  const items: unknown[] = [];
  for (const b of all) {
    for (const t of typesOf(b)) node.types.add(t);
    if (Array.isArray(b.enum)) for (const v of b.enum) node.values.add(JSON.stringify(v));
    if ("const" in b) node.values.add(JSON.stringify(b.const));
    if (b["x-stubwise-opaque"] !== undefined) node.opaque = true;
    if (b["x-becomes-required"] === true && typeof b["x-sunset"] === "string") node.becomesRequired = b["x-sunset"];
    const dv = b["x-deprecated-values"];
    if (isObj(dv)) for (const [k, v] of Object.entries(dv)) if (isObj(v) && typeof v.sunset === "string") node.deprecatedValues.set(JSON.stringify(k), v.sunset);
    if (isObj(b.properties)) for (const [k, v] of Object.entries(b.properties)) if (!properties.has(k)) properties.set(k, v);
    if (Array.isArray(b.required)) for (const r of b.required) if (typeof r === "string") requiredProps.add(r);
    if (b.items !== undefined) items.push(b.items);
  }
  out.set(path, node);
  if (node.opaque) return;
  for (const [k, v] of properties) flatten(v, path === "" ? k : `${path}.${k}`, requiredProps.has(k), sunset, out);
  for (const it of items) flatten(it, `${path}[]`, true, sunset, out);
}

const label = (path: string) => (path === "" ? "$" : path);
const isUnder = (path: string, parent: string) => parent === "" ? path !== "" : path.startsWith(`${parent}.`) || path.startsWith(`${parent}[]`);

/** Confronta due schemi appiattiti; `loc` è il prefisso del `where` (`GET /x request:`, `GET /x 200:`). */
function diffSchemas(before: unknown, after: unknown, side: Side, loc: string, opSunset: string | undefined, out: ContractChange[]): void {
  const a = new Map<string, Node>();
  const b = new Map<string, Node>();
  flatten(before, "", true, opSunset, a);
  flatten(after, "", true, undefined, b);
  const skip: string[] = [];
  const skipped = (p: string) => skip.some((s) => isUnder(p, s));
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  for (const path of paths) {
    if (skipped(path)) continue;
    const old = a.get(path);
    const now = b.get(path);
    const where = `${loc}${label(path)}`;
    if (old && !now) {
      // Tolto (in richiesta o in risposta): rompe, salvo un sunset passato. Non i suoi figli.
      out.push({ kind: "removed", breaking: true, where, ...(old.sunset ? { sunset: old.sunset } : {}) });
      skip.push(path);
      continue;
    }
    if (!old && now) {
      if (side === "request" && now.required) out.push({ kind: "now_required", breaking: true, where });
      else out.push({ kind: "added", breaking: false, where });
      skip.push(path);
      continue;
    }
    if (!old || !now) continue;
    if (now.ownSunset && !old.ownSunset) out.push({ kind: "deprecated", breaking: false, where, sunset: now.ownSunset });
    if (side === "request") {
      if (!old.required && now.required) out.push({ kind: "now_required", breaking: true, where, ...((old.becomesRequired ?? old.sunset) ? { sunset: old.becomesRequired ?? old.sunset } : {}) });
      if (old.required && !now.required) out.push({ kind: "no_longer_required", breaking: false, where });
    } else {
      if (old.required && !now.required) out.push({ kind: "no_longer_required", breaking: true, where, ...(old.sunset ? { sunset: old.sunset } : {}) });
    }
    if (!old.opaque && !now.opaque && old.types.size > 0 && now.types.size > 0) {
      const oldIn = [...old.types].every((t) => now.types.has(t));
      const newIn = [...now.types].every((t) => old.types.has(t));
      if (!oldIn || !newIn) {
        // Richiesta: rompe se il nuovo insieme non contiene il vecchio. Risposta: se il nuovo non sta nel vecchio.
        const breaking = side === "request" ? !oldIn : !newIn;
        out.push({ kind: "type_changed", breaking, where, ...(breaking && old.sunset ? { sunset: old.sunset } : {}) });
      }
    }
    // I valori di un enum (o di un const): tolti rompono, aggiunti no; un valore deprecato nuovo è `deprecated`.
    if (old.values.size > 0 || now.values.size > 0) {
      for (const v of [...old.values].sort()) {
        if (now.values.has(v)) continue;
        const s = old.deprecatedValues.get(v) ?? old.sunset;
        out.push({ kind: "removed", breaking: true, where: `${where}=enum:${v}`, ...(s ? { sunset: s } : {}) });
      }
      if (old.values.size > 0) for (const v of [...now.values].sort()) if (!old.values.has(v)) out.push({ kind: "added", breaking: false, where: `${where}=enum:${v}` });
    }
    for (const [v, s] of [...now.deprecatedValues].sort()) if (!old.deprecatedValues.has(v)) out.push({ kind: "deprecated", breaking: false, where: `${where}=enum:${v}`, sunset: s });
  }
}

type Operation = Json & { parameters?: unknown[]; requestBody?: Json; responses?: Record<string, Json> };

/** Le operazioni per identità: metodo e percorso coi parametri anonimi (`/api/tasks/{}`). */
function operations(doc: OpenApiDoc): Map<string, Operation> {
  const out = new Map<string, Operation>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    const anon = path.replace(/\{[^}]+\}/g, "{}");
    for (const method of METHODS) {
      const op = (item as Json)[method];
      if (isObj(op)) out.set(`${method.toUpperCase()} ${anon}`, op as Operation);
    }
  }
  return out;
}

/** I parametri per identità: `query:nome`; quelli di percorso per posizione (rinominarli non cambia niente). */
function parameters(op: Operation): Map<string, Json> {
  const out = new Map<string, Json>();
  let pathIndex = 0;
  for (const p of op.parameters ?? []) {
    if (!isObj(p)) continue;
    const key = p.in === "path" ? `path:${pathIndex++}` : `${String(p.in)}:${String(p.name)}`;
    out.set(key, p);
  }
  return out;
}

const jsonSchemaOf = (content: unknown): unknown => (isObj(content) && isObj(content["application/json"]) ? (content["application/json"] as Json).schema : undefined);
const isSuccess = (status: string) => /^2\d\d$/.test(status);

/** I cambi fra due spec pubbliche, ordinati per `where`. Descrizioni, sommari, tag ed esempi non contano. */
export function diffContracts(before: OpenApiDoc, after: OpenApiDoc): ContractChange[] {
  const out: ContractChange[] = [];
  const a = operations(before);
  const b = operations(after);
  for (const id of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const old = a.get(id);
    const now = b.get(id);
    if (old && !now) {
      out.push({ kind: "removed", breaking: true, where: id, ...(sunsetOf(old) ? { sunset: sunsetOf(old)! } : {}) });
      continue;
    }
    if (!old && now) {
      out.push({ kind: "added", breaking: false, where: id });
      continue;
    }
    if (!old || !now) continue;
    const opSunset = sunsetOf(old);
    if (sunsetOf(now) && !opSunset) out.push({ kind: "deprecated", breaking: false, where: id, sunset: sunsetOf(now)! });
    // Parametri.
    const pa = parameters(old);
    const pb = parameters(now);
    for (const key of [...new Set([...pa.keys(), ...pb.keys()])].sort()) {
      const po = pa.get(key);
      const pn = pb.get(key);
      const where = `${id} param:${key}`;
      const pSunset = sunsetOf(po) ?? sunsetOf(po?.schema) ?? opSunset;
      if (po && !pn) {
        out.push({ kind: "removed", breaking: true, where, ...(pSunset ? { sunset: pSunset } : {}) });
        continue;
      }
      if (!po && pn) {
        out.push(pn.required === true ? { kind: "now_required", breaking: true, where } : { kind: "added", breaking: false, where });
        continue;
      }
      if (!po || !pn) continue;
      if (po.required !== true && pn.required === true) {
        const s = isObj(po.schema) && po.schema["x-becomes-required"] === true ? sunsetOf(po.schema) : po["x-becomes-required"] === true ? sunsetOf(po) : pSunset;
        out.push({ kind: "now_required", breaking: true, where, ...(s ? { sunset: s } : {}) });
      }
      if ((sunsetOf(pn) ?? sunsetOf(pn.schema)) && !(sunsetOf(po) ?? sunsetOf(po.schema))) out.push({ kind: "deprecated", breaking: false, where, sunset: (sunsetOf(pn) ?? sunsetOf(pn.schema))! });
      diffSchemas({ ...(isObj(po.schema) ? po.schema : {}), "x-sunset": undefined }, { ...(isObj(pn.schema) ? pn.schema : {}), "x-sunset": undefined }, "request", `${where}:`, pSunset, out);
    }
    // Corpo della richiesta.
    const ro = jsonSchemaOf(old.requestBody?.content);
    const rn = jsonSchemaOf(now.requestBody?.content);
    if (ro !== undefined || rn !== undefined) diffSchemas(ro ?? {}, rn ?? {}, "request", `${id} request:`, opSunset, out);
    // Risposte 2xx.
    const sa = Object.keys(old.responses ?? {}).filter(isSuccess);
    const sb = Object.keys(now.responses ?? {}).filter(isSuccess);
    for (const status of [...new Set([...sa, ...sb])].sort()) {
      const so = old.responses?.[status];
      const sn = now.responses?.[status];
      if (so && !sn) {
        out.push({ kind: "removed", breaking: true, where: `${id} ${status}`, ...(opSunset ? { sunset: opSunset } : {}) });
        continue;
      }
      if (!so && sn) {
        out.push({ kind: "added", breaking: false, where: `${id} ${status}` });
        continue;
      }
      const jo = jsonSchemaOf(so?.content);
      const jn = jsonSchemaOf(sn?.content);
      if (jo !== undefined || jn !== undefined) diffSchemas(jo ?? {}, jn ?? {}, "response", `${id} ${status}:`, opSunset, out);
    }
  }
  // Una sola voce per `where` (un nodo può essere sia deprecato sia cambiato: restano entrambi, in ordine stabile).
  return out
    .filter((c, i) => out.findIndex((d) => d.where === c.where && d.kind === c.kind) === i)
    .sort((x, y) => (x.where < y.where ? -1 : x.where > y.where ? 1 : x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
}

/** Le rotture non permesse: senza sunset, o con un sunset non ancora passato. */
export function breakingViolations(changes: ContractChange[], today: string): ContractChange[] {
  return changes.filter((c) => c.breaking && (c.sunset === undefined || c.sunset > today));
}

/** Le deprecazioni nuove con un sunset a meno di 3 mesi da OGGI (non da `since`: niente deprecazioni retrodatate). */
export function deprecationViolations(changes: ContractChange[], today: string): ContractChange[] {
  const min = addMonthsUtc(today, 3);
  return changes.filter((c) => c.kind === "deprecated" && (c.sunset === undefined || c.sunset < min));
}

/** La voce dell'elenco delle modifiche di oggi; null se non è cambiato niente. */
export function changelogEntry(changes: ContractChange[], today: string): ChangelogEntry | null {
  if (changes.length === 0) return null;
  return { date: today, changes: changes.map((c) => ({ kind: c.kind, where: c.where, ...(c.sunset ? { sunset: c.sunset } : {}) })) };
}

/** I `where` dei cambi che nessuna voce dell'elenco nomina. */
export function uncoveredChanges(entries: ChangelogEntry[], changes: ContractChange[]): string[] {
  const covered = new Set(entries.flatMap((e) => e.changes.map((c) => c.where)));
  return [...new Set(changes.map((c) => c.where).filter((w) => !covered.has(w)))].sort();
}
