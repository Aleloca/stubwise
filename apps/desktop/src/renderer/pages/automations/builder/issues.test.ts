import { describe, expect, it } from "vitest";
import { flowIssueSchema } from "@stubwise/shared";
import en from "../../../i18n/locales/en.json";
import it_ from "../../../i18n/locales/it.json";

// Review 9 della 4.2: la riga del costruttore dice il problema con `short.<codice>`
// (`shortProblem`): ogni codice della validazione condivisa ha la sua parola, in
// ogni lingua. Un codice nuovo in `validateFlow` senza la parola fa fallire qui.

describe("le parole brevi dei problemi", () => {
  const codes = flowIssueSchema.shape.code.options;
  it.each([
    ["en", en],
    ["it", it_],
  ])("%s: `automations.builder.short.*` per ogni codice di `validateFlow`", (_lang, locale) => {
    const short = (locale as { automations: { builder: { short: Record<string, string> } } }).automations.builder.short;
    expect(codes.filter((c) => typeof short[c] !== "string" || short[c] === "")).toEqual([]);
  });
});
