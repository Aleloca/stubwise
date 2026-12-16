import type { StatusFamily, Task } from "../data/model";

// Il BLOCCO VERO nel prototipo (Sviluppo prodotti, fetta 2, 15 dic 2026; piano
// `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`), la stessa regola del
// trigger `tickets_open_blocker` del server:
// - un bloccante è aperto se la sua famiglia non è `closed`;
// - una task è bloccata se lei o un suo ANTENATO (righe `parent`) ha un
//   bloccante aperto, prima i diretti poi l'antenato più vicino;
// - una task bloccata non ENTRA in una famiglia `active` o `closed` da
//   un'altra famiglia (verso todo e fra due stati della stessa famiglia sì).
// Le righe stanno sulla task che le tiene: «A blocca B» è `{ kind: "blocks",
// taskId: B }` su A, «P è padre di C» è `{ kind: "parent", taskId: C }` su P.

export interface OpenBlocker {
  blockerId: string;
  /** L'antenato da cui il blocco è ereditato; null se è diretto. */
  viaId: string | null;
}

const MAX_DEPTH = 50;

/** La task stessa e i suoi antenati (catena dei `parent`), dal più vicino. */
export function selfAndAncestors(taskId: string, all: readonly Task[]): string[] {
  const out = [taskId];
  for (let node = parentOf(taskId, all); node && out.length <= MAX_DEPTH + 1 && !out.includes(node); node = parentOf(node, all)) out.push(node);
  return out;
}

/** Il padre di `taskId` (al più uno), o null. */
function parentOf(taskId: string, all: readonly Task[]): string | null {
  return all.find((t) => t.links.some((l) => l.kind === "parent" && l.taskId === taskId))?.id ?? null;
}

/** Il primo bloccante aperto di `taskId`, suo o di un antenato; null se non è bloccata. */
export function openBlockerOf(taskId: string, all: readonly Task[], familyOf: (task: Task) => StatusFamily | undefined): OpenBlocker | null {
  let node: string | null = taskId;
  for (let depth = 0; node && depth <= MAX_DEPTH; depth++) {
    const current: string = node;
    const blocker = all.find((t) => t.links.some((l) => l.kind === "blocks" && l.taskId === current) && familyOf(t) !== "closed");
    if (blocker) return { blockerId: blocker.id, viaId: depth === 0 ? null : current };
    node = parentOf(current, all);
  }
  return null;
}

/** Il passaggio da una famiglia all'altra è di quelli che il blocco ferma? */
export function entersGuardedFamily(from: StatusFamily | undefined, to: StatusFamily | undefined): boolean {
  return (to === "active" || to === "closed") && to !== from;
}

/**
 * C'è un ciclo fra i legami di `all` (le task di un progetto)? Nella catena
 * dei padri, o nel grafo «aspetta» (X aspetta Y se Y blocca X o un suo
 * antenato): una figlia che blocca il padre è un ciclo. La regola della rotta
 * dei legami del server.
 */
export function linksHaveCycle(all: readonly Task[]): boolean {
  const ancestors = (id: string): string[] => {
    const out: string[] = [];
    let node = parentOf(id, all);
    while (node && out.length <= MAX_DEPTH) {
      if (node === id || out.includes(node)) return [...out, node];
      out.push(node);
      node = parentOf(node, all);
    }
    return out;
  };
  for (const t of all) if (ancestors(t.id).includes(t.id)) return true;
  // X aspetta Y: Y tiene una riga `blocks` verso X o verso un antenato di X.
  const waits = new Map<string, string[]>();
  for (const t of all) {
    const chain = [t.id, ...ancestors(t.id)];
    waits.set(
      t.id,
      all.filter((y) => y.links.some((l) => l.kind === "blocks" && chain.includes(l.taskId))).map((y) => y.id),
    );
  }
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    for (const next of waits.get(from) ?? []) {
      if (next === target) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      if (reaches(next, target, seen)) return true;
    }
    return false;
  };
  return all.some((t) => reaches(t.id, t.id));
}
