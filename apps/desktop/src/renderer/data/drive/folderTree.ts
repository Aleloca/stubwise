import { state } from "../store";
import type { DriveFolder } from "../types";

// L'albero delle cartelle native del Drive (cartelle del Drive, 4 dic 2026):
// letture pure sullo stato, condivise da `reads.ts` (il percorso sulla riga)
// e `folders.ts` (le scritture). Stanno qui per non far importare a vicenda
// quei due moduli.

/** Una cartella viva per id (un'eliminata non c'è più). */
export const driveFolderById = (id: string): DriveFolder | undefined =>
  state.driveFolders.find((f) => f.id === id);

/** Dalla radice alla cartella, radice del Drive esclusa. */
export function driveFolderChain(id: string | null): DriveFolder[] {
  const chain: DriveFolder[] = [];
  const seen = new Set<string>();
  let at = id === null ? undefined : driveFolderById(id);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    chain.unshift(at);
    at = at.parentId === null ? undefined : driveFolderById(at.parentId);
  }
  return chain;
}

/** Il percorso di una cartella («Contratti/2026»); null alla radice. */
export function driveFolderPathOf(id: string | null): string | null {
  if (id === null) return null;
  const chain = driveFolderChain(id);
  return chain.length === 0 ? null : chain.map((f) => f.name).join("/");
}

/** Il livello di una cartella: una alla radice è al livello 1 (null = la radice, 0). */
export const driveFolderDepth = (id: string | null): number => driveFolderChain(id).length;

/** L'altezza del sottoalbero: 1 per una cartella senza sottocartelle. */
export function driveFolderHeight(id: string): number {
  const children = state.driveFolders.filter((f) => f.parentId === id);
  return 1 + Math.max(0, ...children.map((c) => driveFolderHeight(c.id)));
}

/** La cartella e tutte le sue discendenti vive. */
export function driveFolderSubtree(id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of state.driveFolders) {
      if (f.parentId !== null && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}
