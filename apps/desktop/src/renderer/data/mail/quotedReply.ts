import { parseInertHtml } from "../../platform/trustedHtml";

/**
 * LA CITAZIONE DELLA MAIL A CUI SI RISPONDE (1° dic 2026, scelta del
 * maintainer): compressa e nascosta di default, come i «…» di Gmail. Funzioni
 * PURE, per il testo semplice e per l'HTML GIÀ SANIFICATO del lettore
 * (`sanitizeEmailHtml` toglie `class` e `id`: qui non ci sono `gmail_quote`,
 * `appendonsend` né `divRplyFwdMsg`; restano `<blockquote>`, `<hr>` e il
 * testo, ed è su quelli che si riconosce). La sanificazione non si tocca, e
 * l'HTML si legge solo da un documento INERTE (`parseInertHtml`, Trusted
 * Types): i suoi nodi non escono da qui.
 *
 * Le regole (revisione della #180: in caso di dubbio NON si comprime):
 * - si comprime dal PRIMO marcatore in poi, riga d'attacco compresa
 *   («Il giorno … ha scritto:», «On … wrote:» con una data, un'ora o un
 *   indirizzo; l'intestazione «Da:/Inviato:»
 *   o «From:/Sent:» di Outlook col suo separatore; «Original Message»; le
 *   righe «>»; un `<blockquote>`);
 * - una mail che è SOLO citazione, o senza testo nuovo, non si comprime;
 * - un'inoltrata (la riga d'intestazione dell'inoltro) non si comprime: il
 *   contenuto inoltrato è il messaggio;
 * - dopo una citazione «>» o `<blockquote>` non deve esserci testo proprio
 *   (risposte inline, o una risposta scritta SOTTO la citazione): se c'è, non
 *   si comprime niente. Anche una firma conta come testo proprio;
 * - oltre {@link MAX_CHARS} caratteri non si comprime: il conto gira nel
 *   render, e l'HTML si legge in UN passaggio lineare.
 */

export interface QuotedText {
  /** Il testo nuovo (tutto il messaggio, se non c'è niente da comprimere). */
  text: string;
  /** La citazione, dal primo marcatore; null = niente da comprimere. */
  quoted: string | null;
}

export interface QuotedHtml {
  html: string;
  quoted: string | null;
}

/** Oltre questa lunghezza (testo o HTML) non si cerca niente: il messaggio resta intero. */
const MAX_CHARS = 256 * 1024;
/**
 * Oltre questa profondità di elementi annidati non si comprime, e soprattutto
 * non si SERIALIZZA niente: la fine di `splitQuotedHtml` rilegge `innerHTML`
 * del testo nuovo e della citazione, e il serializzatore (ricorsivo in
 * happy-dom; nei browser nativo) su un albero molto profondo può esaurire lo
 * stack. Una mail vera non arriva a qualche decina di livelli; il tetto di
 * {@link MAX_CHARS} limita comunque la profondità a qualche decina di migliaia.
 */
const MAX_DEPTH = 400;

