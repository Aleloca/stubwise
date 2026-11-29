import { describe, expect, it } from "vitest";
import { changesUrl } from "./changes-url.js";

/**
 * Rilasci unici (design §3.1): un rilascio da push non ha una PR, e
 * `releases.pr_url` resta NOT NULL col link alle modifiche sul provider.
 */
describe("changesUrl", () => {
  const from = "a".repeat(40);
  const to = "b".repeat(40);

  it("GitHub: il confronto fra due commit, o il commit da solo", () => {
    expect(changesUrl("github", "https://github.com/acme/shop.git", from, to)).toBe(`https://github.com/acme/shop/compare/${from}...${to}`);
    expect(changesUrl("github", "https://github.com/acme/shop", null, to)).toBe(`https://github.com/acme/shop/commit/${to}`);
  });

  it("Bitbucket: il confronto fra due commit, o il commit da solo", () => {
    expect(changesUrl("bitbucket", "https://bitbucket.org/ws/app.git", from, to)).toBe(
      `https://bitbucket.org/ws/app/branches/compare/${to}%0D${from}`,
    );
    expect(changesUrl("bitbucket", "https://bitbucket.org/ws/app", null, to)).toBe(`https://bitbucket.org/ws/app/commits/${to}`);
  });

  it("un from tutto zeri (ramo appena creato) vale come assente", () => {
    expect(changesUrl("github", "https://github.com/acme/shop", "0".repeat(40), to)).toBe(`https://github.com/acme/shop/commit/${to}`);
  });

  it("uno sha non esadecimale non entra nell'URL", () => {
    expect(() => changesUrl("github", "https://github.com/acme/shop", from, "main/../x")).toThrow();
  });
});
