import { useRouterState } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { useAutomationsLiveRefresh } from "../data/queries";
import { applyPlatformAttribute } from "../platform/platform";
import { useClaudeBeside } from "./claudePanel/panelEvents";
import { Column } from "./Column";
import { useCompact } from "./compact";
import { CompactShell } from "./compact/CompactShell";
import { FormerCodeRedirect } from "./FormerCodeRedirect";
import { GlobalHosts, IntegrationGate, WorkRowHosts } from "./Hosts";
import { Rail } from "./Rail";
import { DOCKED_PANEL_QUERY } from "./useDetailPanel";
import { useMediaQuery } from "./useMediaQuery";
import { useMenuEvents } from "./useMenuEvents";
import { useClockRefresh } from "../data/clock";

/**
 * Tre zone: binario | colonna | area di lavoro. Nella terza, accanto alla
 * pagina, il pannello della task (`?task=`): affiancato occupa la sua
 * larghezza, sovrapposto copre la pagina. Il dialogo «New task» (`?newTask=1`)
 * si apre sopra qualunque route, come «New request» (`?newRequest=`). Nelle richieste di
 * un progetto, `?request=` apre il pannello della richiesta al posto di quello della task;
 * nell'Overview, `?brief=` quello di lettura del brief; ovunque, `?file=` quello di un
 * file del Drive.
 *
 * Sotto i 900 px (`useCompact`) al posto delle tre zone c'è il guscio
 * compatto (`CompactShell`: testata, pagina, barra in basso), con gli
 * stessi host (`Hosts.tsx`). Il passaggio è dal vivo e l'indirizzo resta.
 *
 * `GlobalHosts` (Claude, dialoghi, palette, notifiche: tutti `fixed`) sta
 * FUORI dai due gusci, nella stessa posizione dell'albero: ruotare il
 * telefono non li smonta, quindi Claude resta aperto col suo testo (tappa 2).
 */
export function AppLayout() {
  useMenuEvents();
  // Al cambio di settimana (orologio della build app) task e pianificazione si rileggono.
  useClockRefresh();
  useAutomationsLiveRefresh();
  // Prima del primo disegno: le testate su Windows riservano i controlli finestra.
  useLayoutEffect(applyPlatformAttribute, []);
  // Il costruttore delle automazioni (shape automation-builder.md [A 4]):
  // sotto i 1200 px la colonna si chiude, così flusso e pannello hanno spazio;
  // la prova (automation-test.md §6) è una sua modalità, e fa lo stesso.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const wide = useMediaQuery(DOCKED_PANEL_QUERY);
  // Area 10b (D2, [AU 12]): arrivando dal riquadro di Claude sulla prova, la
  // colonna si chiude anche a 1440 (la pagina della prova lascia al riquadro la
  // sua larghezza: il flusso gli sta accanto, non sotto, claude-automations §6).
  const beside = useClaudeBeside();
  const compact = useCompact();
  return (
    <>
      {compact ? <CompactShell /> : <WideShell pathname={pathname} wide={wide} beside={beside} />}
      <GlobalHosts />
    </>
  );
}

/** Le tre zone del guscio largo. */
function WideShell({ pathname, wide, beside }: { pathname: string; wide: boolean; beside: number }) {
  const noColumn = (!wide && /^\/automations\/[^/]+\/(edit|test)$/.test(pathname)) || beside > 0;
  return (
    <div
      data-column={noColumn ? "closed" : undefined}
      className={`grid h-full ${noColumn ? "grid-cols-[64px_minmax(0,1fr)]" : "grid-cols-[64px_240px_minmax(0,1fr)]"} grid-rows-[minmax(0,1fr)] bg-ground pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink`}
    >
      <FormerCodeRedirect />
      <Rail />
      {!noColumn && <Column />}
      <div data-zone="work-row" className="relative flex min-h-0 min-w-0">
        <main data-zone="work" className="min-w-0 flex-1 overflow-auto">
          <IntegrationGate />
        </main>
        <WorkRowHosts />
      </div>
    </div>
  );
}
