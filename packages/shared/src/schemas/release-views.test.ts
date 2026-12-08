import { describe, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type { OpenPull, PrReleaseNotes, ReleaseDetail, ReleaseFixResult, ReleaseRow } from "../releases/views.js";
import type {
  openPullSchema,
  prAnalysisOnlyResultSchema,
  prReleaseNotesSchema,
  releaseDetailSchema,
  releaseFixResultSchema,
  releaseRowSchema,
} from "./release-views.js";

// Fetta 2 di «API pubbliche», Task 3: gli schemi di risposta dei rilasci sono
// la STESSA forma dei tipi che il server restituisce. Un campo aggiunto al
// tipo e dimenticato qui sparirebbe dalla risposta: questi controlli (tsc)
// lo fermano.

describe("schemi dei rilasci ≡ i tipi del servizio", () => {
  it("ReleaseRow, ReleaseDetail, ReleaseFixResult, OpenPull, PrReleaseNotes", () => {
    expectTypeOf<z.output<typeof releaseRowSchema>>().toEqualTypeOf<ReleaseRow>();
    expectTypeOf<z.output<typeof releaseDetailSchema>>().toEqualTypeOf<ReleaseDetail>();
    expectTypeOf<z.output<typeof releaseFixResultSchema>>().toEqualTypeOf<ReleaseFixResult>();
    expectTypeOf<z.output<typeof openPullSchema>>().toEqualTypeOf<OpenPull>();
    expectTypeOf<z.output<typeof prReleaseNotesSchema>>().toEqualTypeOf<PrReleaseNotes>();
    expectTypeOf<z.output<typeof prAnalysisOnlyResultSchema>>().toEqualTypeOf<{
      analysisOnly: { byId: string | null; at: string } | null;
    }>();
  });
});
