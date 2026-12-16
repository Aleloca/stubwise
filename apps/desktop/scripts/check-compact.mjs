// Il controllo a larghezza iPhone del formato compatto (design
// `docs/plans/2026-12-10-web-mobile-design.md`, «Verifica»): apre ogni rotta
// del prototipo a 390×844 (profilo iPhone 15 di Playwright) e fallisce se
// manca la barra in basso, se la pagina scorre di lato o se un bottone sta
// sotto i 44 px (regola 1, dalla tappa 5 su tutte le rotte e tutti i fogli:
// i link nel testo restano fuori, e un elemento la cui misura È il dato, come
// un blocco orario alto quanto la sua durata, si dichiara con
// `data-touch-exempt`). Stampa per rotta anche quanti bersagli toccabili in
// tutto stanno sotto i 44 px e quanti bottoni sono invisibili finché non passa
// il mouse: indicatori. Fa fallire anche un campo di scrittura visibile sotto
// i 16 px (regola 7: Safari di iPhone ingrandirebbe la pagina). Dalla tappa 2
// apre anche i fogli (risposta a una mail, Claude, palette) e controlla che a
// 1280 px gli stessi campi restino alla loro misura (la regola dei 16 px vale
// solo sotto i 900). Dalla tappa 5 misura anche le pagine d'ingresso (login,
// secondo fattore, invito, link non validi) e la pagina a sé della cassaforte
// (`vault.html`, con le risposte del server simulate).
//
// Si lancia a mano prima di una PR, con `preview:web` già acceso:
//
//   pnpm --filter @stubwise/desktop preview:web            # in un altro terminale
//   pnpm --filter @stubwise/desktop check:compact [-- --base http://localhost:5174/] [--shots <dir>] [--only <testo>] [--classes]
//
// `html` e `body` hanno `overflow: hidden`: a scorrere è `main[data-zone=work]`
// (e i pannelli a tutto schermo), quindi la misura si fa su quelli. Un
// riquadro che scorre di lato apposta (regola 5) si dichiara con
// `data-scroll-x` e la misura lo salta. Richiede Chromium di Playwright
// (`pnpm exec playwright install chromium`).
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { chromium, devices } from "@playwright/test";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BASE = arg("base", "http://localhost:5174/");
const SHOTS = arg("shots", null);
/** `--only <testo>`: solo le rotte, i fogli e le pagine fuori che lo contengono (per lavorare su un pezzo). */
const ONLY = arg("only", null);
const picked = (name) => ONLY === null || name.includes(ONLY);
/** `--classes`: accanto a ogni bottone piccolo le sue classi (per trovarlo nel sorgente). */
const CLASSES = process.argv.includes("--classes");

/**
 * Le rotte delle tappe 1 e 2: le schermate del sopralluogo del 10 dic, più
 * una mail, una task, una richiesta, un canale, un thread e una conversazione
 * di Claude aperti. Ogni tappa allarga l'elenco (alla fine: tutto `router.tsx`).
 * Gli id sono del seme (persona di partenza: Giulia).
 */
const ROUTES = [
  "/home",
  "/home?view=week",
  "/mail",
  "/chat",
  "/calendar",
  "/drive",
  "/claude",
  "/automations",
  "/projects",
  "/filters",
  "/planning",
  "/vault",
  "/preferences/notifications",
  "/preferences/look",
  "/admin/people",
  "/more",
  "/p/STW/overview",
  "/p/STW/tasks",
  "/p/STW/planning",
  "/p/STW/requests",
  "/p/STW/docs",
  "/p/STW/drive",
  "/p/STW/chat",
  "/p/STW/releases",
  "/p/STW/support",
  "/p/STW/settings/general",
  "/p/MKX/tasks?task=MKX-2",
  // Sviluppo prodotti, fetta 1c: una task coi campi del suo tipo e una bozza di Claude.
  "/p/MKX/tasks?task=MKX-1",
  // Sviluppo prodotti, fetta 1d: la pagina di un traguardo coi campi, una bozza di Claude, le task e la storia.
  "/p/MKX/milestones/ms-mkx-1",
  // Sviluppo prodotti, fetta 2: una task bloccata (il motivo, la data di inizio) e la Timeline con le barre dall'inizio.
  "/p/MKX/tasks?task=MKX-14",
  "/p/MKX/tasks?view=timeline",
  // Tappa 2: il lavoro di ogni giorno.
  "/p/STW/tasks?view=board",
  "/p/AUD/requests?request=req-aud-2",
  "/mail/th-aud-billing-vat",
  "/chat/ch-aud-general",
  "/chat/ch-aud-general?thread=ch-aud-general-m17",
  "/p/STW/chat/ch-stw-desktop",
  "/claude?scope=mine",
  "/claude/cv-giulia-callbacks",
  // Tappa 3: pianificare.
  "/p/MKX/planning",
  "/calendar?view=month",
  "/calendar?view=week",
  "/calendar?event=ev-aud-go-live-sofia",
  // Tappa 4: il resto del progetto (come Giulia).
  "/drive?file=STW-F3",
  "/p/STW/drive?file=STW-F3",
  "/p/STW/docs/stubwise/weekly-planning",
  "/p/STW/docs/stubwise/graph",
  "/p/AUD/releases",
  "/p/STW/releases?view=releases",
  "/p/AUD/releases/AUD-V3",
  "/p/AUD/servers",
  "/p/AUD/servers/SRV-3",
  "/p/AUD/servers/SRV-4",
  "/automations/AUD-A1",
  "/automations/STW-A1",
  "/automations/AUD-A1/runs/1",
  "/automations/AUD-A1/runs/2",
];

