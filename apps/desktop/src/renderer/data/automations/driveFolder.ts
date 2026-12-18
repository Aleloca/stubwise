import { failed, type EffectOutcome } from "./plans";
import { createMilestoneFolderAs, milestoneDriveFolderOf, planMilestoneFolderAs } from "../drive/milestoneFolders";
import { state, visibleProjectIds } from "../store";
import { can, viewerFor } from "../viewer";

// Sviluppo prodotti, fetta 5 (D3, S5): il passo «crea cartella Google» nel
// prototipo, per l'esecutore (`effects.ts`) e per la prova
// (`simulateExecute.ts`, senza scrivere). Le regole sono quelle del worker
// (`apps/worker/src/automations/effects.ts`, `executeDriveFolder`):
// - solo nel progetto dell'automazione; il proprietario deve avere
//   `drive.manage` lì (ricontrollato a ogni esecuzione: `driveManageLost`);
// - la crea il service account dell'istanza, mai la casella di qualcuno;
// - un traguardo che ha già la cartella: il passo riesce ed espone quella;
// - un rifiuto (madre, service account, traguardo) fa fallire il passo col
//   codice nella motivazione (`driveFolder`, `params.error`);
// - il passo scrive `cartella.url` e `cartella.nome` (i `fields` del motore,
//   sotto la radice fissa `cartella`).

/** I dati in uscita del passo. */
export interface DriveFolderOutputs {
  url: string;
  nome: string;
}

const driveFolderFailure = (error: string): EffectOutcome =>
  failed(error, { code: "driveFolder", params: { error } }, `La cartella Google del traguardo non è stata creata (${error}).`);

/**
 * La cartella del traguardo per il passo: creata (`write`) o solo controllata
 * (la prova). `projectId` null: un'automazione generale, dove il passo non c'è.
 */
export function driveFolderStep(
  owner: string,
  projectId: string | null,
  milestoneId: string,
  write: boolean,
): { ok: true; outputs: DriveFolderOutputs; existing: boolean } | { ok: false; outcome: EffectOutcome } {
  if (!projectId) {
    return { ok: false, outcome: failed("not_available", { code: "notAvailable" }, "«Crea cartella Google» vale solo nel progetto dell'automazione.") };
  }
  if (!visibleProjectIds(owner).has(projectId) || !can(viewerFor(owner), "drive.manage", projectId)) {
    return { ok: false, outcome: failed("permission_lost", { code: "driveManageLost" }, "Permesso perso: il proprietario non gestisce più il Drive del progetto.") };
  }
  const milestone = state.milestones.find((m) => m.id === milestoneId && m.projectId === projectId);
  if (!milestone) return { ok: false, outcome: driveFolderFailure("milestone_not_found") };
  // Un traguardo con la cartella: il passo riesce ed espone quella (S5).
  const existing = milestoneDriveFolderOf(milestone.id);
  if (existing) return { ok: true, outputs: { url: existing.url, nome: existing.name }, existing: true };
  const r = write ? createMilestoneFolderAs(owner, projectId, milestone.id, "automation") : planMilestoneFolderAs(owner, projectId, milestone.id);
  if (!r.ok) return { ok: false, outcome: driveFolderFailure(r.error === "not_found" ? "milestone_not_found" : r.error) };
  if ("folder" in r) return { ok: true, outputs: { url: r.folder.url, nome: r.folder.name }, existing: false };
  // La prova: il link non c'è ancora (nessuna cartella nasce); il nome è quello del traguardo (S2).
  return { ok: true, outputs: { url: "https://drive.google.com/drive/folders/…", nome: milestone.name }, existing: false };
}
