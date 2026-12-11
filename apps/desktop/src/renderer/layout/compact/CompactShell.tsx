import { useRouterState } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { useInstanceChanges } from "../../data/queries";
import { FormerCodeRedirect } from "../FormerCodeRedirect";
import { IntegrationGate, WorkRowHosts } from "../Hosts";
import { useShortcuts } from "../useShortcuts";
import { CompactTabBar } from "./CompactTabBar";
import { CompactTopBar } from "./CompactTopBar";
import { ProjectMore, ProjectSectionPills, ProjectTitle, projectCodeOf } from "./ProjectSectionPills";
import { useSoftKeyboard } from "./useSoftKeyboard";

/** Altezze della testata e della barra in basso, aree sicure comprese. */
const TOP = "calc(2.75rem + 1px + env(safe-area-inset-top))";
const BOTTOM = "calc(3.5rem + 1px + env(safe-area-inset-bottom))";

/**
 * Il guscio del formato compatto (sotto i 900 px, design «Il guscio
 * compatto»): una colonna sola — testata, pagina a tutta larghezza, barra
 * in basso — con gli stessi host del guscio largo. I pannelli a tutto
 * schermo stanno fra testata e barra (`--compact-top`/`--compact-bottom`);
 * la barra sparisce con la tastiera aperta. Gli host globali (`GlobalHosts`)
 * li monta `AppLayout`, fuori dai due gusci.
 */
export function CompactShell() {
  // Quello che il binario fa oltre a disegnarsi: le tessere che si
  // aggiornano col lavoro di Claude, le scorciatoie (una tastiera esterna).
  useInstanceChanges();
  useShortcuts();
  const keyboard = useSoftKeyboard();
  const code = useRouterState({ select: (s) => projectCodeOf(s.location.pathname) });
  const vars = {
    "--compact-top": TOP,
    "--compact-bottom": keyboard ? "0px" : BOTTOM,
  } as CSSProperties;
  return (
    <div data-shell="compact" style={vars} className="flex h-full flex-col bg-ground text-ink">
      <FormerCodeRedirect />
      {code ? (
        <>
          <CompactTopBar title={<ProjectTitle code={code} />} after={<ProjectMore code={code} />} />
          <ProjectSectionPills code={code} />
        </>
      ) : (
        <CompactTopBar />
      )}
      <div data-zone="work-row" className="relative flex min-h-0 min-w-0 flex-1">
        <main
          data-zone="work"
          className="min-w-0 flex-1 overflow-auto pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
        >
          <IntegrationGate />
        </main>
        <WorkRowHosts />
      </div>
      {!keyboard && <CompactTabBar />}
    </div>
  );
}
