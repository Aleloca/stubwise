import { isSafeWebUrl } from "@stubwise/shared";
import { Fragment, type ReactNode } from "react";

// Markdown in sola lettura per descrizioni, commenti e i messaggi di Claude:
// il sottoinsieme che si scrive davvero (paragrafi, titoletti, elenchi,
// grassetto, corsivo, codice in linea, link) più blocchi di codice e
// tabelle, che servono al flusso di Claude. Costruisce elementi React, mai
// HTML grezzo: un testo dell'utente non può iniettare markup.
//
// Un blocco di codice o una tabella larghi scorrono in orizzontale DENTRO
// il blocco (che prende il fuoco e si può scorrere da tastiera): la pagina
// non si allarga mai.

type Block =
  | { kind: "p"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "table"; header: string[]; rows: string[][] };

const UL = /^\s*[-*]\s+(.*)$/;
const OL = /^\s*\d+[.)]\s+(.*)$/;
const H = /^(#{1,6})\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/**
 * I blocchi del testo. `streaming`: il testo sta ancora arrivando, e la sua
 * ultima riga può essere a metà — una tabella si mostra solo quando la sua
 * prima riga del corpo è arrivata intera (prima resta testo, e il cursore
 * segue il testo vero invece di stare sotto una testata vuota).
 */
function blocks(source: string, streaming = false): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "p", text: para.join("\n") });
    para = [];
  };
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      // Un blocco di codice: fino alla chiusura (o alla fine, mentre arriva).
      flush();
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !FENCE.test(lines[j]!)) body.push(lines[j++]!);
      out.push({ kind: "code", lang: fence[1] ?? "", text: body.join("\n") });
      i = j;
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      // Mentre arriva, l'ultima riga può essere a metà: non entra nella tabella.
      const complete = streaming ? lines.length - 1 : lines.length;
      const rows: string[][] = [];
      let j = i + 2;
      while (j < complete && TABLE_ROW.test(lines[j]!)) rows.push(cells(lines[j++]!));
      if (!streaming || rows.length > 0) {
        flush();
        out.push({ kind: "table", header: cells(line), rows });
        i = j - 1;
        continue;
      }
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      const body = [quote[1]!];
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1]!)) {
        body.push(QUOTE.exec(lines[++i]!)![1]!);
      }
      out.push({ kind: "quote", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = H.exec(line);
    const ul = UL.exec(line);
    const ol = OL.exec(line);
    if (h) {
      flush();
      out.push({ kind: "h", level: h[1]!.length, text: h[2]! });
    } else if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      const item = (ul ?? ol)![1]!;
      const last = out.at(-1);
      if (last && last.kind === kind) last.items.push(item);
      else out.push({ kind, items: [item] });
    } else {
      para.push(line);
    }
  }
  flush();
  return out;
}

const INLINE =
  /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;

/**
 * Un link del testo si apre solo con http(s): la regola di sicurezza sta in
 * UN posto (`isSafeWebUrl` di `@stubwise/shared`, area 11 F1); un `mailto:`
 * o uno schema qualsiasi resta testo.
 */
function safeHref(href: string): string | null {
  return isSafeWebUrl(href) ? href : null;
}

/** Cambia il testo semplice di un messaggio (es. i codici citati che diventano link). */
export type TextDecorator = (text: string, key: string) => ReactNode;

/**
 * Rende un link `[etichetta](indirizzo)` che il Markdown da solo non apre
 * (un indirizzo interno `#/…`); `undefined` lascia la resa di sempre.
 */
export type LinkRenderer = (href: string, label: ReactNode, key: string) => ReactNode | undefined;

/**
 * Rende un elenco puntato in un'altra forma (le righe di catalogo delle
 * risposte di Claude, area 10b); `undefined` lascia l'elenco di sempre.
 * `render` è la resa in linea di un pezzo di testo, coi suoi link e codici.
 */
export type ListRenderer = (
  items: readonly string[],
  key: string,
  render: (text: string, key: string) => ReactNode,
) => ReactNode | undefined;

/**
 * Un percorso (`src/import/match.ts`) che può andare a capo dopo ogni «/»,
 * nel monospace di sistema del flusso, con il percorso intero al passaggio.
 */
export function BreakablePath({ path, className = "" }: { path: string; className?: string }) {
  const parts = path.split("/");
  return (
    <span title={path} className={`font-code ${className}`}>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </Fragment>
      ))}
    </span>
  );
}

