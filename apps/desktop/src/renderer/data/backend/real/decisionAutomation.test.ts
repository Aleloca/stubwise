import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { installFakeServer, ME_ID, PROJECT_ID, TICKET_ID } from "./fakeServer";
import { listDecisionLog } from "./overview";
import { listDecisionRequests } from "./taskDetail";

// Sviluppo prodotti, fetta 4.2 (review 15): `toDecision` e `toEntry` della build app leggono
// l'automazione che ha chiesto o registrato la decisione (derivata dal server),
// e un server più vecchio (senza il campo) dà `null`.

const AT = "2026-12-16T09:00:00.000Z";
const AUTOMATION = { automationId: "77777777-7777-4777-8777-777777777777", code: "MKX-A3", runNumber: 4 };

const request = (over: Record<string, unknown> = {}) => ({
  id: "55555555-5555-4555-8555-555555555555",
  taskId: TICKET_ID,
  projectId: PROJECT_ID,
  askedById: ME_ID,
  askedOfId: ME_ID,
  question: "Approvare?",
  options: ["Sì", "No"],
  createdAt: AT,
  withdrawnAt: null,
  answer: null,
  ...over,
});

const entry = (over: Record<string, unknown> = {}) => ({
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  projectId: PROJECT_ID,
  source: "automation",
  ticketId: TICKET_ID,
  ticketNumber: 12,
  title: "Fase Concept",
  context: null,
  decision: "Approvato",
  consequences: "Si parte col design",
  decidedBy: { id: ME_ID, email: "ada@example.com" },
  decidedAt: AT,
  supersededById: null,
  createdAt: AT,
  ...over,
});

beforeEach(() => setAppClientForTests(null));
afterEach(() => {
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("l'automazione d'origine nella build app", () => {
  it("`toDecision`: con l'automazione, e da un server che non la manda", async () => {
    installFakeServer({
      "GET /api/decisions": {
        body: [request({ automation: AUTOMATION }), request({ id: "55555555-5555-4555-8555-555555555556" })],
      },
    });
    const [withOrigin, without] = await listDecisionRequests({ taskId: TICKET_ID });
    expect(withOrigin!.automation).toEqual({ code: "MKX-A3", runNumber: 4 });
    expect(without!.automation).toBeNull();
  });

  it("`toEntry`: sorgente `automation`, l'automazione e le conseguenze; senza il campo `null`", async () => {
    installFakeServer({
      [`GET /api/projects/${PROJECT_ID}/decisions`]: {
        body: [
          entry({ automation: AUTOMATION }),
          entry({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc", source: "manual", consequences: null }),
        ],
      },
    });
    const [auto, manual] = await listDecisionLog(PROJECT_ID);
    expect(auto).toMatchObject({ source: "automation", automation: { code: "MKX-A3", runNumber: 4 }, consequences: "Si parte col design" });
    expect(manual!.automation).toBeNull();
    expect(manual).not.toHaveProperty("consequences");
  });
});
