// Il controllo a larghezza iPhone del formato compatto (design
// `docs/plans/2026-12-10-web-mobile-design.md`, «Verifica»): apre ogni rotta
// del prototipo a 390×844 (profilo iPhone 15 di Playwright) e fallisce se
// manca la barra in basso o se la pagina scorre di lato. Stampa per rotta
// anche quanti bersagli toccabili stanno sotto i 44 px: un indicatore, non
// una soglia (i link nel testo sono legittimi).
//
// Si lancia a mano prima di una PR, con `preview:web` già acceso:
//
//   pnpm --filter @stubwise/desktop preview:web            # in un altro terminale
//   pnpm --filter @stubwise/desktop check:compact [-- --base http://localhost:5174/] [--shots <dir>]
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

/**
 * Le rotte della tappa 1: le schermate del sopralluogo del 10 dic, più un
 * pannello aperto. Ogni tappa allarga l'elenco (alla fine: tutto `router.tsx`).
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
];

/**
 * Larghe di natura, lavoro della loro tappa (registro dei rimandi): si
 * stampano senza far fallire. Non si correggono qui.
 */
const KNOWN_WIDE = new Map([
  ["/home", "tappa 2: la Home (testata e blocchi)"],
  ["/planning", "tappa 3: un giorno alla volta"],
  ["/p/STW/planning", "tappa 3: un giorno alla volta"],
  ["/p/STW/drive", "tappa 4: la barra del Drive"],
  ["/vault", "tappa 5: le righe della Cassaforte"],
]);

/** Le schermate da allegare alla PR. */
const SHOTS_OF = new Map([
  ["/home", "home"],
  ["/mail", "posta"],
  ["/p/STW/overview", "progetto"],
  ["/p/MKX/tasks?task=MKX-2", "task-aperta"],
  ["/more", "altro"],
]);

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
    ...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="tab"]'),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    if (getComputedStyle(el).visibility === "hidden") return false;
    return r.width < 44 || r.height < 44;
  }).length;
  return {
    tabBar: document.querySelector("[data-compact-tabbar]") !== null,
    overflow,
    small,
  };
}

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices["iPhone 15"], viewport: { width: 390, height: 844 } });
const page = await context.newPage();
if (SHOTS) await mkdir(resolve(SHOTS), { recursive: true });

let failed = 0;
for (const route of ROUTES) {
  await page.goto(new URL(`#${route}`, BASE).href);
  await page.waitForSelector('main[data-zone="work"]', { timeout: 15_000 });
  // Le letture del finto e i pannelli: un attimo per assestarsi.
  await page.waitForTimeout(600);
  const m = await page.evaluate(measure);
  const problems = [];
  if (!m.tabBar) problems.push("manca la barra in basso");
  if (m.overflow.length > 0) problems.push(`scorre di lato: ${m.overflow.join("; ")}`);
  const known = KNOWN_WIDE.get(route);
  const verdict = problems.length === 0 ? "ok" : known ? `nota (${known})` : "NO";
  if (problems.length > 0 && !known) failed++;
  console.log(
    `${verdict.padEnd(4)} ${route.padEnd(30)} bersagli <44px: ${String(m.small).padStart(3)}${problems.length ? `  — ${problems.join(" · ")}` : ""}`,
  );
  const shot = SHOTS_OF.get(route);
  if (SHOTS && shot) await page.screenshot({ path: resolve(SHOTS, `${shot}.png`) });
}

// Il riquadro di Claude aperto, dalla testata.
if (SHOTS) {
  await page.goto(new URL("#/home", BASE).href);
  await page.waitForSelector("[data-claude-topbar]");
  await page.click("[data-claude-topbar]");
  await page.waitForTimeout(600);
  await page.screenshot({ path: resolve(SHOTS, "claude.png") });
}

await browser.close();
if (failed > 0) {
  console.error(`\n${failed} rotte scorrono di lato o non hanno la barra in basso.`);
  process.exit(1);
}
console.log("\nTutte le rotte reggono a 390×844.");
