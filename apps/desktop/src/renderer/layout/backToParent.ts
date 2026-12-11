import { useNavigate, useRouter, type AnyRouter, type NavigateOptions } from "@tanstack/react-router";
import { useCallback } from "react";
import { useCompact } from "./compact";

/**
 * Chiudere un livello nel formato compatto (design, «Il ‹ e il gesto
 * indietro di iOS»): se la voce precedente della cronologia è proprio il
 * livello sopra — il caso normale, aperto da una lista — si torna indietro
 * (`history.back()`), così lo scorrimento dal bordo dopo la chiusura non
 * riapre il pannello; altrimenti (link condiviso, pagina aperta
 * direttamente) si va al livello sopra SOSTITUENDO la voce, senza
 * aggiungerne una. Sopra la soglia niente cambia: la navigazione di sempre.
 *
 * Per sapere qual è la voce precedente il router ricorda l'indirizzo di ogni
 * voce per il suo indice (`__TSR_index` dello stato della cronologia):
 * avanti e indietro restano giusti, e una navigazione nuova taglia le voci
 * che stavano davanti.
 */
interface Trail {
  entries: Map<number, string>;
  index: number;
  /** Un «indietro» chiesto e non ancora arrivato (il popstate del browser è asincrono). */
  backPending: boolean;
}

const trails = new WeakMap<AnyRouter, Trail>();
const INDEX_KEY = "__TSR_index";

function indexOf(router: AnyRouter): number {
  const state = router.history.location.state as Record<string, unknown> | undefined;
  const n = state?.[INDEX_KEY];
  return typeof n === "number" ? n : 0;
}

/** Registra la traccia sul router; restituisce la funzione che la toglie. */
export function trackNavigation(router: AnyRouter): () => void {
  const trail: Trail = { entries: new Map(), index: indexOf(router), backPending: false };
  trail.entries.set(trail.index, router.history.location.href);
  trails.set(router, trail);
  const unsubscribe = router.history.subscribe(({ action }: { action: { type: string } }) => {
    const index = indexOf(router);
    if (action.type === "PUSH") {
      for (const k of [...trail.entries.keys()]) if (k > index) trail.entries.delete(k);
    }
    trail.index = index;
    trail.backPending = false;
    trail.entries.set(index, router.history.location.href);
  });
  return () => {
    unsubscribe();
    trails.delete(router);
  };
}

/** L'indirizzo della voce prima di quella corrente, se il router lo sa. */
export function previousHref(router: AnyRouter): string | null {
  const trail = trails.get(router);
  if (!trail) return null;
  return trail.entries.get(trail.index - 1) ?? null;
}

/**
 * La chiusura di un livello: riceve la destinazione che l'host già calcola
 * (di solito «lo stesso indirizzo senza il parametro del pannello»).
 */
export function useCloseToParent(): (parent: NavigateOptions) => void {
  const router = useRouter();
  const navigate = useNavigate();
  const compact = useCompact();
  return useCallback(
    (parent: NavigateOptions) => {
      if (!compact) {
        void navigate(parent as never);
        return;
      }
      const trail = trails.get(router);
      // Un secondo tocco (o una seconda chiusura nello stesso giro) prima che
      // il primo «indietro» sia arrivato tornerebbe indietro di DUE voci,
      // fino a uscire dall'app: si ignora.
      if (trail?.backPending) return;
      const target = router.buildLocation(parent as never).href;
      if (trail && previousHref(router) === target) {
        trail.backPending = true;
        router.history.back();
        return;
      }
      void navigate({ ...parent, replace: true } as never);
    },
    [compact, navigate, router],
  );
}
