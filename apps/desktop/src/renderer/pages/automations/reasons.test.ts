import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import en from "../../i18n/locales/en.json";
import it_ from "../../i18n/locales/it.json";
import { flowIssueSchema } from "@stubwise/shared";
import { reasonWords } from "./format";

// B1: le motivazioni si mostrano dal codice, nella lingua di chi guarda —
// mai la prosa italiana del registro — e nella prova al condizionale.

const ROOT = join(__dirname, "../..");
const SOURCES = ["data/automations", "domain/automations", "data/seed/automations"];
/** I piani e le regole delle esecuzioni, spostati in shared perché li usi anche il worker. */
const SHARED_FILES = ["plans.ts", "runRules.ts"].map((f) =>
  join(ROOT, "../../../../packages/shared/src/automations", f),
);
/**
 * L'esecutore vero (area 7, build app): le motivazioni che scrive il worker
 * le mostra lo stesso renderer. `claude-step.ts` dà codici del PROVIDER
 * (`providerCodes`, un'altra famiglia di parole), non motivazioni.
 */
const WORKER_DIR = join(ROOT, "../../../worker/src/automations");
const WORKER_FILES = readdirSync(WORKER_DIR)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "claude-step.ts")
  .map((f) => join(WORKER_DIR, f));

/** I codici delle motivazioni scritti dal livello dati e dal motore. */
function emittedCodes(): Set<string> {
  const codes = new Set<string>();
  const files = [
    ...SOURCES.flatMap((dir) =>
      readdirSync(join(ROOT, dir))
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
        .map((f) => join(ROOT, dir, f)),
    ),
    ...SHARED_FILES,
    ...WORKER_FILES,
  ];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    // `{ code: "…" }` e `code: x ? "…" : "…"`; `limit` è un codice dei problemi del flusso.
    for (const m of src.matchAll(
      /code: (?:[\w.]+ \? )?"([a-z][a-zA-Z]+)"(?: : "([a-z][a-zA-Z]+)")?/g,
    )) {
      for (const c of [m[1], m[2]]) if (c && c !== "limit") codes.add(c);
    }
  }
  return codes;
}

describe("motivazioni (B1)", () => {
  it("ogni codice scritto ha la sua frase in inglese e in italiano", () => {
    const codes = emittedCodes();
    expect(codes.size).toBeGreaterThan(25);
    const enReasons = en.automations.reasons as Record<string, string>;
    const itReasons = it_.automations.reasons as Record<string, string>;
    for (const c of codes) {
      expect(enReasons[c], c).toBeTypeOf("string");
      expect(itReasons[c], c).toBeTypeOf("string");
    }
  });

  it("dal codice, nella lingua di chi guarda; nella prova al condizionale; il ruolo con la sua parola", async () => {
    const t = i18n.getFixedT("en");
    const why = { code: "noMailbox", params: { owner: "Matteo Conti" } };
    expect(reasonWords(why, t)).toBe(
      "The owner (Matteo Conti) has no connected mailbox: the email wasn't sent.",
    );
    expect(reasonWords(why, t, { would: true })).toBe(
      "The owner (Matteo Conti) has no connected mailbox: the email wouldn't be sent.",
    );
    // Senza una forma al condizionale vale quella di sempre.
    expect(reasonWords({ code: "badField" }, t, { would: true })).toBe(
      "Claude returned fields the step doesn't declare, or of the wrong kind.",
    );
    expect(
      reasonWords({ code: "noRoleHolder", params: { role: "project_lead" } }, t),
    ).not.toContain("project_lead");
    expect(reasonWords({ code: "nope" }, t)).toBe("Something went wrong.");
    expect(reasonWords(null, t)).toBeNull();
    expect(reasonWords(why, i18n.getFixedT("it"), { would: true })).toBe(
      "Il proprietario (Matteo Conti) non ha una casella collegata: l'email non partirebbe.",
    );
  });
});