/** «Il giorno … ha scritto:» e «Il 01/12/2026, 21:30 … ha scritto:» (con la data in cifre), «On … wrote:», «Le … a écrit :», «Am … schrieb …:», «El … escribió:». */
const ATTRIBUTION = /^(?:il\b.*\bha scritto\s*:|on\b.*\bwrote\s*:|le\b.*\ba écrit\s*:|am\b.*\bschrieb\b.*:|el\b.*\bescribió\s*:)\s*$/i;
/** La prima riga di un'intestazione di Outlook. */
const HEADER_FROM = /^\*?(?:from|da|de|von)\s*:\s*\S/i;
/** La riga che la conferma, entro poche righe. */
const HEADER_SENT = /^\*?(?:sent|inviato|envoyé|gesendet|date|data)\s*:/i;
/** «-----Original Message-----» e le sue lingue. */
const ORIGINAL = /^-{2,}\s*(?:original message|messaggio originale|message d'origine|ursprüngliche nachricht)\s*-{2,}$/i;
/** Il separatore che Outlook mette prima dell'intestazione. */
const SEPARATOR = /^_{10,}$/;
/**
 * La riga d'INTESTAZIONE di un'inoltrata («---------- Forwarded message
 * ---------», «Begin forwarded message:» e le altre lingue): solo quella, non
 * una frase qualunque che nomina un inoltro (revisione della #180).
 */
const FORWARD_LINE =
  /^(?:-{2,}\s*(?:forwarded message|messaggio inoltrato|message transféré|weitergeleitete nachricht|mensaje reenviado)\s*-{2,}|begin forwarded message\s*:?|inizio messaggio inoltrato\s*:?)$/i;

const isQuoteLine = (line: string) => /^\s*>/.test(line);
/**
 * La riga d'attacco nomina una data (un anno), un'ora o un indirizzo: «On
 * reflection, this is what I wrote:» non è un attacco (revisione della #180).
 */
const ATTRIBUTION_FACT = /\d{1,2}[:.]\d{2}|\b\d{4}\b|@/;
const isAttribution = (line: string) => ATTRIBUTION.test(line) && ATTRIBUTION_FACT.test(line);

type MarkerKind = "attribution" | "quote" | "header" | "original";

/** Quante righe, da `i`, formano una riga d'attacco (1, 2 o 3); 0 = nessuna. */
function attributionAt(lines: readonly string[], i: number): number {
  let joined = lines[i]!;
  for (let n = 1; n <= 3 && i + n <= lines.length; n++) {
    if (n > 1) joined = `${joined} ${lines[i + n - 1]!}`.replace(/\s+/g, " ");
    if (isAttribution(joined)) return n;
    // Una riga vuota interrompe l'attacco.
    if (i + n < lines.length && lines[i + n] === "") return 0;
  }
  return 0;
}

/**
 * Una riga normalizzata per il confronto: gli spazi (compresi quelli non
 * separabili che Gmail mette in «ha&nbsp;scritto» e quelli stretti di Apple
 * nell'ora) diventano uno spazio solo.
 */
const norm = (line: string) => line.replace(/\s+/g, " ").trim();

/** Il primo marcatore nelle righe (già senza spazi ai lati), o null. */
function firstMarker(lines: readonly string[], isQuote: (i: number) => boolean): { at: number; kind: MarkerKind } | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isQuote(i)) return { at: i, kind: "quote" };
    // La riga d'attacco, anche spezzata su due o tre righe (Gmail va a capo a
    // 78 colonne: «… Mario Rossi <» / «mario@x> ha» / «scritto:»).
    if (attributionAt(lines, i) > 0) return { at: i, kind: "attribution" };
    if (ORIGINAL.test(line)) return { at: i, kind: "original" };
    if (HEADER_FROM.test(line) && lines.slice(i + 1, i + 5).some((l) => HEADER_SENT.test(l))) {
      return { at: i > 0 && SEPARATOR.test(lines[i - 1]!) ? i - 1 : i, kind: "header" };
    }
  }
  return null;
}

/** La riga d'intestazione di un'inoltrata prima del marcatore (o sulla sua riga): il contenuto inoltrato è il messaggio. */
const forwardedBefore = (lines: readonly string[], at: number) => lines.slice(0, at + 1).some((l) => FORWARD_LINE.test(l));

/** Gli a capo di Gmail sono CRLF su ogni riga: si normalizzano prima di tutto. */
const lf = (text: string) => text.replace(/\r\n?/g, "\n");