/**
 * Le rotte da guardare con un'altra persona del «vedi come» (tappa 4): Roberta
 * è admin completa, vede ACQ, i Docs di prodotto e il costruttore.
 */
const ROUTES_AS = [
  [
    "Roberta Fontana",
    [
      "/p/ACQ/drive",
      "/p/ACQ/docs/product",
      "/p/ACQ/docs/product/ACQ-D3",
      "/p/ACQ/docs/product/ACQ-D8",
      "/p/ACQ/support",
      "/p/ACQ/support?view=widgets",
      "/p/ACQ/support/ACQ-S1",
      "/p/ACQ/support/ACQ-S4",
      "/automations/sources",
      "/automations/AUD-A1/edit",
      "/automations/AUD-A1/test",
      "/admin/servers/SRV-3",
      // Tappa 5: configurare.
      "/preferences",
      "/preferences/notifications",
      "/preferences/account",
      "/preferences/security",
      "/preferences/tokens",
      "/preferences/claude-code",
      "/preferences/look",
      "/admin",
      "/admin/people",
      "/admin/people/p-giulia",
      "/admin/people/invites/inv-1",
      "/admin/departments",
      "/admin/roles",
      "/admin/roles/role-developer",
      "/admin/changelog",
      "/admin/who-can",
      "/admin/ai",
      "/admin/git-accounts",
      "/admin/plugins",
      "/admin/plugins/plg-superpowers",
      "/admin/google",
      "/admin/storage",
      "/admin/webhooks",
      "/admin/webhooks/wh-seed",
      "/admin/api-keys",
      "/admin/servers",
      "/admin/servers/SRV-1",
      "/admin/repositories",
      "/p/AUD/settings",
      "/p/STW/settings/general",
      "/p/AUD/settings/ai",
      "/p/ACQ/settings/automations",
      "/p/AUD/settings/usage",
      "/p/AUD/settings/members",
      "/p/AUD/settings/clients",
      "/p/MKX/settings/task-types",
      "/p/MKX/settings/fields",
      "/p/MKX/tasks?group=taskType",
      "/p/AUD/settings/api-keys",
      "/p/MKX/settings/changelog",
      "/p/AUD/settings/repositories",
      "/p/ACQ/settings/statuses",
      "/p/ACQ/settings/integration",
      "/p/STW/settings/plugins",
      "/p/ACQ/settings/archive",
      "/vault",
      "/vault?credential=cred-acq-aruba",
      "/vault?pending=1",
      "/p/ACQ/credentials",
      "/p/ACQ/credentials?credential=cred-acq-stripe",
    ],
  ],
];