const PATH = /^[\w.@-]+(\/[\w.@-]+)+\/?$/;

/**
 * Gli escape di CommonMark (sviluppo prodotti, fetta 4b, review C1): un `\`
 * davanti a un carattere di punteggiatura ASCII lo rende LETTERALE — niente
 * corsivo da `\*foo\*`, nessun link da `\[a\](b)`, e il backslash non si vede.
 * Il testo non fidato del commento di Claude (`plainUntrusted`) arriva così. Il
 * carattere si protegge (un segnaposto che le espressioni non riconoscono)
 * prima di cercare la sintassi, e torna carattere quando si scrive il testo.
 * DENTRO il codice in linea gli escape non valgono (CommonMark): lì il
 * segnaposto torna `\` più il carattere, com'era scritto (verifica della review, C1).
 */
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const PROTECTED = /\uE000([0-9a-f]+)\uE001/g;
const protect = (text: string) => text.replace(ESCAPED, (_, c: string) => `\uE000${c.charCodeAt(0).toString(16)}\uE001`);
const restore = (text: string) => text.replace(PROTECTED, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
const restoreRaw = (text: string) => text.replace(PROTECTED, (_, h: string) => `\\${String.fromCharCode(parseInt(h, 16))}`);

function inline(
  text: string,
  key: string,
  decorate?: TextDecorator,
  link?: LinkRenderer,
): ReactNode[] {
  const parts = protect(text).split(INLINE);
  return parts.map((part, i) => {
    const k = `${key}-${i}`;
    if (!part) return null;
    if (/^(\*\*|__).+\1$/.test(part)) {
      return (
        <strong key={k} className="font-semibold text-ink">
          {inline(part.slice(2, -2), k, decorate, link)}
        </strong>
      );
    }
    if (/^`.+`$/.test(part)) {
      const body = restoreRaw(part.slice(1, -1));
      // Un percorso nel flusso: monospace di sistema, a capo dopo ogni «/».
      if (decorate && PATH.test(body)) {
        return (
          <code key={k} className="rounded-[4px] bg-ink/8 px-1 py-px">
            <BreakablePath path={body} />
          </code>
        );
      }
      // Codice in linea: nessun monospace nel prodotto, un fondo tenue lo distingue.
      return (
        <code key={k} className="rounded-[4px] bg-ink/8 px-1 py-px font-sans text-[0.95em]">
          {body}
        </code>
      );
    }
    const anchor = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (anchor) {
      // Un indirizzo interno (`#/…`) lo rende chi sa dove porta (il flusso
      // di Claude): l'etichetta, col suo grassetto, senza i codici decorati.
      const custom = link?.(restore(anchor[2]!), inline(anchor[1]!, k), k);
      if (custom !== undefined) return <Fragment key={k}>{custom}</Fragment>;
      const href = safeHref(restore(anchor[2]!));
      return href ? (
        <a
          key={k}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-ink underline decoration-ink/40 hover:decoration-ink"
        >
          {restore(anchor[1]!)}
        </a>
      ) : (
        restore(anchor[1]!)
      );
    }
    if (/^([*_]).+\1$/.test(part)) {
      return <em key={k}>{inline(part.slice(1, -1), k, decorate, link)}</em>;
    }
    return decorate ? <Fragment key={k}>{decorate(restore(part), k)}</Fragment> : restore(part);
  });
}

/**
 * Un testo markdown, nel corpo del pannello o nel flusso di Claude (14 px).
 * `decorate` cambia il testo semplice (fuori da codice e link): il flusso lo
 * usa per rendere apribili i codici citati.
 */
export function Markdown({
  source,
  className = "",
  decorate,
  link,
  codeLabel = "Code",
  tableLabel = "Table",
  trailing,
  documentHeadings = false,
  list: renderList,
}: {
  source: string;
  className?: string;
  decorate?: TextDecorator;
  /** I link che il chiamante sa rendere (gli indirizzi interni delle righe D di Claude). */
  link?: LinkRenderer;
  /** Il nome accessibile di un blocco di codice (che si scorre da tastiera). */
  codeLabel?: string;
  /** Il nome accessibile del contenitore di una tabella (che si scorre da tastiera). */
  tableLabel?: string;
  /** In coda all'ultimo blocco di testo (il cursore di un messaggio che arriva). */
  trailing?: ReactNode;
  /**
   * Un documento con il suo h1 sopra (una pagina dei Docs): i titoli del
   * testo diventano titoli veri, da h2 in giù (`#`/`##` → h2, il resto h3).
   */
  documentHeadings?: boolean;
  /** Un elenco puntato in un'altra forma, se il chiamante la riconosce. */
  list?: ListRenderer;
}) {
  // Con il cursore il testo sta arrivando: le tabelle aspettano la prima riga intera.
  const list = blocks(source, trailing !== undefined && trailing !== null);
  const last = list.length - 1;
  const tail = (i: number) => (i === last ? trailing : null);
  // Dopo un blocco di codice o una tabella (o senza testo) il cursore va a capo.
  const trailingAlone = last < 0 || list[last]!.kind === "code" || list[last]!.kind === "table";
  return (
    <div
      className={`flex min-w-0 flex-col gap-2 text-md text-ink [overflow-wrap:anywhere] ${className}`}
    >
      {list.map((block, i) => {
        const key = String(i);
        switch (block.kind) {
          case "h":
            if (documentHeadings) {
              const Heading = block.level <= 2 ? "h2" : "h3";
              return (
                <Heading
                  key={key}
                  className={
                    Heading === "h2"
                      ? "pt-4 text-xl font-semibold text-ink"
                      : "pt-2 text-lg font-semibold text-ink"
                  }
                >
                  {inline(block.text, key, decorate, link)}
                  {tail(i)}
                </Heading>
              );
            }
            return (
              <p key={key} className="pt-1 font-semibold text-ink">
                {inline(block.text, key, decorate, link)}
                {tail(i)}
              </p>
            );
          case "quote":
            // Una citazione: rientrata, con il filo a sinistra (mai un bordo colorato).
            return (
              <blockquote
                key={key}
                className="border-l border-rule-strong pl-3 whitespace-pre-line text-ink-muted"
              >
                {inline(block.text, key, decorate, link)}
                {tail(i)}
              </blockquote>
            );
          case "ul":
          case "ol": {
            const custom =
              block.kind === "ul" && renderList
                ? renderList(block.items, key, (text, k) => inline(text, k, decorate, link))
                : undefined;
            if (custom !== undefined) {
              return (
                <Fragment key={key}>
                  {custom}
                  {tail(i)}
                </Fragment>
              );
            }
            const List = block.kind;
            return (
              <List
                key={key}
                className={`flex flex-col gap-1 pl-5 ${block.kind === "ul" ? "list-disc" : "list-decimal"} marker:text-ink-faint`}
              >
                {block.items.map((item, j) => (
                  <li key={j}>
                    {inline(item, `${key}-${j}`, decorate, link)}
                    {j === block.items.length - 1 && tail(i)}
                  </li>
                ))}
              </List>
            );
          }
          case "code":
            return (
              <pre
                key={key}
                data-code-block
                tabIndex={0}
                aria-label={block.lang ? `${codeLabel} · ${block.lang}` : codeLabel}
                className="font-code max-w-full min-w-0 overflow-x-auto rounded-md bg-ink/5 px-3 py-2.5 whitespace-pre text-ink [overflow-wrap:normal]"
              >
                <code className="font-code">{block.text}</code>
              </pre>
            );
          case "table":
            return (
              <div
                key={key}
                data-table-scroll
                role="region"
                aria-label={tableLabel}
                tabIndex={0}
                className="max-w-full min-w-0 overflow-x-auto"
              >
                <table className="num w-full border-collapse text-sm [overflow-wrap:normal]">
                  <thead>
                    <tr className="border-b border-rule-strong">
                      {block.header.map((cell, j) => (
                        <th
                          key={j}
                          scope="col"
                          className="px-2 py-1.5 text-left font-semibold whitespace-nowrap text-ink first:pl-0"
                        >
                          {inline(cell, `${key}-h${j}`, decorate, link)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r} className="border-b border-rule">
                        {block.header.map((_, j) => (
                          <td key={j} className="px-2 py-1.5 align-top text-ink first:pl-0">
                            {inline(row[j] ?? "", `${key}-${r}-${j}`, decorate, link)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return (
              <p key={key} className="whitespace-pre-line">
                {inline(block.text, key, decorate, link)}
                {tail(i)}
              </p>
            );
        }
      })}
      {trailingAlone && trailing}
    </div>
  );
}
