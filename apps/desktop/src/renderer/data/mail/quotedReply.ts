import { parseInertHtml } from "../../platform/trustedHtml";

/**
 * LA CITAZIONE DELLA MAIL A CUI SI RISPONDE (1° dic 2026, scelta del
 * maintainer): compressa e nascosta di default, come i «…» di Gmail. Funzioni
 * PURE, per il testo semplice e per l'HTML GIÀ SANIFICATO del lettore
 * (`sanitizeEmailHtml` toglie `class` e `id`: qui non ci sono `gmail_quote`,
 * `appendonsend` né `divRplyFwdMsg`; restano `<blockquote>`, `<hr>` e il
 * testo, ed è su quelli che si riconosce). La sanificazione non si tocca.
 *
 * Le regole:
 * - si comprime dal PRIMO marcatore in poi, riga d'attacco compresa
 *   («Il giorno … ha scritto:», «On … wrote:», l'intestazione «Da:/Inviato:»
 *   o «From:/Sent:» di Outlook col suo separatore, «Original Message», le
 *   righe «>», un `<blockquote>`);
 * - una mail che è SOLO citazione, o senza testo nuovo, non si comprime;
 * - un'inoltrata non si comprime: il contenuto inoltrato è il messaggio;
 * - le risposte inline del mittente dentro la citazione non si nascondono:
 *   in quel caso non si comprime niente.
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

/** «Il giorno … ha scritto:», «On … wrote:», «Le … a écrit :», «Am … schrieb …:», «El … escribió:». */
const ATTRIBUTION = /^(?:il giorno\b.*\bha scritto\s*:|on\b.*\bwrote\s*:|le\b.*\ba écrit\s*:|am\b.*\bschrieb\b.*:|el\b.*\bescribió\s*:)\s*$/i;
/** La prima riga di un'intestazione di Outlook. */
const HEADER_FROM = /^(?:\*?)(?:from|da|de|von)\s*:\s*\S/i;
/** La riga che la conferma, entro poche righe. */
const HEADER_SENT = /^(?:\*?)(?:sent|inviato|envoyé|gesendet|date|data)\s*:/i;
/** «-----Original Message-----» e le sue lingue. */
const ORIGINAL = /^-{2,}\s*(?:original message|messaggio originale|message d'origine|ursprüngliche nachricht)\s*-{2,}\s*$/i;
/** Il separatore che Outlook mette prima dell'intestazione. */
const SEPARATOR = /^_{10,}\s*$/;
/** Un'inoltrata: il contenuto è il messaggio. */
const FORWARD = /(?:forwarded message|messaggio inoltrato|begin forwarded message|message transféré|weitergeleitete nachricht)/i;

const isQuoteLine = (line: string) => /^\s*>/.test(line);

/** L'indice della prima riga che apre la citazione, o -1. */
function firstMarker(lines: readonly string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (ATTRIBUTION.test(line)) return i;
    // «On … <x@y>» e «wrote:» su due righe.
    if (i + 1 < lines.length && ATTRIBUTION.test(`${line} ${lines[i + 1]!.trim()}`)) return i;
    if (ORIGINAL.test(line)) return i;
    if (HEADER_FROM.test(line) && lines.slice(i + 1, i + 5).some((l) => HEADER_SENT.test(l.trim()))) {
      return i > 0 && SEPARATOR.test(lines[i - 1]!.trim()) ? i - 1 : i;
    }
    if (isQuoteLine(lines[i]!)) return i;
  }
  return -1;
}

/**
 * Dopo la prima riga «>» c'è testo proprio non vuoto: risposte inline, o una
 * risposta scritta SOTTO la citazione (bottom-posting). Anche una firma conta:
 * nel dubbio non si comprime (revisione della #180).
 */
function hasOwnTextAfterQuote(lines: readonly string[]): boolean {
  const first = lines.findIndex(isQuoteLine);
  return first !== -1 && lines.slice(first + 1).some((l) => !isQuoteLine(l) && l.trim() !== "");
}

export function splitQuotedText(text: string): QuotedText {
  const lines = text.split("\n");
  const at = firstMarker(lines);
  if (at === -1) return { text, quoted: null };
  const before = lines.slice(0, at).join("\n").replace(/\s+$/, "");
  const after = lines.slice(at);
  // Un'inoltrata prima della citazione: il contenuto inoltrato è il messaggio.
  if (FORWARD.test(lines.slice(0, at + 1).join("\n"))) return { text, quoted: null };
  if (before.trim() === "" || hasOwnTextAfterQuote(after)) return { text, quoted: null };
  return { text: before, quoted: after.join("\n") };
}

// --- HTML ---------------------------------------------------------------------

const BLOCK = new Set(["P", "DIV", "LI", "TR", "TABLE", "BLOCKQUOTE", "PRE", "H1", "H2", "H3", "H4", "H5", "H6", "HR"]);

/**
 * Il testo di un elemento, con un a capo per ogni `<br>` e attorno agli
 * elementi di blocco (`textContent` li incolla: «Jane DoeSent:»), poi spazi
 * compattati.
 */
