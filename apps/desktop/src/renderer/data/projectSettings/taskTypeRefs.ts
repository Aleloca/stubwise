import { state } from "../store";

// I tipi di task del progetto letti dalle scritture delle task (Sviluppo prodotti, fetta 1a,
// 14 dic 2026). Sta a parte da `taskTypes.ts` perché quello importa
// `common.ts` (la riconferma e il caveau): le mutazioni delle task leggono
// solo lo stato. Come `clientRefs.ts`.

/** È un tipo VIVO di quel progetto? (`invalid_task_type` sul server altrimenti.) */
export function isLiveTaskTypeOf(projectId: string, taskTypeId: string): boolean {
  return state.projectTaskTypes.some((t) => t.id === taskTypeId && t.projectId === projectId && t.archivedAt === null);
}

/** Il nome di un tipo (anche archiviato), per la cronologia. */
export const taskTypeName = (id: string): string | undefined => state.projectTaskTypes.find((t) => t.id === id)?.name;