/** Le schermate da allegare alla PR. */
const SHOTS_OF = new Map([
  ["/home", "home"],
  ["/home?view=week", "settimana"],
  ["/mail", "posta"],
  ["/mail/th-aud-billing-vat", "posta-conversazione"],
  ["/chat", "chat-canali"],
  ["/chat/ch-aud-general", "chat-canale"],
  ["/chat/ch-aud-general?thread=ch-aud-general-m17", "chat-thread"],
  ["/p/STW/overview", "progetto"],
  ["/p/STW/tasks?view=board", "tasks"],
  ["/p/MKX/tasks?task=MKX-2", "task-aperta"],
  ["/p/AUD/requests?request=req-aud-2", "richiesta-aperta"],
  ["/claude", "claude"],
  ["/claude?scope=mine", "claude-elenco"],
  ["/claude/cv-giulia-callbacks", "claude-conversazione"],
  ["/more", "altro"],
  ["/planning", "planning"],
  ["/p/STW/planning", "planning-progetto"],
  ["/calendar", "calendario-giorno"],
  ["/calendar?view=month", "calendario-mese"],
  ["/calendar?event=ev-aud-go-live-sofia", "calendario-evento"],
  ["/p/STW/drive", "drive"],
  ["/drive?file=STW-F3", "drive-file"],
  ["/p/STW/docs/stubwise/weekly-planning", "docs-pagina"],
  ["/p/ACQ/docs/product", "docs-prodotto"],
  ["/p/ACQ/docs/product/ACQ-D3", "docs-prodotto-pagina"],
  ["/p/AUD/releases", "releases"],
  ["/p/AUD/releases/AUD-V3", "release"],
  ["/p/AUD/servers", "servers"],
  ["/p/AUD/servers/SRV-3", "server"],
  ["/p/ACQ/support", "support"],
  ["/p/ACQ/support/ACQ-S1", "support-conversazione"],
  ["/automations", "automazioni"],
  ["/automations/AUD-A1", "automazione"],
  ["/automations/AUD-A1/runs/2", "esecuzione"],
  ["/automations/sources", "sorgenti"],
  ["/automations/AUD-A1/edit", "costruttore"],
  ["/automations/AUD-A1/test", "prova"],
  ["/preferences", "preferenze"],
  ["/preferences/notifications", "preferenze-notifiche"],
  ["/admin", "admin"],
  ["/admin/people", "admin-persone"],
  ["/admin/roles", "admin-ruoli"],
  ["/admin/ai", "admin-ai"],
  ["/p/AUD/settings", "impostazioni"],
  ["/p/AUD/settings/usage", "impostazioni-consumi"],
  ["/vault", "cassaforte"],
  ["/vault?credential=cred-acq-aruba", "credenziale"],
]);

/** I campi di scrittura (la stessa idea della regola CSS dei 16 px). */
const FIELDS =
  'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=hidden]), textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]';

/** I campi visibili della pagina e la loro misura (`fields`: `FIELDS`, passato alla pagina). */
function fieldSizes(fields) {
  return [...document.querySelectorAll(fields)]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
    })
    .map((el) => ({
      name:
        el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.tagName.toLowerCase(),
      size: parseFloat(getComputedStyle(el).fontSize),
    }));
}

/**
 * I bottoni visibili sotto i 44 px (regola 1), nella pagina e nei fogli: la
 * misura vera, che happy-dom non sa fare (una classe `size-11` battuta da un
 * `h-7` dello stile base passa i test e qui no). Bottoni e link: 44 × 44;
 * campi (input, select, textarea): almeno 44 di altezza. Restano fuori le voci
 * di menu (hanno la loro regola), bottoni e link dentro una frase, i nodi SVG,
 * i riquadri «Prototype only» e una casella o un radio con la sua etichetta
 * (si tocca anche da lì).
 */
function smallButtons(classes = false) {
  // Con un foglio aperto (dialogo, menu, pannello a tutto schermo, Claude) si
  // misura solo quello in cima: la pagina sotto non si tocca. Senza fogli, la
  // pagina; fuori dall'intelaiatura (ingresso, `vault.html`), il documento.
  const layers = [
    ...document.querySelectorAll(
      '[role="dialog"], [role="menu"], [data-mode="fullscreen"], #claude-panel',
    ),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  });
  const main = document.querySelector('main[data-zone="work"]');
  const scopes = layers.length > 0 ? [layers.at(-1)] : [main ?? document.body];
  const seen = new Set();
  const out = [];
  for (const scope of scopes) {
    for (const el of scope.querySelectorAll(
      'button, [role="button"], a[href], input:not([type="hidden"]), select, textarea',
    )) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (
        el.closest('[role^="menuitem"]') ||
        el.closest("p") ||
        el.closest("[data-prototype-only]")
      )
        continue;
      // Dove la misura è il dato (un blocco orario alto quanto la sua durata).
      if (el.closest("[data-touch-exempt]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden") continue;
      // Un bottone dentro una frase (display inline) è come un link nel testo;
      // i nodi di un grafo SVG hanno la misura del disegno.
      if (cs.display === "inline" || el.closest("svg")) continue;
      // Un interruttore, una casella o un radio con la sua etichetta (`label for`
      // o dentro una `label`) si tocca anche da lì.
      const labelled =
        el.closest("label") !== null ||
        (el.id !== "" && document.querySelector(`label[for="${CSS.escape(el.id)}"]`) !== null);
      const box = el instanceof HTMLInputElement && ["checkbox", "radio"].includes(el.type);
      if ((el.getAttribute("role") === "switch" || box) && labelled) continue;
      // Un campo: conta l'altezza (la larghezza la decide il modulo).
      const field = el.matches("input, select, textarea") && !box;
      // Un «link allungato» (`after:absolute after:inset-0`): il bersaglio è
      // il riquadro che il suo ::after copre, cioè la riga, non il testo.
      const after = getComputedStyle(el, "::after");
      let target = r;
      if (
        after.content !== "none" &&
        after.position === "absolute" &&
        ["top", "right", "bottom", "left"].every((k) => after[k] === "0px")
      ) {
        const cover = cs.position === "static" ? el.offsetParent : el;
        if (cover) target = cover.getBoundingClientRect();
      }
      if ((!field && target.width < 43.5) || target.height < 43.5) {
        const name = (
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.textContent ||
          el.tagName.toLowerCase()
        )
          .trim()
          .slice(0, 30);
        out.push(
          `«${name}» ${Math.round(target.width)}×${Math.round(target.height)}${classes ? ` [${String(el.className).slice(0, 110)}]` : ""}`,
        );
      }
    }
  }
  return out;
}

