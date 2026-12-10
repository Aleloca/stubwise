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