export function splitQuotedText(input: string): QuotedText {
  if (input.length > MAX_CHARS) return { text: input, quoted: null };
  const text = lf(input);
  const raw = text.split("\n");
  const lines = raw.map(norm);
  const marker = firstMarker(lines, (i) => isQuoteLine(raw[i]!));
  if (!marker || forwardedBefore(lines, marker.at)) return { text, quoted: null };
  const before = raw.slice(0, marker.at).join("\n").replace(/\s+$/, "");
  if (before.trim() === "") return { text, quoted: null };
  // Dopo una citazione «>», testo proprio (inline o sotto la citazione): non si comprime.
  if (marker.kind === "quote" || marker.kind === "attribution") {
    const firstQuote = raw.findIndex((l, i) => i >= marker.at && isQuoteLine(l));
    if (firstQuote !== -1 && raw.slice(firstQuote + 1).some((l) => !isQuoteLine(l) && l.trim() !== "")) return { text, quoted: null };
  }
  return { text: before, quoted: raw.slice(marker.at).join("\n") };
}

// --- HTML ---------------------------------------------------------------------

/** Quanti passi ha fatto l'ultimo `scan` (entrate e uscite dei nodi): il test misura il lavoro, non l'orologio. */
let lastScanSteps = 0;

/** Solo per i test: il lavoro dell'ultima lettura dell'HTML, in passi. */
export function quotedScanWorkForTests(): number {
  return lastScanSteps;
}

