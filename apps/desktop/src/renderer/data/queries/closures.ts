import { useQuery } from "@tanstack/react-query";
import * as api from "@backend/api";
// L'import circolare con `../queries` è innocuo: gli helper si usano solo
// dentro le funzioni, mai al caricamento del modulo.
import { REQUEST_AREAS, TASK_AREAS, useInvalidate, useSessionPersonId } from "../queries";

// Le chiusure automatiche in Home (design 2026-11-30): le card «Sembra fatta:
// chiudere?» di Decide e il blocco «Chiuse da sole».

const AREA = "closures";

export function useClosureSuggestions() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, AREA, "suggested"] as const,
    queryFn: () => api.closures.listClosureSuggestions(),
  });
}

export function useAutoClosures() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, AREA, "applied"] as const,
    queryFn: () => api.closures.listAutoClosures(),
  });
}

/**
 * «Chiudi», «Lascia aperta», «Riapri»: alla fine si rileggono le chiusure e
 * tutto ciò che una voce chiusa o riaperta sposta (task, richieste, Home).
 * Anche dopo un 409: la card cambiata sparisce, o si mostra com'è adesso.
 */
export function useClosureDecide() {
  // `mail`: una proposta della posta riaperta torna da decidere nella Posta.
  const invalidate = useInvalidate([AREA, ...TASK_AREAS, ...REQUEST_AREAS, "personalHome", "mail"]);
  const settle = async <R,>(call: Promise<R>): Promise<R> => {
    try {
      return await call;
    } finally {
      await invalidate();
    }
  };
  return {
    confirm: (id: string) => settle(api.closures.confirmClosure(id)),
    dismiss: (id: string) => settle(api.closures.dismissClosure(id)),
    reopen: (id: string) => settle(api.closures.reopenClosure(id)),
  };
}
