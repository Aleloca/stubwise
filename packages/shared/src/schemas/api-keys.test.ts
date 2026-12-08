import { describe, expect, it } from "vitest";
import { changeEntrySchema } from "../change-log.js";
import { personViewSchema } from "./task-view.js";
import {
  API_KEY_RATE_LIMIT_DEFAULT,
  API_KEY_RATE_LIMIT_MAX,
  apiKeyCreatedSchema,
  apiKeyViewSchema,
  createApiKeyBodySchema,
  updateApiKeyBodySchema,
} from "./api-keys.js";

// Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026): il contratto.

const ROLE = "7f1c2a1e-0000-4000-8000-0000000000a1";
const view = {
  id: "7f1c2a1e-0000-4000-8000-0000000000b1",
  name: "Dashboard Acme",
  allProjects: false,
  projects: [{ id: "7f1c2a1e-0000-4000-8000-0000000000c1", code: "AUD", name: "Audin" }],
  hiddenProjectCount: 0,
  projectRole: { id: ROLE, name: "Viewer" },
  instanceRole: null,
  rateLimitPerMinute: 600,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: "2026-12-07T10:00:00.000Z",
  createdBy: null,
  serviceUserId: "7f1c2a1e-0000-4000-8000-0000000000d1",
  canManage: true,
};

describe("chiavi API: il contratto", () => {
  it("il nome vuoto o di soli spazi si rifiuta; oltre 80 caratteri pure", () => {
    expect(createApiKeyBodySchema.safeParse({ name: "  ", allProjects: true, projectRoleId: ROLE }).success).toBe(false);
    expect(createApiKeyBodySchema.safeParse({ name: "x".repeat(81), allProjects: true, projectRoleId: ROLE }).success).toBe(false);
  });

  it("il tetto sta fra 1 e 6000; default 600, ruolo d'istanza null, nessun progetto, nessuna scadenza", () => {
    expect(API_KEY_RATE_LIMIT_DEFAULT).toBe(600);
    expect(API_KEY_RATE_LIMIT_MAX).toBe(6000);
    expect(createApiKeyBodySchema.safeParse({ name: "a", allProjects: true, projectRoleId: ROLE, rateLimitPerMinute: 6001 }).success).toBe(false);
    expect(createApiKeyBodySchema.safeParse({ name: "a", allProjects: true, projectRoleId: ROLE, rateLimitPerMinute: 0 }).success).toBe(false);
    expect(createApiKeyBodySchema.parse({ name: " Dashboard ", allProjects: true, projectRoleId: ROLE })).toEqual({
      name: "Dashboard",
      allProjects: true,
      projectIds: [],
      projectRoleId: ROLE,
      instanceRoleId: null,
      rateLimitPerMinute: 600,
      expiresAt: null,
    });
  });

  it("la modifica è una patch: un corpo vuoto è valido e non mette default", () => {
    expect(updateApiKeyBodySchema.parse({})).toEqual({});
    expect(updateApiKeyBodySchema.safeParse({ rateLimitPerMinute: 6001 }).success).toBe(false);
  });

  it("la vista non ha campi dal nome segreto; il token sta solo nella risposta di creazione", () => {
    expect(Object.keys(apiKeyViewSchema.shape).filter((k) => /token|secret|hash|password/i.test(k))).toEqual([]);
    const parsed = apiKeyCreatedSchema.parse({ key: view, token: "stw_key_abc" });
    expect(parsed.token).toBe("stw_key_abc");
    expect(apiKeyViewSchema.parse({ ...view, hiddenProjectCount: undefined, canManage: undefined })).toMatchObject({ hiddenProjectCount: 0, canManage: false });
  });

  it("una persona SENZA `isApiKey` si legge false", () => {
    const person = personViewSchema.parse({ id: view.serviceUserId, name: "Anna", initials: "A", departmentIds: [], email: "a@b.c" });
    expect(person.isApiKey).toBe(false);
  });

  it("una voce del registro con l'attore `api_key` si legge", () => {
    const entry = changeEntrySchema.parse({
      id: "7f1c2a1e-0000-4000-8000-0000000000e1",
      type: "api_key.created",
      at: "2026-12-07T10:00:00.000Z",
      actor: { id: view.serviceUserId, name: "Dashboard Acme", kind: "api_key" },
      scope: "instance",
      group: "security",
      data: { object: { type: "api_key", id: view.id, label: "Dashboard Acme" }, params: { allProjects: "false", projects: "1", projectRole: "Viewer", rateLimitPerMinute: "600" } },
    });
    expect(entry.actor.kind).toBe("api_key");
  });
});