function textOf(el: Element): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === 3) out += node.textContent ?? "";
    else if (node.nodeType === 1) {
      const tag = (node as Element).tagName;
      if (tag === "BR") out += "\n";
      if (BLOCK.has(tag)) out += "\n";
      for (const child of Array.from(node.childNodes)) walk(child);
      if (BLOCK.has(tag)) out += "\n";
    }
  };
  walk(el);
  return out.replace(/\s+/g, " ").trim();
}

/** Un elemento la cui intestazione è «Da: … Inviato:» (Outlook), con il testo dentro. */
function isHeaderBlock(el: Element): boolean {
  const text = textOf(el);
  if (text.length > 1200) return false;
  return /^(?:from|da|de|von)\s*:/i.test(text) && /\b(?:sent|inviato|envoyé|gesendet|date|data)\s*:/i.test(text.slice(0, 600));
}

/** Il primo elemento, in ordine di documento, che apre la citazione. */
function firstHtmlMarker(body: HTMLElement): Element | null {
  for (const el of body.querySelectorAll("*")) {
    if (el.tagName === "BLOCKQUOTE") return el;
    const text = textOf(el);
    if (text === "") continue;
    // L'elemento più piccolo che è SOLO la riga d'attacco (il genitore ha anche la citazione).
    if (ATTRIBUTION.test(text) && !el.querySelector("blockquote")) return el;
    if (ORIGINAL.test(text)) return el;
    if (isHeaderBlock(el) && !Array.from(el.children).some(isHeaderBlock)) {
      // Si risale al blocco che contiene SOLO l'intestazione (il `<font>` di
      // Outlook sta in un `<div>`): è lì accanto che c'è il separatore.
      let block: Element = el;
      while (block.parentElement && block.parentElement !== body && textOf(block.parentElement) === textOf(block)) block = block.parentElement;
      // Il separatore di Outlook (`<hr>`) subito prima, se c'è, entra nella citazione.
      let prev = block.previousElementSibling;
      while (prev && prev.tagName !== "HR" && textOf(prev) === "" && !prev.querySelector("img")) prev = prev.previousElementSibling;
      return prev?.tagName === "HR" ? prev : block;
    }
  }
  return null;
}

/** Il testo di un nodo fuori dalle citazioni (quello che c'è dentro un `<blockquote>` non conta). */
function ownText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (node.nodeType !== 1 || (node as Element).tagName === "BLOCKQUOTE") return "";
  let out = "";
  for (const child of Array.from(node.childNodes)) out += ownText(child);
  return out;
}

/**
 * Dopo il primo `<blockquote>` c'è testo proprio fuori dalle citazioni:
 * risposte inline, o una risposta scritta sotto (bottom-posting). Nel dubbio
 * non si comprime (revisione della #180).
 */
function hasOwnTextAfterHtmlQuote(body: HTMLElement): boolean {
  const first = body.querySelector("blockquote");
  if (!first) return false;
  for (let cur: Node = first; cur !== body && cur.parentNode; cur = cur.parentNode) {
    for (let n = cur.nextSibling; n; n = n.nextSibling) if (ownText(n).trim() !== "") return true;
  }
  return false;
}

/**
 * Taglia il messaggio dal marcatore alla fine: il marcatore e tutto ciò che lo
 * segue, a ogni livello fino a `body`, passano in un contenitore nuovo (gli
 * antenati del marcatore si duplicano vuoti, la parte prima resta dov'è). A
 * mano e non con `Range.extractContents`, che happy-dom non implementa.
 */
function cutFrom(marker: Element, body: HTMLElement): HTMLElement {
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
  // Un documento INERTE dalla politica Trusted Types (`platform/trustedHtml.tsx`): i suoi nodi non escono da qui.
  const doc = parseInertHtml(`<!doctype html><body>${html}</body>`);
  const body = doc.body;
  const marker = firstHtmlMarker(body);
  if (!marker) return { html, quoted: null };
  if (FORWARD.test(textOf(marker)) || hasOwnTextAfterHtmlQuote(body)) return { html, quoted: null };
  const holder = cutFrom(marker, body);
  // Un'inoltrata prima della citazione: il contenuto inoltrato è il messaggio.
  if (FORWARD.test(body.textContent ?? "")) return { html, quoted: null };
  if ((body.textContent ?? "").trim() === "" && !body.querySelector("img")) return { html, quoted: null };
  // Gli antenati rimasti vuoti dopo il taglio (un <div> che conteneva solo la citazione) vanno via.
  for (const el of Array.from(body.querySelectorAll("*")).reverse()) {
    if (el.childNodes.length === 0 && !["BR", "IMG", "HR"].includes(el.tagName)) el.remove();
  }
  while (body.lastChild && (body.lastChild.nodeName === "BR" || (body.lastChild.nodeType === 3 && (body.lastChild.textContent ?? "").trim() === ""))) {
    body.lastChild.remove();
  }
  return { html: body.innerHTML, quoted: unwrap(holder).innerHTML };
}

/** Toglie i contenitori duplicati che non hanno altro che la citazione. */
function unwrap(holder: HTMLElement): HTMLElement {
  let node: HTMLElement = holder;
  while (
    node.childNodes.length === 1 &&
    node.firstElementChild?.tagName === "DIV" &&
    node.firstElementChild.attributes.length === 0
  ) {
    node = node.firstElementChild as HTMLElement;
  }
  return node;
}