/** Misura nella pagina: scorrimento di lato dei contenitori e bersagli piccoli. */
function measure() {
  const containers = [
    ...document.querySelectorAll('main[data-zone="work"], [data-mode="fullscreen"]'),
  ];
  const overflow = containers
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => {
      const right = el.getBoundingClientRect().right;
      // Chi sporge, per dire dove guardare (saltando i riquadri dichiarati).
      const culprit = [...el.querySelectorAll("*")].find(
        (c) => !c.closest("[data-scroll-x]") && c.getBoundingClientRect().right > right + 1,
      );
      const name = culprit
        ? `${culprit.tagName.toLowerCase()}${culprit.className && typeof culprit.className === "string" ? "." + culprit.className.split(" ").slice(0, 3).join(".") : ""}`
        : "?";
      return `${el.matches("main") ? "main" : "pannello"} ${el.scrollWidth}>${el.clientWidth} (${name})`;
    });
  const small = [
    ...document.querySelectorAll(
      'a[href], button, input, select, textarea, [role="button"], [role="tab"]',
    ),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    if (getComputedStyle(el).visibility === "hidden") return false;
    return r.width < 44 || r.height < 44;
  }).length;
  // Bottoni invisibili finché non passa il mouse (regola 2): opacità 0 propria o di un antenato vicino.
  const hidden = [...document.querySelectorAll("button, a[href], [role='button']")].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let n = el, i = 0; n && i < 3; n = n.parentElement, i++) {
      if (getComputedStyle(n).opacity === "0") return true;
    }
    return false;
  }).length;
  // La pagina intera non si allarga: un figlio assoluto sfuggito a un riquadro
  // ritagliato allarga la vista del telefono anche se nessun riquadro scorre.
  if (document.documentElement.scrollWidth > 391) {
    overflow.push(`pagina ${document.documentElement.scrollWidth}>390`);
  }
  return {
    tabBar: document.querySelector("[data-compact-tabbar]") !== null,
    overflow,
    small,
    hidden,
  };
}

const browser = await chromium.launch();
const context = await browser.newContext({
  ...devices["iPhone 15"],
  viewport: { width: 390, height: 844 },
});
const page = await context.newPage();
if (SHOTS) await mkdir(resolve(SHOTS), { recursive: true });

let failed = 0;

/**
 * Il «vedi come» del prototipo, dalla pagina Altro: alcune rotte della tappa 4
 * (ACQ, i Docs di prodotto, il costruttore) Giulia non le vede. Nel finto la
 * persona resta finché la pagina non si ricarica.
 */
async function viewAs(p, name) {
  await p.goto("about:blank");
  await p.goto(new URL("#/more", BASE).href);
  await p.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  await p.getByText(name, { exact: true }).first().click();
  await p.waitForTimeout(400);
}

