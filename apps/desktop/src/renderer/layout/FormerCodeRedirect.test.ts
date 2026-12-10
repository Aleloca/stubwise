import { describe, expect, it } from "vitest";
import { withCurrentCode } from "./FormerCodeRedirect";

// L'indirizzo col codice vecchio di un progetto diventa quello col codice
// nuovo (10 dic 2026): il segmento del progetto e i codici degli oggetti.

describe("withCurrentCode", () => {
  it("il segmento /p/<CODICE> e i codici degli oggetti, anche nella query", () => {
    expect(withCurrentCode("/p/WIL2/overview?task=WIL2-12", "WIL2", "WIL3")).toBe("/p/WIL3/overview?task=WIL3-12");
    expect(withCurrentCode("/p/WIL2/releases/WIL2-V3", "WIL2", "WIL3")).toBe("/p/WIL3/releases/WIL3-V3");
    expect(withCurrentCode("/p/WIL2", "WIL2", "WIL3")).toBe("/p/WIL3");
  });

  it("in minuscolo come in maiuscolo (review della #207)", () => {
    expect(withCurrentCode("/p/wil2/overview?task=wil2-12", "WIL2", "WIL3")).toBe("/p/WIL3/overview?task=WIL3-12");
  });

  it("non tocca un codice che contiene quello vecchio, né un altro progetto", () => {
    expect(withCurrentCode("/p/WIL2/overview?task=XWIL2-4&other=WIL23-1", "WIL2", "WIL3")).toBe(
      "/p/WIL3/overview?task=XWIL2-4&other=WIL23-1",
    );
    expect(withCurrentCode("/p/WIL22/overview", "WIL2", "WIL3")).toBe("/p/WIL22/overview");
  });
});
