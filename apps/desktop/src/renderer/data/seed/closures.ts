import type { ClosureDef } from "../closures/types";
import type { ActivityEntry } from "../types";
import { CLOCK_START } from "./dates";
import { PROJECTS } from "./projects";
import { PROJECT_STATUSES, statusIdOf } from "./statuses";
import { TASKS } from "./tasks";

// Le chiusure automatiche nel prototipo (30 nov 2026, design §2.4 e §5):
// le card «Sembra fatta: chiudere?» — per Laura STW-5, che il rilascio STW-V2
// dice risolta; per Giulia OLV-1 e la richiesta OLV-R1, che una mail del
// cliente dice fatte — e una
// chiusura AUTOMATICA di ieri, MKX-1 (una mail del thread dice che è fatta),
// col suo «Riapri» nel blocco «Chiuse da sole» e la notifica `closure.applied`.
// E una card del CONTROLLO DELLE VOCI APERTE (il backfill, 30 nov 2026):
// STW-12 di Simone, che un commit dice fatta (fonte `backfill`, la prova breve
// è lo sha corto). Simone non può modificare le task di STW, quindi la vede
// Laura, Project Lead (il ripiego, come sul server).

const ago = (hours: number) =>
  new Date(Date.parse(CLOCK_START) - hours * 3_600_000).toISOString().replace(".000Z", "Z");

const project = (code: string) => PROJECTS.find((p) => p.code === code)!;

/** L'istante della chiusura automatica di MKX-1 (anche l'evento della sua attività). */
export const MKX1_CLOSED_AT = ago(20);

export const CLOSURES: ClosureDef[] = [
  {
    id: "clo-stw-5",
    projectId: "prj-stw",
    target: { kind: "task", id: "t-stw-5" },
    reason: {
      source: "release",
      fromName: null,
      fromAddress: null,
      receivedAt: null,
      excerpt: null,
      releaseId: "rel8-stw-2",
      releaseCode: "STW-V2",
    },
    mailPersonIds: [],
    state: "suggested",
    auto: false,
    createdAt: ago(5),
    decidedAt: null,
    decidedById: null,
    reopenedAt: null,
    reopenedById: null,
    previous: null,
    applied: null,
  },
  {
    id: "clo-olv-1",
    projectId: project("OLV").id,
    target: { kind: "task", id: "t-olv-1" },
    reason: {
      source: "email",
      fromName: "Chiara Bassi",
      fromAddress: "chiara.bassi@example.com",
      receivedAt: ago(9),
      excerpt: "Perfetto, il nuovo testo della home è online e ci piace molto. Per noi è a posto così, grazie!",
      releaseId: null,
      releaseCode: null,
    },
    mailPersonIds: ["p-giulia"],
    state: "suggested",
    auto: false,
    createdAt: ago(8),
    decidedAt: null,
    decidedById: null,
    reopenedAt: null,
    reopenedById: null,
    previous: null,
    applied: null,
  },
  {
    id: "clo-olv-r1",
    projectId: project("OLV").id,
    target: { kind: "request", id: "req-olv-1" },
    reason: {
      source: "email",
      fromName: "Chiara Bassi",
      fromAddress: "chiara.bassi@example.com",
      receivedAt: ago(9),
      excerpt: "Le foto nuove dell'uliveto sono già in homepage: le ha caricate il fotografo ieri.",
      releaseId: null,
      releaseCode: null,
    },
    mailPersonIds: ["p-giulia"],
    state: "suggested",
    auto: false,
    createdAt: ago(7),
    decidedAt: null,
    decidedById: null,
    reopenedAt: null,
    reopenedById: null,
    previous: null,
    applied: null,
  },
  {
    id: "clo-stw-12",
    projectId: "prj-stw",
    target: { kind: "task", id: "t-stw-12" },
    reason: {
      source: "backfill",
      fromName: null,
      fromAddress: null,
      receivedAt: null,
      excerpt: null,
      releaseId: null,
      releaseCode: null,
      evidence: { kind: "commit", sha: "4f9c2e1" },
    },
    mailPersonIds: [],
    state: "suggested",
    auto: false,
    createdAt: ago(6),
    decidedAt: null,
    decidedById: null,
    reopenedAt: null,
    reopenedById: null,
    previous: null,
    applied: null,
  },
  {
    id: "clo-mkx-1",
    projectId: project("MKX").id,
    target: { kind: "task", id: "t-mkx-1" },
    reason: {
      source: "email",
      fromName: "Davide Marchi",
      fromAddress: "davide.marchi@example.com",
      receivedAt: ago(21),
      excerpt: "Ho ricevuto il brief della campagna di primavera: è completo, lo giro all'agenzia. Chiudiamo pure.",
      releaseId: null,
      releaseCode: null,
    },
    mailPersonIds: ["p-giulia"],
    state: "applied",
    auto: true,
    createdAt: MKX1_CLOSED_AT,
    decidedAt: MKX1_CLOSED_AT,
    decidedById: null,
    reopenedAt: null,
    reopenedById: null,
    previous: { statusId: statusIdOf(project("MKX"), "active") },
    applied: { statusId: TASKS.find((t) => t.id === "t-mkx-1")!.statusId },
  },
];

const statusName = (id: string | undefined) => PROJECT_STATUSES.find((s) => s.id === id)?.name ?? null;

/** La riga dell'attività di MKX-1 scritta dalla chiusura automatica: senza autore, col motivo. */
export const CLOSURE_ACTIVITY: ActivityEntry[] = CLOSURES.filter((c) => c.state === "applied" && c.target.kind === "task").map((c) => ({
  id: `act-${c.id}`,
  taskId: c.target.id,
  kind: "field_change",
  authorId: null,
  at: c.decidedAt!,
  field: "status",
  from: statusName(c.previous?.statusId),
  to: statusName(c.applied?.statusId),
  closure: { closureId: c.id, action: "closed", source: c.reason.source, auto: c.auto, releaseCode: c.reason.releaseCode, evidence: c.reason.evidence ?? null },
}));
