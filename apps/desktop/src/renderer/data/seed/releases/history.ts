import type { ReleaseHistoryNoteRecord } from "../../types";
import { daysFromToday } from "../dates";

// Lo STORICO dei rilasci (rilasci unici, 29 nov 2026): le note che il giro
// notturno scriveva nei Docs prima che le note stessero nei rilasci. Sono le
// stesse che prima stavano nello spazio Docs del repository (`docs/spaces.ts`,
// ora senza note), copiate com'erano: il titolo è la versione di allora, il
// testo è Markdown, `significant: false` = cambiamenti minori. Nessun
// rilascio: una nota dello storico vive nella vista Storico della sezione
// Rilasci del progetto.

const night = (days: number) => `${daysFromToday(-days)}T03:00:00Z`;

export const RELEASE_HISTORY: ReleaseHistoryNoteRecord[] = [
  {
    id: "rh-stw-3",
    projectId: "prj-stw",
    repositoryId: "repo-stw",
    title: "0.9.0",
    body: "Stalled tasks now count a task waiting for an answer to Claude.",
    significant: true,
    pageIds: ["doc-stw-stalled", "doc-stw-stall-service"],
    writtenAt: night(4),
    fromSha: null,
    toSha: null,
  },
  {
    id: "rh-stw-2",
    projectId: "prj-stw",
    repositoryId: "repo-stw",
    title: "0.8.3",
    body: "Typos fixed in the notifications guide.",
    significant: false,
    pageIds: ["doc-stw-notifications"],
    writtenAt: night(11),
    fromSha: null,
    toSha: null,
  },
  {
    id: "rh-stw-1",
    projectId: "prj-stw",
    repositoryId: "repo-stw",
    title: "0.8.2",
    body: "The worker pipeline page describes the pull request step.",
    significant: true,
    pageIds: ["doc-stw-worker-pipeline"],
    writtenAt: night(18),
    fromSha: null,
    toSha: null,
  },
  {
    id: "rh-aud-2",
    projectId: "prj-aud",
    repositoryId: "repo-aud",
    title: "2.4.0",
    body: "The call history export page and its background job.",
    significant: true,
    pageIds: ["doc-aud-export", "doc-aud-export-job"],
    writtenAt: night(6),
    fromSha: null,
    toSha: null,
  },
  {
    id: "rh-aud-1",
    projectId: "prj-aud",
    repositoryId: "repo-aud",
    title: "2.3.1",
    body: "Wording of the reminders section.",
    significant: false,
    pageIds: ["doc-aud-callbacks"],
    writtenAt: night(9),
    fromSha: null,
    toSha: null,
  },
];
