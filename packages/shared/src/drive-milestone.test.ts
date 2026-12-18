import { describe, expect, it } from "vitest";
import { checkSubfolderTemplate, parseDriveFolderLink } from "./drive-milestone.js";

/** Sviluppo prodotti, fetta 5: il link della madre (D2) e il modello delle sottocartelle (S3). */

const ID = "1AbCdEfGhIjKlMnOpQrStUv";

describe("parseDriveFolderLink", () => {
  it.each([
    [`https://drive.google.com/drive/folders/${ID}`],
    [`https://drive.google.com/drive/u/0/folders/${ID}?usp=sharing`],
    [`https://drive.google.com/drive/u/1/folders/${ID}/`],
    [`https://drive.google.com/open?id=${ID}`],
    [`  ${ID}  `],
  ])("%s → l'id", (input) => {
    expect(parseDriveFolderLink(input)).toBe(ID);
  });

  it.each([
    ["un altro sito", `https://example.com/drive/folders/${ID}`],
    ["un documento", "https://docs.google.com/document/d/abc/edit"],
    ["testo", "la cartella dei prodotti"],
    ["vuoto", ""],
    ["un id troppo corto", "abc"],
  ])("%s → null", (_, input) => {
    expect(parseDriveFolderLink(input)).toBeNull();
  });
});

describe("checkSubfolderTemplate", () => {
  it("tiene i nomi, senza gli spazi ai bordi", () => {
    expect(checkSubfolderTemplate([" Analisi ", "Documenti", "Offerte"])).toEqual({ ok: true, names: ["Analisi", "Documenti", "Offerte"] });
    expect(checkSubfolderTemplate([])).toEqual({ ok: true, names: [] });
  });

  it.each([
    ["più di 20", Array.from({ length: 21 }, (_, i) => `C${i}`), "too_many", 20],
    ["un nome vuoto", ["Analisi", "  "], "empty_name", 1],
    ["un nome troppo lungo", ["x".repeat(101)], "name_too_long", 0],
    ["una barra", ["Analisi/Interviste"], "slash_in_name", 0],
    ["un doppione senza maiuscole", ["Offerte", "offerte"], "duplicate_name", 1],
  ] as const)("%s → %s", (_, names, error, index) => {
    expect(checkSubfolderTemplate(names)).toEqual({ ok: false, error, index });
  });
});
