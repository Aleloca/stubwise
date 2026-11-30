import { CLOSURE_LIVE_JOB_STATUSES } from "@stubwise/db";
import { describe, expect, it } from "vitest";
import { IN_FLIGHT_JOB_STATUSES } from "./actions.js";

/**
 * Chiusure automatiche (design §3): una task con lavoro dell'agente non si
 * chiude da sola. `packages/db` non può importare da qui (ciclo), quindi
 * `closures.ts` tiene la sua lista; questo test la tiene d'accordo con
 * `IN_FLIGHT_JOB_STATUSES` più `held`.
 */
describe("CLOSURE_LIVE_JOB_STATUSES", () => {
  it("è IN_FLIGHT_JOB_STATUSES più `held`, niente di più e niente di meno", () => {
    expect([...CLOSURE_LIVE_JOB_STATUSES].sort()).toEqual([...IN_FLIGHT_JOB_STATUSES, "held"].sort());
  });
});
