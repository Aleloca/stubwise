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

/**
 * Quante voci indietro sta la più vicina uguale a `href` (1 = quella prima), o
 * null se la traccia non ce l'ha. Lista → task A → task B: il genitore di B è
 * due voci indietro, e tornarci con `go(-2)` non lascia A dietro.
 */
export function stepsBackTo(router: AnyRouter, href: string): number | null {
  const trail = trails.get(router);
  if (!trail) return null;
  for (let k = trail.index - 1; k >= 0; k--) {
    const entry = trail.entries.get(k);
    if (entry === undefined) return null;
    if (entry === href) return trail.index - k;
  }
  return null;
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
      const steps = stepsBackTo(router, target);
      if (trail && steps !== null) {
        trail.backPending = true;
        if (steps === 1) router.history.back();
        else router.history.go(-steps);
        return;
      }
      void navigate({ ...parent, replace: true } as never);
    },
    [compact, navigate, router],
  );
}
