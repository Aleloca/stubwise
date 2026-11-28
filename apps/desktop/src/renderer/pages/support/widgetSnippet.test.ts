import { describe, expect, it } from "vitest";
// Il parser VERO del widget (un file senza import): lo snippet che l'app fa
// copiare deve partire nel widget, non solo «somigliare» a un DSN.
import { parseWidgetDsn } from "../../../../../../packages/widget/src/core/dsn";
import { widgetDsn, widgetGuide, widgetSnippet } from "./widgetSnippet";

// Lo snippet di un widget (area 8, F3): nel prototipo un'istanza finta e l'id
// al posto della chiave; nella build app l'indirizzo vero dell'istanza e la
// chiave pubblica del widget.

const base = {
  id: "wdg-1",
  projectId: "prj-1",
  name: "Portal help",
  enabled: true,
  sourceRepositoryIds: [],
  origins: [],
  title: "Help",
  welcomeMessage: "Hi!",
  instructions: "",
  accentColor: "#0e7490",
  language: "en" as const,
  dailyMessageCap: null,
  dailyRequestCap: null,
  identitySecretSet: false,
  identitySecretRotatedAt: null,
  identityRequired: false,
  createdAt: "2026-11-01T09:00:00.000Z",
};

/** Il DSN scritto nello snippet, così come lo incolla chi installa. */
const dsnIn = (snippet: string) => /dsn: "([^"]+)"/.exec(snippet)?.[1] ?? "";

describe("lo snippet di un widget", () => {
  it("nel prototipo: l'istanza finta, l'id del widget al posto della chiave", () => {
    expect(widgetSnippet(base)).toContain('dsn: "https://wdg-1@stubwise.example.com/p/prj-1"');
  });

  it("nella build app: l'istanza vera, la chiave pubblica e lo slug del progetto, anche nella guida", () => {
    const w = { ...base, key: "wk_public_123", projectSlug: "portal", snippetOrigin: "https://stubwise.acme.test" };
    const snippet = widgetSnippet(w);
    expect(snippet).toContain('<script src="https://stubwise.acme.test/widget.js" defer></script>');
    expect(snippet).toContain('dsn: "https://wk_public_123@stubwise.acme.test/p/portal"');
    expect(snippet).not.toContain("stubwise.example.com");
    expect(widgetGuide(w)).toContain("- DSN: `https://wk_public_123@stubwise.acme.test/p/portal`");
  });

  it("il DSN dello snippet lo accetta il widget vero: origine, slug (non l'id) e chiave", () => {
    const w = { ...base, key: "wk_public_123", projectSlug: "portal", snippetOrigin: "https://stubwise.acme.test" };
    expect(parseWidgetDsn(dsnIn(widgetSnippet(w)))).toEqual({
      origin: "https://stubwise.acme.test",
      slug: "portal",
      key: "wk_public_123",
    });
    // Anche quello della guida scaricabile, e quello del prototipo.
    expect(parseWidgetDsn(widgetDsn(w)).slug).toBe("portal");
    expect(parseWidgetDsn(dsnIn(widgetSnippet(base)))).toMatchObject({ slug: "prj-1", key: "wdg-1" });
  });

  it("un'istanza con porta e prefisso: il widget li ritrova nell'origine", () => {
    const w = { ...base, key: "wk_1", projectSlug: "portal", snippetOrigin: "http://localhost:8080/stubwise/" };
    expect(parseWidgetDsn(widgetDsn(w))).toEqual({
      origin: "http://localhost:8080/stubwise",
      slug: "portal",
      key: "wk_1",
    });
  });

  it("i siti ammessi nella guida, anche nella build app (area 8, F3); elenco vuoto: qualunque sito", () => {
    const w = { ...base, key: "wk_public_123", snippetOrigin: "https://stubwise.acme.test" };
    expect(widgetGuide(w)).toContain("- Allowed sites: any site (the list is empty)");
    expect(widgetGuide({ ...w, origins: ["https://shop.acme.test"] })).toContain(
      "- Allowed sites: `https://shop.acme.test`",
    );
  });
});
