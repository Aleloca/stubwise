import { act, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setMatchMedia } from "../test/setup";
import { COMPACT_QUERY, useCompact } from "./compact";

// Letti dal disco: sotto vitest un `?raw` di un CSS torna vuoto.
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const stylesCss = read("../styles/index.css");
const indexHtml = read("../index.html");

function Probe() {
  return <p>{useCompact() ? "compact" : "wide"}</p>;
}

describe("la soglia del formato compatto", () => {
  it("useCompact segue la media query, dal vivo", () => {
    render(<Probe />);
    expect(screen.getByText("wide")).toBeInTheDocument();
    act(() => setMatchMedia(COMPACT_QUERY, true));
    expect(screen.getByText("compact")).toBeInTheDocument();
    act(() => setMatchMedia(COMPACT_QUERY, false));
    expect(screen.getByText("wide")).toBeInTheDocument();
  });

  it("la variante CSS `compact:` usa la stessa soglia di COMPACT_QUERY", () => {
    const line = /@custom-variant compact \(@media (.+)\);/.exec(stylesCss);
    expect(line).not.toBeNull();
    expect(line![1]).toBe(COMPACT_QUERY);
  });

  it("il meta viewport copre le aree sicure (viewport-fit=cover)", () => {
    const meta = /<meta name="viewport" content="([^"]+)"/.exec(indexHtml);
    expect(meta?.[1]).toContain("viewport-fit=cover");
  });
});

/**
 * La regola dei campi a 16 px (design, regola 7): sotto, Safari di iPhone
 * ingrandisce la pagina entrando nel campo. Il blocco è marcato nel CSS.
 */
function fieldsBlock(): { media: string; selector: string; before: string } {
  const m = /\/\* campi-16px \*\/\s*@media ([^{]+)\{\s*([^{]+)\{\s*font-size: 16px;\s*\}\s*\}/.exec(stylesCss);
  if (!m) throw new Error("blocco dei campi a 16 px non trovato in styles/index.css");
  return { media: m[1]!.trim(), selector: m[2]!.trim(), before: stylesCss.slice(0, m.index) };
}

describe("i campi a 16 px nel compatto", () => {
  it("la regola sta sotto la stessa soglia di COMPACT_QUERY", () => {
    expect(fieldsBlock().media).toBe(COMPACT_QUERY);
  });

  it("fuori dai layer (vince su text-sm/text-md) e SOLO dentro la media: sopra i 900 px niente cambia", () => {
    const { before, selector } = fieldsBlock();
    // Nessun blocco aperto prima: la regola è al livello più alto, non in un @layer.
    const depth = [...before].reduce((d, c) => d + (c === "{" ? 1 : c === "}" ? -1 : 0), 0);
    expect(depth).toBe(0);
    // Il selettore compare una volta sola nel file: nessuna copia fuori dalla media.
    expect(stylesCss.split(selector).length - 1).toBe(1);
  });

  it("prende i campi piccoli, lascia stare quelli già grandi e i controlli che non si scrivono", () => {
    const { selector } = fieldsBlock();
    document.body.innerHTML = `
      <input id="text" class="text-md" />
      <input id="search" type="search" class="text-sm" />
      <textarea id="small" class="text-md"></textarea>
      <textarea id="title" class="text-xl"></textarea>
      <input id="big" class="text-lg" />
      <div id="editable" contenteditable="true" class="text-md"></div>
      <h1 id="plain" contenteditable="plaintext-only" class="text-md"></h1>
      <h1 id="doctitle" contenteditable="plaintext-only" class="text-[28px] font-semibold"></h1>
      <input id="arb16" class="text-[16px]" />
      <input id="arb13" class="text-[13px]" />
      <input id="arbcolor" class="text-md text-[color:var(--ink)]" />
      <div id="frozen" contenteditable="false" class="text-md"></div>
      <select id="select" class="text-sm"></select>
      <input id="check" type="checkbox" />
      <input id="radio" type="radio" />
      <input id="button" type="button" />
    `;
    const hit = (id: string) => document.getElementById(id)!.matches(selector);
    for (const id of ["text", "search", "small", "editable", "plain", "select", "arb13", "arbcolor"]) expect(hit(id), id).toBe(true);
    for (const id of ["title", "big", "doctitle", "arb16", "frozen", "check", "radio", "button"]) expect(hit(id), id).toBe(false);
    document.body.innerHTML = "";
  });
});

describe("i riquadri che scorrono di lato", () => {
  it("sono posizionati: un figlio assoluto (uno sr-only) non allarga la pagina", () => {
    expect(stylesCss).toMatch(/\[data-scroll-x\]\s*\{\s*position:\s*relative;\s*\}/);
  });
});

