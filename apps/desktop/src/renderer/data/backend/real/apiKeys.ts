import { ApiError } from "@stubwise/api-client";
import type { ApiKeyView as ServerApiKeyView } from "@stubwise/shared";
import type * as Fake from "../../api";
import type { ApiKeyView } from "../../instance/apiKeys";
import type { InstanceResult } from "../../instance/types";
import { appClient } from "./client";

// Le chiavi API nella build app (API pubbliche, fetta 1, Task 8) sul gruppo
// `apiKeys` dell'api-client. Il server decide tutto: chi vede e chi gestisce
// (`canManage`), la non-escalation, la riconferma (crea e rigenera), il
// perimetro. Il segreto esce solo da `create` e `regenerate`, una volta: qui
// passa al risultato e basta. I rifiuti nelle parole del prototipo: i 400 di
// regola e il 409 `revoked` diventano `invalid` col codice come motivo,
// l'escalation porta i permessi mancanti, `session_required` (un PAT) è la
// stessa riconferma che manca.

type Instance = typeof Fake.instance;
type Settings = typeof Fake.projectSettings;
type Refusal = Extract<InstanceResult, { ok: false }>;

function refusalOf(error: unknown): Refusal {
  if (!(error instanceof ApiError)) throw error;
  const code = error.code ?? "";
  if (code === "reauth_required" || code === "session_required") return { ok: false, error: "reauth_required" };
  if (code === "escalation") {
    const missing = (error.details as { missing?: string[] } | undefined)?.missing ?? [];
    return { ok: false, error: "escalation", missing };
  }
  // Un ruolo che non c'è (404 `role_not_found`): il ruolo scelto non va, non la chiave.
  if (code === "role_not_found") return { ok: false, error: "invalid", reason: "invalid_role_scope" };
  if (error.status === 404) return { ok: false, error: "not_found" };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 400 || error.status === 409) return { ok: false, error: "invalid", reason: code || "invalid" };
  throw error;
}

async function result<T extends object>(run: () => Promise<T>): Promise<InstanceResult<T>> {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

/** La vista del server: già nella forma del prototipo (i default li mette lo schema). */
// Il ruolo di progetto è null solo su una chiave revocata il cui ruolo è stato eliminato (review della #194).
/** La vista del server così com'è (i default li mette lo schema); `projectRole` null = ruolo eliminato. */
const viewOf = (k: ServerApiKeyView): ApiKeyView => ({ ...k });

const revoked = (opts: { includeRevoked?: boolean } = {}) =>
  opts.includeRevoked ? { revoked: "include" as const } : {};

export const liveApiKeys = {
  listApiKeys: (async (opts = {}) =>
    ((await appClient().apiKeys.list(revoked(opts))).items ?? []).map(viewOf)) as Instance["listApiKeys"],
  getApiKey: (async (id) => viewOf(await appClient().apiKeys.get(id))) as Instance["getApiKey"],
  createApiKey: ((input) =>
    result(async () => {
      const r = await appClient().apiKeys.create(input);
      return { key: viewOf(r.key), token: r.token };
    })) as Instance["createApiKey"],
  regenerateApiKey: ((id) =>
    result(async () => {
      const r = await appClient().apiKeys.regenerate(id);
      return { key: viewOf(r.key), token: r.token };
    })) as Instance["regenerateApiKey"],
  updateApiKey: ((id, patch) =>
    result(async () => ({ key: viewOf(await appClient().apiKeys.update(id, patch)) }))) as Instance["updateApiKey"],
  revokeApiKey: ((id) =>
    result(async () => {
      await appClient().apiKeys.revoke(id);
      return {};
    })) as Instance["revokeApiKey"],
};

export const liveProjectApiKeys = {
  listProjectApiKeys: (async (projectId, opts = {}) =>
    ((await appClient().apiKeys.listForProject(projectId, revoked(opts))).items ?? []).map(
      viewOf,
    )) as Settings["listProjectApiKeys"],
};
