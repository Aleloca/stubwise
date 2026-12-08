import { describe, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type {
  AutomationSourceEvent,
  AutomationSourceView,
  ClientLinkView,
  ClientSuggestion,
  WebhookExamplePreview,
} from "../automations/views.js";
import type {
  automationSourceEventSchema,
  automationSourceViewSchema,
  clientLinkViewSchema,
  clientSuggestionSchema,
  webhookExamplePreviewSchema,
} from "./automation-sources.js";

// Fetta 2 di «API pubbliche», Task 7: gli schemi delle sorgenti e dei
// collegamenti dei clienti sono la STESSA forma dei tipi del servizio.

describe("schemi delle sorgenti ≡ i tipi del servizio", () => {
  it("sorgente, evento, anteprima dell'esempio, collegamento, suggerimento", () => {
    expectTypeOf<z.output<typeof automationSourceViewSchema>>().toEqualTypeOf<AutomationSourceView>();
    expectTypeOf<z.output<typeof automationSourceEventSchema>>().toEqualTypeOf<AutomationSourceEvent>();
    expectTypeOf<z.output<typeof webhookExamplePreviewSchema>>().toEqualTypeOf<WebhookExamplePreview>();
    expectTypeOf<z.output<typeof clientLinkViewSchema>>().toEqualTypeOf<ClientLinkView>();
    expectTypeOf<z.output<typeof clientSuggestionSchema>>().toEqualTypeOf<ClientSuggestion>();
  });
});
