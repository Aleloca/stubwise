import { describe, expect, it } from "vitest";
import { normalizeAddress, parseAddressList } from "./email-address.js";

describe("normalizeAddress", () => {
  it("estrae l'indirizzo da un header con nome visualizzato e lo mette in minuscolo", () => {
    expect(normalizeAddress("Mario Rossi <Mario.Rossi@Acme.COM>")).toBe("mario.rossi@acme.com");
    expect(normalizeAddress("  BARE@Acme.com ")).toBe("bare@acme.com");
    expect(normalizeAddress('"Rossi, Mario" <m@acme.com>')).toBe("m@acme.com");
  });

  it("restituisce stringa vuota per un valore che non contiene un indirizzo", () => {
    expect(normalizeAddress("")).toBe("");
    expect(normalizeAddress("   ")).toBe("");
  });
});

describe("parseAddressList", () => {
  it("spezza un header To/Cc rispettando le virgole dentro i nomi fra virgolette", () => {
    expect(parseAddressList('"Rossi, Mario" <m@acme.com>, Anna <a@acme.com>')).toEqual([
      "m@acme.com",
      "a@acme.com",
    ]);
  });

  it("ignora le voci vuote e i doppioni", () => {
    expect(parseAddressList("a@acme.com, , A@ACME.COM")).toEqual(["a@acme.com"]);
  });

  it("su un header assente o vuoto restituisce una lista vuota", () => {
    expect(parseAddressList(undefined)).toEqual([]);
    expect(parseAddressList("")).toEqual([]);
  });
});
