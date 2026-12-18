import { useQuery } from "@tanstack/react-query";
import * as api from "@backend/api";
// L'import circolare con `../queries` è innocuo: gli helper si usano solo
// dentro le funzioni, mai al caricamento del modulo.
import { useSessionPersonId, useWrite } from "../queries";

// Sviluppo prodotti, fetta 5: il service account Google dell'istanza
// (Amministrazione → Google Workspace), la madre e il modello del Drive del
// progetto (Progetto → Settings → Drive) e la cartella del traguardo.

/** Le scritture d'istanza rileggono l'istanza e il registro (come le app Google). */
const SERVICE_ACCOUNT_AREAS: readonly string[] = ["instance", "changelog", "projectSettings"];
/** La madre e il modello: le impostazioni del progetto e il registro. */
const DRIVE_SETTINGS_AREAS: readonly string[] = ["projectSettings", "changelog"];
/** La cartella del traguardo: i traguardi, il Drive (le cartelle collegate) e il registro. */
const MILESTONE_FOLDER_AREAS: readonly string[] = ["milestones", "drive", "changelog"];

/** Il service account (errore `forbidden` senza `integrations.manage`): mai la chiave. */
export function useGoogleServiceAccount() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "google-service-account"] as const,
    queryFn: () => api.instance.getGoogleServiceAccount(),
  });
}

/** Imposta la chiave (+R): la chiave sta negli argomenti, la cache delle mutazioni non la tiene. */
export function useSetGoogleServiceAccount() {
  return useWrite((key: string) => api.instance.setGoogleServiceAccount(key), SERVICE_ACCOUNT_AREAS, { secret: true });
}

/** Toglie la chiave (+R). */
export function useRemoveGoogleServiceAccount() {
  return useWrite(() => api.instance.removeGoogleServiceAccount(), SERVICE_ACCOUNT_AREAS);
}

/** La madre, il modello e lo stato del service account di un progetto. */
export function useProjectDriveSettings(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "drive", projectId] as const,
    queryFn: () => api.drive.getProjectDriveSettings(projectId),
  });
}

/** Cambia madre e modello (`project.settings.manage`). */
export function useUpdateProjectDriveSettings() {
  return useWrite(
    ({ projectId, patch }: { projectId: string; patch: { parentFolder?: string | null; subfolders?: string[] } }) =>
      api.drive.updateProjectDriveSettings(projectId, patch),
    DRIVE_SETTINGS_AREAS,
  );
}

/** «Create Google folder» sul traguardo (`drive.manage`). */
export function useCreateMilestoneFolder() {
  return useWrite(
    ({ projectId, milestoneId }: { projectId: string; milestoneId: string }) => api.drive.createMilestoneFolder(projectId, milestoneId),
    MILESTONE_FOLDER_AREAS,
  );
}

/** Lega (o sposta su questo traguardo) una cartella già collegata al progetto. */
export function useSetMilestoneFolder() {
  return useWrite(
    ({ projectId, milestoneId, folderLinkId }: { projectId: string; milestoneId: string; folderLinkId: string }) =>
      api.drive.setMilestoneFolder(projectId, milestoneId, folderLinkId),
    MILESTONE_FOLDER_AREAS,
  );
}

/** Slega la cartella dal traguardo: resta collegata al progetto. */
export function useUnsetMilestoneFolder() {
  return useWrite(
    ({ projectId, milestoneId }: { projectId: string; milestoneId: string }) => api.drive.unsetMilestoneFolder(projectId, milestoneId),
    MILESTONE_FOLDER_AREAS,
  );
}