const BLOCK = new Set(["P", "DIV", "LI", "TR", "TABLE", "BLOCKQUOTE", "PRE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "UL", "OL"]);

interface HtmlLine {
  text: string;
  /** Il primo nodo di testo della riga. */
  first: Node | null;
  /** Dentro un `<blockquote>`. */
  inQuote: boolean;
}

/**
 * UN attraversamento lineare del documento (revisione della #180: prima il
 * testo si ricalcolava per ogni elemento, in modo quadratico): le righe
 * (spezzate da `<br>` e dai blocchi), il primo `<blockquote>`, e per ogni
 * elemento la riga in cui comincia. Iterativo: una mail annidata in
 * profondità non consuma lo stack.
 */
function scan(body: HTMLElement) {
  const lines: HtmlLine[] = [];
  const startLine = new Map<Node, number>();
  let buffer = "";
  let first: Node | null = null;
  let depth = 0;
  let firstQuote: { el: Element; startLine: number; endLine: number } | null = null;
  let nesting = 0;
  let maxNesting = 0;
  const flush = () => {
    if (buffer.trim() !== "") lines.push({ text: buffer.replace(/\s+/g, " ").trim(), first, inQuote: depth > 0 });
    buffer = "";
    first = null;
  };
  const stack: { node: Node; leaving: boolean }[] = [];
  for (let n = body.lastChild; n; n = n.previousSibling) stack.push({ node: n, leaving: false });
  let steps = 0;
  while (stack.length > 0) {
    const { node, leaving } = stack.pop()!;
    steps++;
    if (node.nodeType === 3) {
      const value = node.textContent ?? "";
      if (value.trim() !== "" && !first) first = node;
      buffer += value;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const tag = (node as Element).tagName;
    if (leaving) {
      nesting--;
      if (BLOCK.has(tag)) flush();
      if (tag === "BLOCKQUOTE") {
        depth--;
        if (firstQuote && firstQuote.el === node) firstQuote.endLine = lines.length;
      }
      continue;
    }
    if (tag === "BR") {
      flush();
      continue;
    }
    if (BLOCK.has(tag)) flush();
    startLine.set(node, lines.length);
    nesting++;
    if (nesting > maxNesting) maxNesting = nesting;
    if (tag === "BLOCKQUOTE") {
      // Un blockquote senza testo non è una citazione: le firme di Gmail ne
      // hanno uno vuoto (solo `<br>`) prima del logo. Anche uno con SOLO
      // un'immagine non conta, ed è voluto.
      if (!firstQuote && (node.textContent ?? "").trim() !== "") {
        firstQuote = { el: node as Element, startLine: lines.length, endLine: -1 };
      }
      depth++;
    }
    stack.push({ node, leaving: true });
    for (let c = node.lastChild; c; c = c.previousSibling) stack.push({ node: c, leaving: false });
  }
  flush();
  lastScanSteps = steps;
  return { lines, startLine, firstQuote, maxNesting };
}

/** Il nodo da cui tagliare per la riga `at`: si risale finché l'antenato comincia proprio lì. */
function nodeOfLine(first: Node, at: number, body: HTMLElement, startLine: Map<Node, number>): Node {
  let node = first;
  while (node.parentNode && node.parentNode !== body && startLine.get(node.parentNode) === at) node = node.parentNode;
  return node;
}

/** Un nodo senza testo né immagini (il `<div id="appendonsend">` di Outlook, svuotato; gli a capo). */
function isBlank(n: Node): boolean {
  if (n.nodeType === 3) return (n.textContent ?? "").trim() === "";
  return n.nodeType === 1 && (n as Element).tagName !== "HR" && (n.textContent ?? "").trim() === "" && !(n as Element).querySelector("img");
}

/**
 * Taglia il messaggio dal marcatore alla fine: il marcatore e tutto ciò che lo
 * segue, a ogni livello fino a `body`, passano in un contenitore nuovo (gli
 * antenati del marcatore si duplicano vuoti, la parte prima resta dov'è). A
 * mano e non con `Range.extractContents`, che happy-dom non implementa.
 */
function cutFrom(marker: Node, body: HTMLElement): HTMLElement {
  const holder = body.ownerDocument.createElement("div");
  let current: Node = marker;
  let carried: Node | null = null;
  for (;;) {
    const up = current.parentNode!;
    const following: Node[] = [];
    for (let n = current.nextSibling; n; n = n.nextSibling) following.push(n);
    const moving = [carried ?? current, ...following];
    if (up === body) {
      for (const n of moving) holder.appendChild(n);
      return holder;
    }
    const clone = up.cloneNode(false);
    for (const n of moving) clone.appendChild(n);
    carried = clone;
    current = up;
  }
}

export function splitQuotedHtml(html: string): QuotedHtml {
  return analyzeHtml(html).result;
}

/**
 * Cosa l'HTML ha deciso: `cut` (compresso dalla riga `markerLine`, se è una
 * riga di testo riconoscibile), `keep` (c'è una citazione ma non si comprime:
 * risposta sotto o inline, inoltrata, troppo grande o profonda, niente testo
 * nuovo), `none` (nessuna citazione).
 */
interface HtmlVerdict {
  result: QuotedHtml;
  verdict: "cut" | "keep" | "none";
  markerLine: string | null;
}

function analyzeHtml(html: string): HtmlVerdict {
  const keep = (): HtmlVerdict => ({ result: { html, quoted: null }, verdict: "keep", markerLine: null });
  if (html.length > MAX_CHARS) return keep();
  // Un documento INERTE dalla politica Trusted Types (`platform/trustedHtml.tsx`).
  const body = parseInertHtml(`<!doctype html><body>${html}</body>`).body;
  const { lines, startLine, firstQuote, maxNesting } = scan(body);
  // Troppo profonda: niente compressione e niente serializzazione (vedi MAX_DEPTH).
  if (maxNesting > MAX_DEPTH) return keep();
  const texts = lines.map((l) => l.text);
  const lineMarker = firstMarker(texts, () => false);
  // Il primo fra il primo `<blockquote>` e il primo marcatore di testo.
  const quoteFirst = firstQuote !== null && (!lineMarker || firstQuote.startLine <= lineMarker.at);
  const at = quoteFirst ? firstQuote.startLine : lineMarker?.at;
  if (at === undefined) return { result: { html, quoted: null }, verdict: "none", markerLine: null };
  if (forwardedBefore(texts, Math.min(at, texts.length - 1))) return keep();
  const kind: MarkerKind = quoteFirst ? "quote" : lineMarker!.kind;
  // Dopo il primo `<blockquote>`, testo proprio fuori dalle citazioni: non si comprime.
  if ((kind === "quote" || kind === "attribution") && firstQuote && firstQuote.endLine !== -1) {
    if (lines.slice(firstQuote.endLine).some((l) => !l.inQuote)) return keep();
  }
  let marker: Node;
  if (quoteFirst) marker = firstQuote.el;
  else {
    const first = lines[lineMarker!.at]!.first;
    if (!first) return keep();
    marker = nodeOfLine(first, lineMarker!.at, body, startLine);
    if (kind === "header") {
      // Il separatore di Outlook (`<hr>`) subito prima, se c'è, entra nella citazione.
      let prev = marker.previousSibling;
      while (prev && isBlank(prev)) prev = prev.previousSibling;
      if (prev && prev.nodeType === 1 && (prev as Element).tagName === "HR") marker = prev;
    }
  }
  const holder = cutFrom(marker, body);
  if ((body.textContent ?? "").trim() === "" && !body.querySelector("img")) return keep();
  // Gli antenati rimasti vuoti dopo il taglio vanno via, e gli a capo in coda.
  for (const el of Array.from(body.querySelectorAll("*")).reverse()) {
    if (el.childNodes.length === 0 && !["BR", "IMG", "HR"].includes(el.tagName)) el.remove();
  }
  while (body.lastChild && (body.lastChild.nodeName === "BR" || (body.lastChild.nodeType === 3 && (body.lastChild.textContent ?? "").trim() === ""))) {
    body.lastChild.remove();
  }
  let quotedRoot: Element = holder;
  // Toglie i contenitori duplicati che non hanno altro che la citazione.
  while (quotedRoot.childNodes.length === 1 && quotedRoot.firstElementChild?.tagName === "DIV" && quotedRoot.firstElementChild.attributes.length === 0) {
    quotedRoot = quotedRoot.firstElementChild;
  }
  // La riga di testo da cui il testo semplice va tagliato: l'attacco (anche il
  // primo `<p>` dentro il blockquote, forma Apple/iOS) o l'intestazione.
  const markerAt = quoteFirst ? firstQuote.startLine : lineMarker!.at;
  const markerLine =
    quoteFirst && attributionAt(texts, markerAt) === 0 ? null : texts.slice(markerAt, markerAt + 3).join(" ");
  return { result: { html: body.innerHTML, quoted: quotedRoot.innerHTML }, verdict: "cut", markerLine };
}

/** La riga del testo semplice da cui comincia `markerLine` (gli spazi normalizzati, anche su più righe), o -1. */
function lineOf(raw: readonly string[], markerLine: string): number {
  const want = norm(markerLine).slice(0, 40);
  if (want.length < 10) return -1;
  for (let i = 0; i < raw.length; i++) {
    const joined = norm(raw.slice(i, i + 3).join(" "));
    if (norm(raw[i]!) !== "" && joined.startsWith(want)) return i;
  }
  return -1;
}

/**
 * Il messaggio intero (revisione dopo la #180, dicembre 2026): con l'HTML si
 * decide dall'HTML, dove c'è la struttura e il bottom-posting si vede dopo il
 * blockquote, e il testo semplice si taglia alla STESSA riga d'attacco. Se
 * l'HTML dice di non comprimere, il testo non si comprime. Il testo da solo
 * vale quando l'HTML manca, o non ha citazioni, o la sua riga non si ritrova.
 */
export function splitQuotedMessage(input: string, html: string | null): { text: QuotedText; html: QuotedHtml | null } {
  if (!html) return { text: splitQuotedText(input), html: null };
  const text = lf(input);
  const decided = analyzeHtml(html);
  if (decided.verdict === "keep") return { text: { text, quoted: null }, html: decided.result };
  if (decided.verdict === "cut" && decided.markerLine && text.length <= MAX_CHARS) {
    const raw = text.split("\n");
    const at = lineOf(raw, decided.markerLine);
    const before = at === -1 ? "" : raw.slice(0, at).join("\n").replace(/\s+$/, "");
    if (at !== -1 && before.trim() !== "") return { text: { text: before, quoted: raw.slice(at).join("\n") }, html: decided.result };
  }
  return { text: splitQuotedText(text), html: decided.result };
}
