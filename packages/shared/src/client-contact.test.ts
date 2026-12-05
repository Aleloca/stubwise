import { describe, expect, it } from "vitest";
import { normalizeClientContact, PUBLIC_EMAIL_DOMAINS } from "./client-contact.js";

// I contatti di un cliente di progetto (fetta 2 di clienti e cartelle del
// Drive, 4 dic 2026): normalizzati in UN posto, server e finto.

describe("normalizeClientContact", () => {
  it("un dominio: senza spazi, senza «@» iniziale, minuscolo", () => {
    expect(normalizeClientContact("domain", " @Acme.IT ")).toEqual({ ok: true, value: "acme.it" });
    expect(normalizeClientContact("domain", "mail.acme.co.uk")).toEqual({ ok: true, value: "mail.acme.co.uk" });
  });

  it("un dominio con schema, porta, percorso o senza punto è `invalid`", () => {
    for (const raw of ["https://acme.it/x", "acme.it/x", "acme.it:8080", "acme", "", "  ", "a b.it", "mario@acme.it", "acme..it", ".acme.it", "acme.it."]) {
      expect(normalizeClientContact("domain", raw), raw).toEqual({ ok: false, error: "invalid" });
    }
  });

  it("un dominio pubblico è `public_domain`, anche scritto male", () => {
    expect(normalizeClientContact("domain", "gmail.com")).toEqual({ ok: false, error: "public_domain" });
    expect(normalizeClientContact("domain", " @GMAIL.com")).toEqual({ ok: false, error: "public_domain" });
    expect(normalizeClientContact("domain", "libero.it")).toEqual({ ok: false, error: "public_domain" });
  });

  it("un'email: minuscola; su un dominio pubblico è AMMESSA (una persona sola)", () => {
    expect(normalizeClientContact("email", "Mario@Gmail.com")).toEqual({ ok: true, value: "mario@gmail.com" });
    expect(normalizeClientContact("email", " anna.rossi@Acme.it ")).toEqual({ ok: true, value: "anna.rossi@acme.it" });
  });

  it("un'email senza «@» o senza un dominio col punto è `invalid`", () => {
    for (const raw of ["mario", "mario@", "@acme.it", "mario@acme", "ma rio@acme.it", "a@b@acme.it"]) {
      expect(normalizeClientContact("email", raw), raw).toEqual({ ok: false, error: "invalid" });
    }
  });

  it("l'elenco dei domini pubblici è chiuso e in minuscolo", () => {
    expect(PUBLIC_EMAIL_DOMAINS).toContain("gmail.com");
    expect(PUBLIC_EMAIL_DOMAINS).toContain("pec.it");
    expect(PUBLIC_EMAIL_DOMAINS.every((d) => d === d.toLowerCase())).toBe(true);
    expect(PUBLIC_EMAIL_DOMAINS).toHaveLength(34);
  });
});
