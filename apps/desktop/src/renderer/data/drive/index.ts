// Il Drive (area 5) come lo espone `api.ts`: `api.drive.<funzione>`. Chi vede
// che cosa lo decide `canSeeDriveFile` (visibility.ts), per letture e
// scritture. Claude legge da `driveFilesForClaude` (reads.ts), che non conta
// aperture.
export {
  getDriveFile,
  getGoogleAccount,
  listGoogleWorkspaces,
  listDriveFiles,
  listDriveFilesForClaude,
  listFolderLinks,
  listMyFolderLinks,
  countDriveReaders,
  listGoogleFiles,
  listGoogleFolders,
  listGoogleOutside,
  searchDrive,
} from "./reads";
export {
  addGoogleFile,
  connectGoogle,
  deleteDriveFile,
  disconnectGoogle,
  driveContentHistory,
  linkFolder,
  recordOpen,
  removeGoogleFile,
  retryExtraction,
  saveAttachmentToDrive,
  setHidden,
  syncFolder,
  unlinkFolder,
  uploadFiles,
  whenDriveIdle,
} from "./writes";
export {
  createDriveFolder,
  deleteDriveFolder,
  listDriveFolderContents,
  listDriveFolders,
  moveDriveFile,
  updateDriveFolder,
} from "./folders";
// Sviluppo prodotti, fetta 5: la madre e il modello del progetto, la cartella del traguardo.
export {
  createMilestoneFolder,
  getProjectDriveSettings,
  setMilestoneFolder,
  unsetMilestoneFolder,
  updateProjectDriveSettings,
} from "./milestoneFolders";