async function checkRoute(route) {
  await page.goto(new URL(`#${route}`, BASE).href);
  await page.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  // Le letture del finto e i pannelli: un attimo per assestarsi.
  await page.waitForTimeout(600);
  const m = await page.evaluate(measure);
  const small16 = (await page.evaluate(fieldSizes, FIELDS)).filter((f) => f.size < 16);
  const problems = [];
  // Nelle rotte lo script non mette il fuoco da nessuna parte: la barra deve esserci sempre.
  if (!m.tabBar) problems.push("manca la barra in basso");
  if (m.overflow.length > 0) problems.push(`scorre di lato: ${m.overflow.join("; ")}`);
  if (small16.length > 0)
    problems.push(`campi sotto i 16 px: ${small16.map((f) => `${f.name} ${f.size}px`).join("; ")}`);
  const tiny = await page.evaluate(smallButtons, CLASSES);
  if (tiny.length > 0) problems.push(`bottoni sotto i 44 px: ${tiny.join("; ")}`);
  const verdict = problems.length === 0 ? "ok" : "NO";
  if (problems.length > 0) failed++;
  console.log(
    `${verdict.padEnd(4)} ${route.padEnd(48)} bersagli <44px: ${String(m.small).padStart(3)} · solo-hover: ${String(m.hidden).padStart(2)}${problems.length ? `  — ${problems.join(" · ")}` : ""}`,
  );
  const shot = SHOTS_OF.get(route);
  if (SHOTS && shot) await page.screenshot({ path: resolve(SHOTS, `${shot}.png`) });
}

for (const route of ROUTES.filter(picked)) await checkRoute(route);
for (const [persona, routes] of ROUTES_AS) {
  if (!routes.some(picked)) continue;
  await viewAs(page, persona);
  for (const route of routes.filter(picked)) await checkRoute(route);
}

/**
 * I fogli: aperti con un tocco, misurati come una rotta (scorrimento e campi
 * sotto i 16 px). `field` è il campo da trovare (prova che il foglio c'è).
 */
const SHEETS = [
  {
    name: "risposta a una mail",
    route: "/mail/th-aud-billing-vat",
    open: (p) => p.getByRole("button", { name: "Reply", exact: true }).first().click(),
    field: "[data-composer] textarea",
    shot: "posta-risposta",
  },
  {
    name: "Claude dalla testata",
    route: "/home",
    open: (p) => p.click("[data-claude-topbar]"),
    field: "#claude-panel textarea",
    shot: "claude-riquadro",
  },
  {
    name: "palette",
    route: "/home",
    open: (p) => p.getByRole("button", { name: "Search", exact: false }).first().click(),
    field: '[role="dialog"] input',
    shot: "palette",
  },
  {
    name: "Planning: To plan",
    route: "/p/MKX/planning",
    open: (p) => p.getByRole("button", { name: /^To plan/ }).click(),
    field: null,
    shot: "planning-to-plan",
  },
  {
    name: "Planning: Plan for…",
    route: "/p/MKX/planning",
    open: async (p) => {
      await p
        .getByRole("button", { name: /^Actions for / })
        .first()
        .click();
      await p.getByRole("menuitem", { name: "Plan for…" }).click();
    },
    field: null,
    shot: "planning-plan-for",
  },
  {
    name: "Calendario: il mese",
    route: "/calendar",
    open: (p) => p.getByRole("button", { name: /^Choose a day/ }).click(),
    field: null,
    shot: "calendario-scegli-giorno",
  },
  {
    name: "Calendario: editor dell'evento",
    route: "/calendar?event=ev-aud-go-live-sofia",
    open: (p) => p.getByRole("button", { name: "Edit", exact: true }).click(),
    field: '[role="dialog"] input[type="date"]',
    shot: "calendario-editor",
  },
  {
    name: "Calendario: Move to…",
    route: "/calendar?event=ev-aud-go-live-sofia",
    open: (p) => p.getByRole("button", { name: "Move to…" }).click(),
    field: '[role="dialog"] input[type="time"]',
    shot: "calendario-move-to",
  },
  {
    name: "Calendario: New meeting",
    route: "/calendar",
    open: (p) => p.getByRole("button", { name: "New meeting" }).click(),
    field: '[role="dialog"] input[type="date"]',
    shot: "calendario-nuova",
  },
  {
    name: "editor della Home",
    route: "/home",
    open: async (p) => {
      await p.getByRole("button", { name: "Customize" }).click();
      const mine = p.getByRole("menuitem", { name: "My Home" });
      if (await mine.count()) await mine.click();
    },
    field: null,
    shot: "home-editor",
  },
  // Tappa 4: il resto del progetto.
  {
    name: "Docs: menu del blocco",
    as: "Laura Costa",
    route: "/p/ACQ/docs/product/ACQ-D5",
    open: async (p) => {
      await p.locator("[data-editor-body] [role=textbox]").nth(1).click();
      await p
        .locator("[data-block-gutter] button[aria-haspopup]")
        .locator("visible=true")
        .first()
        .click();
    },
    field: null,
    shot: "docs-menu-blocco",
  },
  {
    name: "Docs: menu «/»",
    as: "Laura Costa",
    route: "/p/ACQ/docs/product/ACQ-D5",
    open: async (p) => {
      await p.locator("[data-editor-body] [role=textbox]").nth(1).click();
      await p
        .getByRole("button", { name: "Add a block below" })
        .locator("visible=true")
        .first()
        .click();
    },
    field: null,
    shot: "docs-menu-slash",
  },
  {
    name: "Drive: Move to folder",
    as: "Roberta Fontana",
    route: "/p/AUD/drive",
    // Il «⋯» di un FILE (le cartelle native stanno sopra e hanno anche loro «Move…»).
    open: async (p) => {
      // Prima in vista, a elenco fermo: uno scorrimento della lista (anche quello
      // che fa il browser mentre arrivano le righe) chiude il menu, come deve.
      const more = p.locator('[data-drive-row="AUD-F1"] button[aria-haspopup]');
      await p.waitForTimeout(1200);
      await more.scrollIntoViewIfNeeded();
      await p.waitForTimeout(500);
      await more.click();
      await p.getByRole("menuitem", { name: /^Move/ }).click();
    },
    field: '[role="dialog"]',
    shot: "drive-sposta",
  },
  {
    name: "Costruttore: Add step",
    as: "Roberta Fontana",
    route: "/automations/AUD-A1/edit",
    open: async (p) => {
      await p.getByRole("button", { name: "Actions for step 2" }).click();
      await p.getByRole("menuitem", { name: "Add a step after" }).click();
    },
    field: null,
    shot: "costruttore-aggiungi",
  },
  {
    name: "Costruttore: il passo",
    as: "Roberta Fontana",
    route: "/automations/AUD-A1/edit",
    open: (p) => p.locator('[data-tree-row="cd-wait"]').first().click(),
    field: '[data-mode="fullscreen"] input',
    shot: "costruttore-passo",
  },
];

