/** Il nome e le iniziali di una persona nell'app nuova (integrazione area 2). */

export { personName } from "@stubwise/notifications";

/** Due iniziali del nome: le prime lettere delle prime due parole, o le prime due lettere. */
export function initialsOf(name: string): string {
  const parts = name.split(/[\s._-]+/u).filter((p) => p.length > 0);
  const letters = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
}
