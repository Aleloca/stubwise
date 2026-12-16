import { describe, expect, it } from "vitest";
import { withCurrentCode } from "./FormerCodeRedirect";

// L'indirizzo col codice vecchio di un progetto diventa quello col codice
// nuovo (10 dic 2026): il segmento del progetto e i codici degli oggetti.

describe("withCurrentCode", () => {
  it("il segmento /p/<CODICE> e i codici degli oggetti, anche nella query", () => {
    expect(withCurrentCode("/p/BRV2/overview?task=BRV2-12", "BRV2", "BRV3")).toBe("/p/BRV3/overview?task=BRV3-12");
    expect(withCurrentCode("/p/BRV2/releases/BRV2-V3", "BRV2", "BRV3")).toBe("/p/BRV3/releases/BRV3-V3");
    expect(withCurrentCode("/p/BRV2", "BRV2", "BRV3")).toBe("/p/BRV3");
  });

  it("in minuscolo come in maiuscolo (review della #207)", () => {
    expect(withCurrentCode("/p/brv2/overview?task=brv2-12", "BRV2", "BRV3")).toBe("/p/BRV3/overview?task=BRV3-12");
  });

  it("non tocca un codice che contiene quello vecchio, né un altro progetto", () => {
    expect(withCurrentCode("/p/BRV2/overview?task=XBRV2-4&other=BRV23-1", "BRV2", "BRV3")).toBe(
      "/p/BRV3/overview?task=XBRV2-4&other=BRV23-1",
    );
    expect(withCurrentCode("/p/BRV22/overview", "BRV2", "BRV3")).toBe("/p/BRV22/overview");
  });
});
