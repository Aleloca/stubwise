import { state } from "../store";

// I clienti di progetto letti dalle scritture di task e richieste (fetta 2
// di clienti e cartelle del Drive, 4 dic 2026). Sta a parte da `clients.ts`
// perché quello importa `common.ts` (la riconferma e il caveau): le
// mutazioni delle task leggono solo lo stato.

/** È un cliente VIVO di quel progetto? (`invalid_client` sul server altrimenti.) */
export function isLiveClientOf(projectId: string, clientId: string): boolean {
  return state.projectClients.some(
    (c) => c.id === clientId && c.projectId === projectId && c.archivedAt === null,
  );
}

/** Il nome di un cliente (anche archiviato), per la cronologia. */
export const clientName = (id: string): string | undefined =>
  state.projectClients.find((c) => c.id === id)?.name;
