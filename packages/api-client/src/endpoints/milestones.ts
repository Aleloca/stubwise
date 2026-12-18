import {
  customFieldDraftsViewSchema,
  milestoneActivityViewSchema,
  milestoneDriveFolderSchema,
  milestoneSchema,
  milestoneWithCountsSchema,
} from "@stubwise/shared";
import type {
  CustomFieldDraftsView,
  CustomFieldValueEntry,
  Milestone,
  MilestoneActivityView,
  MilestoneDraft,
  MilestoneDriveFolder,
  MilestonePatch,
  MilestoneWithCounts,
  Reader,
} from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg } from "../query.js";
import { z } from "zod";

const createdDriveFolderSchema = z.object({ folder: milestoneDriveFolderSchema, existing: z.boolean() });

/**
 * I traguardi (milestone) di un progetto, sulle rotte esistenti
 * `/api/milestones` (integrazione area 2, fetta 4). L'elenco di un progetto è
 * `projects.milestones(projectId)`. Il permesso delle scritture è
 * `tickets.edit` nel progetto, lo stesso del prototipo. Il «chiuso» del
 * prototipo è `status: "closed"` (e `closedAt` lo scrive il server).
 */
export function createMilestonesEndpoints(request: ApiRequest) {
  return {
    get(id: string): Promise<Reader<MilestoneWithCounts>> {
      return request("GET", `/api/milestones/${seg(id)}`, undefined, milestoneWithCountsSchema);
    },
    /**
     * Sviluppo prodotti, fetta 4.1 (P1): `customFields` facoltativo, scritti nella stessa
     * transazione della creazione (un valore che non va: 400 e niente
     * traguardo); così «traguardo creato» delle automazioni li vede.
     */
    create(body: MilestoneDraft & { customFields?: CustomFieldValueEntry[] }): Promise<Reader<Milestone>> {
      return request("POST", "/api/milestones", body, milestoneSchema);
    },
    /** Una patch: gli assenti restano invariati; `status` chiude e riapre. */
    update(id: string, patch: MilestonePatch): Promise<Reader<MilestoneWithCounts>> {
      return request("PATCH", `/api/milestones/${seg(id)}`, patch, milestoneWithCountsSchema);
    },
    /** 204; le task del traguardo restano, senza traguardo. */
    remove(id: string): Promise<void> {
      return request("DELETE", `/api/milestones/${seg(id)}`);
    },
    /** Sviluppo prodotti, fetta 1d: scrive i valori dei campi per chiave, tutto o niente (null toglie). */
    setFields(id: string, values: CustomFieldValueEntry[]): Promise<Reader<MilestoneWithCounts>> {
      return request("PATCH", `/api/milestones/${seg(id)}/fields`, { values }, milestoneWithCountsSchema);
    },
    /** Il contenuto delle bozze (valore, fonti, stima): non fidato finché nessuno lo conferma. */
    fieldDrafts(id: string): Promise<Reader<CustomFieldDraftsView>> {
      return request("GET", `/api/milestones/${seg(id)}/fields/drafts`, undefined, customFieldDraftsViewSchema);
    },
    /** Conferma le bozze delle chiavi date (tutte senza, o con un elenco vuoto). */
    confirmFieldDrafts(id: string, keys?: string[]): Promise<Reader<MilestoneWithCounts>> {
      return request("POST", `/api/milestones/${seg(id)}/fields/confirm`, keys?.length ? { keys } : {}, milestoneWithCountsSchema);
    },
    /** Scarta le bozze delle chiavi date (tutte senza); i valori confermati restano. */
    discardFieldDrafts(id: string, keys?: string[]): Promise<Reader<MilestoneWithCounts>> {
      return request("POST", `/api/milestones/${seg(id)}/fields/discard`, keys?.length ? { keys } : {}, milestoneWithCountsSchema);
    },
    /**
     * Sviluppo prodotti, fetta 5: crea la cartella Google del traguardo col
     * service account dell'istanza (`drive.manage`). 201 con `existing:
     * false` = creata adesso; 200 con `existing: true` = il traguardo aveva
     * già una cartella (anche collegata a mano: `folder.viaServiceAccount` è
     * quello vero) e non se ne crea un'altra. 409 `parent_not_set`,
     * `creation_in_progress` e quelli della madre; 502 `google_failed`,
     * `token_failed`.
     */
    createDriveFolder(projectId: string, milestoneId: string): Promise<Reader<{ folder: MilestoneDriveFolder; existing: boolean }>> {
      return request("POST", `/api/projects/${seg(projectId)}/milestones/${seg(milestoneId)}/drive-folder`, undefined, createdDriveFolderSchema);
    },
    /** Lega (o sposta qui) una cartella già collegata al progetto; 409 `milestone_has_folder`. */
    setDriveFolder(projectId: string, milestoneId: string, folderLinkId: string): Promise<Reader<MilestoneDriveFolder>> {
      return request("PUT", `/api/projects/${seg(projectId)}/milestones/${seg(milestoneId)}/drive-folder`, { folderLinkId }, milestoneDriveFolderSchema);
    },
    /** Slega: la cartella resta collegata al progetto. */
    unsetDriveFolder(projectId: string, milestoneId: string): Promise<void> {
      return request("DELETE", `/api/projects/${seg(projectId)}/milestones/${seg(milestoneId)}/drive-folder`);
    },
    /** La storia del traguardo: per ora i cambi dei campi confermati. */
    activity(id: string): Promise<Reader<MilestoneActivityView>> {
      return request("GET", `/api/milestones/${seg(id)}/activity`, undefined, milestoneActivityViewSchema);
    },
  };
}
