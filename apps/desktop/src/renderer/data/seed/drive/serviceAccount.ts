import type { ProjectDriveSettingsRecord, ServiceAccountFolder, ServiceAccountRecord } from "../../types";
import { at } from "./helpers";

// Sviluppo prodotti, fetta 5: il service account Google DELL'ISTANZA, simulato.
// Roberta (full admin) l'ha impostato; è «Gestore contenuti» di un Drive
// condiviso dove MKX ha la sua cartella madre. Le cartelle che vede sono le
// sole che il prototipo sa raggiungere: una madre fuori da qui è
// `parent_unreachable`, una nel «Il mio Drive» di qualcuno
// `parent_not_shared_drive`.

export const SERVICE_ACCOUNT: ServiceAccountRecord = {
  email: "stubwise-drive@example-instance.iam.gserviceaccount.com",
  configuredAt: at(30, "10:00"),
  configuredById: "p-roberta",
};

/** Le cartelle che il service account raggiunge (lato Google, simulato). */
export const SERVICE_ACCOUNT_FOLDERS: ServiceAccountFolder[] = [
  { googleFolderId: "0AMkxSharedProjects2026", name: "MKX – Projects", sharedDrive: true, parentId: null },
  { googleFolderId: "0AStwSharedDeliveries01", name: "STW – Deliveries", sharedDrive: true, parentId: null },
  // Una cartella condivisa col service account dal Drive personale di qualcuno: non è una madre valida.
  { googleFolderId: "1PersonalNotesFolder001", name: "Personal notes", sharedDrive: false, parentId: null },
];

/** Le impostazioni Drive dei progetti: solo MKX ha già la madre e il modello. */
export const PROJECT_DRIVE_SETTINGS: ProjectDriveSettingsRecord[] = [
  {
    projectId: "prj-mkx",
    parentFolderId: "0AMkxSharedProjects2026",
    parentFolderName: "MKX – Projects",
    subfolders: ["Analysis", "Briefs", "Deliverables"],
  },
];