for (const sheet of SHEETS.filter((x) => picked(x.name) || picked(x.route))) {
  // Una pagina nuova per foglio: un cambio del solo `#` lascerebbe aperto il foglio di prima.
  // Con `as`, prima la persona (il ricaricamento la riporta a Giulia).
  if (sheet.as) await viewAs(page, sheet.as);
  else await page.goto("about:blank");
  await page.goto(new URL(`#${sheet.route}`, BASE).href);
  await page.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  await page.waitForTimeout(600);
  await sheet.open(page);
  await page.waitForTimeout(600);
  const problems = [];
  if (sheet.field && (await page.locator(sheet.field).count()) === 0)
    problems.push(`campo ${sheet.field} non trovato`);
  const tiny = await page.evaluate(smallButtons, CLASSES);
  if (tiny.length > 0) problems.push(`bottoni sotto i 44 px: ${tiny.join("; ")}`);
  const m = await page.evaluate(measure);
  if (m.overflow.length > 0) problems.push(`scorre di lato: ${m.overflow.join("; ")}`);
  // Il foglio (un menu o un dialogo) sta dentro lo schermo del telefono: si misura
  // contro 390×844, non `innerWidth`, che su un telefono cresce se qualcosa sporge.
  const outside = await page.evaluate(
    ([W, H]) =>
      [...document.querySelectorAll('[role="menu"], [role="dialog"]')]
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.left < -1 || r.right > W + 1 || r.bottom > H + 1))
        .map(
          ({ el, r }) =>
            `${el.getAttribute("aria-label") ?? el.getAttribute("role")} ${Math.round(r.left)}–${Math.round(r.right)}×${Math.round(r.top)}–${Math.round(r.bottom)}`,
        ),
    [390, 844],
  );
  if (outside.length > 0) problems.push(`fuori dallo schermo: ${outside.join("; ")}`);
  const small16 = (await page.evaluate(fieldSizes, FIELDS)).filter((f) => f.size < 16);
  if (small16.length > 0)
    problems.push(`campi sotto i 16 px: ${small16.map((f) => `${f.name} ${f.size}px`).join("; ")}`);
  if (problems.length > 0) failed++;
  console.log(
    `${(problems.length ? "NO" : "ok").padEnd(4)} [foglio] ${sheet.name.padEnd(39)}${problems.length ? `  — ${problems.join(" · ")}` : ""}`,
  );
  if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${sheet.shot}.png`) });
}

// Tre messaggi corti raggruppati («ok», «va bene», «a dopo»): ogni «⋯» sta
// nella riga del suo messaggio, senza sbordare su quello dopo (che lo
// coprirebbe: un tocco aprirebbe Modifica/Elimina del messaggio sbagliato).
if (ONLY === null) {
  await page.goto("about:blank");
  await page.goto(new URL("#/chat/ch-aud-general", BASE).href);
  await page.waitForSelector("[data-message-toolbar]", { timeout: 15_000 });
  const box = page.locator("[data-chat-composer] textarea").first();
  for (const text of ["ok", "va bene", "a dopo"]) {
    await box.fill(text);
    await box.press("Enter");
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(600);
  const spill = await page.evaluate(() =>
    [...document.querySelectorAll("[data-message-toolbar] button[aria-haspopup='menu']")]
      .map((b) => {
        const row = b.closest(".group\\/message");
        if (!row) return null;
        const br = b.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        return br.bottom > rr.bottom + 1 || br.top < rr.top - 1
          ? `${row.textContent?.slice(0, 20)}: «⋯» ${Math.round(br.top)}–${Math.round(br.bottom)}, riga ${Math.round(rr.top)}–${Math.round(rr.bottom)}`
          : null;
      })
      .filter(Boolean),
  );
  if (spill.length > 0) failed++;
  console.log(
    `${(spill.length ? "NO" : "ok").padEnd(4)} [chat] tre messaggi corti raggruppati${spill.length ? `  — il «⋯» sborda: ${spill.join("; ")}` : ""}`,
  );
}

// Sopra i 900 px la regola dei 16 px non tocca niente: gli stessi campi a 1280 px.
const wide = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
for (const sheet of SHEETS.filter(
  (x) => ONLY === null && (x.name === "Claude dalla testata" || x.name === "palette"),
)) {
  await wide.goto("about:blank");
  await wide.goto(new URL(`#${sheet.route}`, BASE).href);
  await wide.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  await wide.waitForTimeout(600);
  // Largo: Claude e la palette dai bottoni del binario.
  if (sheet.name === "palette")
    await wide.getByRole("button", { name: "Search and commands" }).first().click();
  else await wide.click("[data-claude-rail]");
  await wide.waitForTimeout(600);
  // Le misure con la regola dei 16 px e senza (tolta dal foglio di stile): devono coincidere.
  const { before, after, found } = await wide.evaluate((sel) => {
    const measure = () =>
      [...document.querySelectorAll(sel)].map((el) => parseFloat(getComputedStyle(el).fontSize));
    const before = measure();
    let found = false;
    for (const sheet of document.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      // Ogni regola dei campi a 16 px, dentro una media o no: una copia fuori
      // dalla soglia cambierebbe le misure a 1280 px, e qui si vedrebbe.
      const isFieldRule = (x) =>
        x.style?.fontSize === "16px" && x.selectorText?.includes("textarea");
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i];
        if (isFieldRule(r) || (r instanceof CSSMediaRule && [...r.cssRules].some(isFieldRule))) {
          sheet.deleteRule(i);
          found = true;
        }
      }
    }
    return { before, after: measure(), found };
  }, sheet.field);
  const ok = found && before.length > 0 && before.join() === after.join();
  if (!ok) failed++;
  console.log(
    `${(ok ? "ok" : "NO").padEnd(4)} [1280 px] ${sheet.name.padEnd(38)} campi: ${before.map((x) => `${x}px`).join(", ") || "nessuno"}${found ? "" : " — regola dei 16 px non trovata"}${before.join() === after.join() ? "" : ` — senza la regola: ${after.join(", ")}`}`,
  );
}