// R.1414 (revisione del lotto 2-3): il livello dati lascia vuoto il nome di
// chi chi guarda non conosce; la frase dice «Someone», mai «the owner ()».
describe("una persona che chi guarda non conosce, nei motivi", () => {
  it("il proprietario vuoto è «Someone»", () => {
    const text = reasonWords({ code: "cantManage", params: { owner: "", name: "Weekly" } }, i18n.t);
    expect(text).toBe("Permission lost: the owner (Someone) can't manage “Weekly”.");
  });

  // Il server (72) non manda proprio `owner` a chi non conosce il proprietario.
  it("il proprietario assente è «Someone», non «{{owner}}»", () => {
    const text = reasonWords({ code: "cantManage", params: { name: "Weekly" } }, i18n.t);
    expect(text).toBe("Permission lost: the owner (Someone) can't manage “Weekly”.");
  });

  it("un incaricato disattivato vuoto è «Someone»; il nome di un'automazione no", () => {
    expect(reasonWords({ code: "assigneeDeactivated", params: { name: "" } }, i18n.t)).toContain(
      "Someone",
    );
    expect(
      reasonWords({ code: "cantManage", params: { owner: "Ada", name: "" } }, i18n.t),
    ).not.toContain("Someone");
  });
});

// Review della #222: ogni codice dei problemi del flusso (`validateFlow`) ha la
// sua frase (`automations.issue.<code>`, letta dal dettaglio e da Claude), o
// esce la chiave grezza.
describe("i problemi del flusso", () => {
  it("ogni codice di `flowIssueSchema` ha la sua frase in inglese e in italiano", () => {
    const enIssues = en.automations.issue as Record<string, string>;
    const itIssues = it_.automations.issue as Record<string, string>;
    for (const code of flowIssueSchema.shape.code.options) {
      expect(enIssues[code], code).toBeTypeOf("string");
      expect(itIssues[code], code).toBeTypeOf("string");
    }
  });
});

// Sviluppo prodotti, fetta 5: «crea cartella Google» fallita. Il worker scrive
// `driveFolder` col codice della rotta in `params.error`: la frase lo dice in
// parole (`automations.driveErrors.<codice>`), mai il codice grezzo.
describe("la cartella Google del traguardo", () => {
  const CODES = [
    "service_account_missing",
    "token_failed",
    "parent_not_set",
    "parent_missing",
    "parent_not_folder",
    "parent_not_shared_drive",
    "parent_unreachable",
    "creation_in_progress",
    "google_failed",
    "milestone_not_found",
    "milestone_has_folder",
  ];
  // `parent_in_use` NO: lo dà solo il PUT delle impostazioni Drive, mai la creazione del passo (review della #228, 8).

  it("ogni codice della creazione ha le sue parole, in inglese e in italiano; `parent_in_use` non c'è", () => {
    const enErrors = (en.automations as unknown as { driveErrors: Record<string, string> }).driveErrors;
    const itErrors = (it_.automations as unknown as { driveErrors: Record<string, string> }).driveErrors;
    for (const code of CODES) {
      expect(enErrors[code], code).toBeTypeOf("string");
      expect(itErrors[code], code).toBeTypeOf("string");
    }
    expect(Object.keys(enErrors).filter((k) => k !== "other").sort()).toEqual([...CODES].sort());
  });

  it("la motivazione col codice in parole, al condizionale nella prova; un codice ignoto non esce grezzo", () => {
    const t = i18n.getFixedT("en");
    expect(reasonWords({ code: "driveFolder", params: { error: "parent_unreachable" } }, t)).toBe(
      "The milestone's Google folder wasn't created: the service account can't reach the project's parent folder.",
    );
    expect(reasonWords({ code: "driveFolder", params: { error: "parent_not_set" } }, t, { would: true })).toBe(
      "The milestone's Google folder wouldn't be created: the project has no parent folder (Settings → Drive).",
    );
    const unknown = reasonWords({ code: "driveFolder", params: { error: "brand_new_code" } }, t);
    expect(unknown).toBe("The milestone's Google folder wasn't created: something went wrong.");
    expect(reasonWords({ code: "driveManageLost" }, t)).toBe("Permission lost: the owner no longer manages the project's Drive.");
  });
});
