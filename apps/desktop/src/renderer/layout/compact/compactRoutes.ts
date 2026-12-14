/**
 * La geografia del formato compatto (design «Il guscio compatto»): quale
 * voce della barra in basso è attiva per un indirizzo, e qual è il livello
 * sopra (il ‹ della testata). Funzioni pure, una tabella di test accanto.
 */
export type CompactTab = "home" | "mail" | "chat" | "projects" | "more";

export const COMPACT_TABS: readonly { id: CompactTab; to: string; key: string }[] = [
  { id: "home", to: "/home", key: "nav.home" },
  { id: "mail", to: "/mail", key: "nav.mail" },
  { id: "chat", to: "/chat", key: "nav.chat" },
  { id: "projects", to: "/projects", key: "compact.projects" },
  { id: "more", to: "/more", key: "compact.more" },
];

const clean = (pathname: string) => pathname.replace(/\/+$/, "") || "/";
const IN_PROJECT = /^\/(p|archived)\/[^/]+(\/.*)?$/;

export function tabOf(pathname: string): CompactTab {
  const path = clean(pathname);
  if (path === "/" || path === "/home") return "home";
  if (path === "/projects" || IN_PROJECT.test(path)) return "projects";
  if (/^\/mail(\/|$)/.test(path)) return "mail";
  if (/^\/chat(\/|$)/.test(path)) return "chat";
  return "more";
}

const TAB_ROOTS: ReadonlySet<string> = new Set(["/", ...COMPACT_TABS.map((t) => t.to)]);

/**
 * `null` sulle radici delle cinque voci; dentro un progetto (o un archiviato)
 * l'elenco dei progetti (le sezioni di Settings: il loro elenco); le sezioni
 * di Preferenze e Admin al loro elenco; le pagine di primo livello raggiunte
 * da Altro tornano ad Altro; le figlie al loro genitore.
 */
export function compactParentOf(pathname: string): string | null {
  const path = clean(pathname);
  if (TAB_ROOTS.has(path)) return null;
  // Le sezioni di Settings tornano al loro elenco (tappa 5); le loro figlie
  // (una chiave API, un suo webhook) al genitore, come in Admin.
  const settings = /^(\/p\/[^/]+\/settings)\/[^/]+$/.exec(path);
  if (settings) return settings[1]!;
  if (/^\/p\/[^/]+\/settings\/[^/]+\//.test(path)) {
    const webhookOfKey = /^(.*)\/webhooks\/[^/]+$/.exec(path);
    return webhookOfKey ? webhookOfKey[1]! : path.slice(0, path.lastIndexOf("/"));
  }
  if (IN_PROJECT.test(path)) return "/projects";
  // Le sezioni di Preferenze e Admin tornano al loro elenco (tappa 5).
  const section = /^(\/(?:preferences|admin))\/[^/]+$/.exec(path);
  if (section) return section[1]!;
  // Figlie senza una pagina propria per il segmento di mezzo.
  const run = /^(\/automations\/[^/]+)\/runs\/[^/]+$/.exec(path);
  if (run) return run[1]!;
  const invite = /^(\/admin\/people)\/invites\/[^/]+$/.exec(path);
  if (invite) return invite[1]!;
  const webhook = /^(.*)\/webhooks\/[^/]+$/.exec(path);
  if (webhook) return webhook[1]!;
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 1) return "/more";
  return `/${parts.slice(0, -1).join("/")}`;
}