// Fuori dall'intelaiatura: le pagine d'ingresso e la pagina a sé della
// cassaforte. Niente barra in basso (lì non c'è); scorrimento della pagina,
// campi sotto i 16 px e bottoni sotto i 44 px come altrove.
async function checkBare(p, label, shot) {
  await p.waitForTimeout(900);
  const problems = [];
  const tiny = await p.evaluate(smallButtons, CLASSES);
  if (tiny.length > 0) problems.push(`bottoni sotto i 44 px: ${tiny.join("; ")}`);
  const small16 = (await p.evaluate(fieldSizes, FIELDS)).filter((f) => f.size < 16);
  if (small16.length > 0)
    problems.push(`campi sotto i 16 px: ${small16.map((f) => `${f.name} ${f.size}px`).join("; ")}`);
  const width = await p.evaluate(() => document.documentElement.scrollWidth);
  if (width > 391) problems.push(`scorre di lato: pagina ${width}>390`);
  if (problems.length > 0) failed++;
  console.log(
    `${(problems.length ? "NO" : "ok").padEnd(4)} [fuori] ${label.padEnd(40)}${problems.length ? `  — ${problems.join(" · ")}` : ""}`,
  );
  if (SHOTS && shot) await p.screenshot({ path: resolve(SHOTS, `${shot}.png`) });
}

