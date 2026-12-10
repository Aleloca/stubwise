import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useProject } from "../data/queries";

/**
 * Un indirizzo col codice vecchio di un progetto (10 dic 2026): dopo WIL2 →
 * NEW, `#/p/WIL2/overview?task=WIL2-12` apre il progetto (la lettura lo trova
 * fra i codici vecchi) e l'indirizzo si sostituisce con quello nuovo, senza
 * una voce in più nella cronologia. Vale anche per la pagina aperta mentre si
 * cambia il codice dalle impostazioni.
 */
export function FormerCodeRedirect() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const code = /^\/p\/([^/?#]+)/.exec(pathname)?.[1]?.toUpperCase();
  return code ? <Redirect code={code} /> : null;
}

function Redirect({ code }: { code: string }) {
  const router = useRouter();
  const href = useRouterState({ select: (s) => s.location.href });
  const current = useProject(code).data?.code;
  useEffect(() => {
    if (!current || current === code) return;
    void router.navigate({ href: withCurrentCode(href, code, current), replace: true });
  }, [router, href, code, current]);
  return null;
}

/**
 * `href` col codice di progetto `old` sostituito da `current`: il segmento
 * `/p/<CODICE>` e i codici degli oggetti (`OLD-12`, `OLD-R3`, `OLD-V2`…),
 * ovunque nell'indirizzo (anche `?task=OLD-12`), in maiuscolo o minuscolo.
 */
export function withCurrentCode(href: string, old: string, current: string): string {
  // Senza badare a maiuscole e minuscole: `#/p/wil2/…` apre come `#/p/WIL2/…`.
  return href
    .replace(new RegExp(`^/p/${old}(?=[/?#]|$)`, "i"), `/p/${current}`)
    .replace(new RegExp(`(?<![A-Za-z0-9])${old}-(?=[A-Za-z]?\\d)`, "gi"), `${current}-`);
}
