import type { SupportWidget } from "../../data/types";

// Lo snippet e la guida d'installazione di un widget (shape support.md §6),
// nella forma del web (`apps/web/src/components/widgets-section.tsx`,
// `widget-install-guide.ts`). Nel prototipo l'istanza è finta e il DSN porta
// l'id del widget al posto della sua chiave: nessun indirizzo vero.

const ORIGIN = "https://stubwise.example.com";

/**
 * Nella build app (area 8, F3) il widget porta la sua chiave pubblica, lo
 * slug del suo progetto e l'indirizzo vero dell'istanza; il prototipo no
 * (l'istanza finta, l'id del widget e quello del progetto).
 */
type SnippetWidget = Pick<SupportWidget, "id" | "projectId"> & {
  key?: string;
  projectSlug?: string;
  snippetOrigin?: string;
};

const originOf = (w: SnippetWidget) => w.snippetOrigin ?? ORIGIN;

/**
 * Il DSN nella sola forma che il widget accetta (`parseWidgetDsn` di
 * `packages/widget/src/core/dsn.ts`): `https://KEY@host[/prefisso]/p/<slug>`,
 * con lo SLUG del progetto (le rotte pubbliche sono `/widget/:slug/…`) e la
 * chiave del widget come utente dell'URL. Il test lo fa parsare al widget vero.
 */
export function widgetDsn(w: SnippetWidget): string {
  const url = new URL(originOf(w));
  const prefix = url.pathname.replace(/\/+$/, "");
  const key = encodeURIComponent(w.key ?? w.id);
  const slug = encodeURIComponent(w.projectSlug ?? w.projectId);
  return `${url.protocol}//${key}@${url.host}${prefix}/p/${slug}`;
}

export function widgetSnippet(w: SnippetWidget): string {
  return [
    `<script src="${originOf(w)}/widget.js" defer></script>`,
    "<script>",
    '  window.addEventListener("stubwise:ready", function () {',
    "    Stubwise.initWidget({",
    `      dsn: "${widgetDsn(w)}",`,
    '      user: { id: "USER_ID", email: "USER_EMAIL", name: "USER_NAME" },',
    "    });",
    "  });",
    "</script>",
  ].join("\n");
}

/** Il nome del file della guida: `stubwise-widget-<nome>.md`. */
export function widgetGuideFile(w: Pick<SupportWidget, "name">): string {
  const slug = w.name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `stubwise-widget-${slug || "widget"}.md`;
}

/**
 * La guida autocontenuta, in inglese come sul web: è un documento tecnico da
 * incollare a chi installa (o a un agente), non testo dell'interfaccia.
 */
export function widgetGuide(w: SupportWidget & Omit<SnippetWidget, "id" | "projectId">): string {
  const name = w.name.replace(/\s*\n+\s*/g, " ");
  return [
    `# Install the Stubwise widget "${name}"`,
    "",
    "Add this snippet before the closing `</body>` tag of every page where the widget should appear.",
    "",
    "```html",
    widgetSnippet(w),
    "```",
    "",
    "Replace `USER_ID`, `USER_EMAIL` and `USER_NAME` with the signed-in user's identity, or remove `user` for anonymous visitors.",
    "",
    "## Key facts",
    "",
    `- DSN: \`${widgetDsn(w)}\``,
    // Elenco vuoto: qualunque sito lo carica (area 8, F3, decisione del maintainer).
    `- Allowed sites: ${w.origins.length ? w.origins.map((o) => `\`${o}\``).join(", ") : "any site (the list is empty)"}`,
    `- Language: ${w.language === "it" ? "Italian" : "English"}`,
    `- Status: ${w.enabled ? "on" : "off (it accepts no new conversations)"}`,
    "",
  ].join("\n");
}