if (picked("ingresso")) {
  // L'ingresso: «Sign out» da Altro, poi le pagine del login.
  const ctx = await browser.newContext({
    ...devices["iPhone 15"],
    viewport: { width: 390, height: 844 },
  });
  const p = await ctx.newPage();
  await p.goto(new URL("#/more", BASE).href);
  await p.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  await p.getByRole("button", { name: "Sign out" }).click();
  await p.waitForSelector('input[type="password"]', { timeout: 15_000 });
  await checkBare(p, "login", "login");
  // Un invito valido, dal riquadro del prototipo.
  await p.getByRole("button", { name: "pending", exact: true }).click();
  await p.waitForURL(/#\/register\//, { timeout: 15_000 });
  await checkBare(p, "invito valido", "invito");
  for (const [route, label] of [
    ["/register/x", "invito non valido"],
    ["/reset-password/x", "reset non valido"],
    ["/email-change/x", "cambio email non valido"],
    ["/desktop-login?challenge=a&state=b&device=Mac", "login del desktop"],
    ["/desktop-google?outcome=ok&state=s", "ritorno da Google"],
  ]) {
    await p.goto(new URL(`#${route}`, BASE).href);
    await checkBare(p, label, null);
  }
  // Il secondo fattore: password e codice sono quelli del riquadro.
  await p.goto(new URL("#/login", BASE).href);
  await p.waitForSelector('input[type="password"]', { timeout: 15_000 });
  await p.getByRole("button", { name: "Roberta", exact: true }).click();
  await p.locator('input[type="password"]').fill("stubwise");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForTimeout(900);
  if ((await p.locator('main[data-zone="work"]').count()) === 0) {
    await checkBare(p, "secondo fattore", "secondo-fattore");
  } else {
    failed++;
    console.log(
      "NO   [fuori] secondo fattore                          — Roberta è entrata senza il secondo passo",
    );
  }
  await ctx.close();
}

if (picked("vault.html")) {
  // `vault.html`: nel prototipo non raggiunge il server, quindi le risposte
  // si simulano (chi guarda, lo stato della cassaforte, le passkey).
  for (const [state, activated, key] of [
    ["non attivata", false, null],
    ["senza chiave", true, null],
    ["chiave confermata", true, "confirmed"],
  ]) {
    const ctx = await browser.newContext({
      ...devices["iPhone 15"],
      viewport: { width: 390, height: 844 },
    });
    await ctx.route("**/api/**", (r) => {
      const path = new URL(r.request().url()).pathname;
      const json = (body) =>
        r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      if (path === "/api/auth/me")
        return json({
          user: { id: "p-roberta", email: "roberta@example.com" },
          instancePermissions: ["instance.full_admin"],
          sessionTag: "t",
        });
      if (path === "/api/vault/status")
        return json({
          activated,
          myKey: key ? { id: "k1", status: key, createdAt: "2026-11-01T00:00:00.000Z" } : null,
          seals: key ? [{ passkeyId: "pk1", credentialIdB64url: "AA" }] : [],
          passkeys: [],
        });
      if (path === "/api/me/security")
        return json({
          passkeys: [
            { id: "pk1", name: "MacBook Pro Touch ID" },
            { id: "pk2", name: "YubiKey" },
          ],
          totp: null,
          sessions: [],
        });
      return r.fulfill({
        status: 404,
        contentType: "application/json",
        body: '{"code":"not_found"}',
      });
    });
    const p = await ctx.newPage();
    for (const page of ["setup", "recover", "pair?state=abc", "passkeys"]) {
      await p.goto(new URL(`vault.html#/${page}`, BASE).href);
      await p.waitForTimeout(900);
      const name = page.split("?")[0];
      await checkBare(
        p,
        `vault.html ${name} (${state})`,
        state === "chiave confermata" ? `vault-html-${name}` : null,
      );
    }
    await ctx.close();
  }
}

await browser.close();
if (failed > 0) {
  console.error(
    `\n${failed} controlli non passano (scorrimento di lato, barra in basso, campi sotto i 16 px, bottoni sotto i 44 px, fogli).`,
  );
  process.exit(1);
}
console.log("\nTutte le rotte reggono a 390×844.");
