import { listProjectApiKeysAs, type ApiKeyView } from "../instance/apiKeys";
import { gate, visibleProjectIds } from "../store";
import { notFound } from "../writer";

// Progetto → Settings → API keys (API pubbliche, fetta 1, Task 8): le chiavi
// che toccano il progetto, anche quelle su «tutti», per chi ne gestisce le
// impostazioni (`project.settings.manage`, 403 altrimenti, come
// `GET /api/projects/:projectId/api-keys`). Le scritture sono quelle
// dell'istanza (`instance.createApiKey` …): una chiave sola, due elenchi.

export async function listProjectApiKeys(
  projectId: string,
  opts: { includeRevoked?: boolean } = {},
): Promise<ApiKeyView[]> {
  const me = await gate("projectSettings.listProjectApiKeys");
  if (!visibleProjectIds(me).has(projectId)) throw notFound();
  return listProjectApiKeysAs(me, projectId, opts);
}
