import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrototypeBox } from "./shared";

/**
 * Il riquadro «Prototype only» (comandi e note del prototipo: codici di
 * prova, simulazioni) non compare MAI fuori dal modo prototype (1° dic 2026:
 * in produzione si vedeva nel popup del codice dell'authenticator). Lo decide
 * il riquadro stesso, non ogni pagina che lo usa.
 */
describe("PrototypeBox", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("nel prototype si vede, col suo titolo e il contenuto", () => {
    render(<PrototypeBox><p>codice di prova 123456</p></PrototypeBox>);
    expect(screen.getByText("codice di prova 123456")).toBeInTheDocument();
    expect(document.querySelector("[data-prototype-only]")).not.toBeNull();
  });

  it("nella build app non c'è, né il contenuto", () => {
    vi.stubEnv("VITE_STUBWISE_BUILD", "app");
    const { container } = render(<PrototypeBox><p>codice di prova 123456</p></PrototypeBox>);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByText("codice di prova 123456")).toBeNull();
  });
});
