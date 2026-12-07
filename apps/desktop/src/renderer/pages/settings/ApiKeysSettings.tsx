import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useProjectApiKeys, useProjectSettingsAccess } from "../../data/queries/projectSettings";
import type { Project } from "../../data/types";
import { ApiKeyDialog } from "../admin/integrations/ApiKeyDialog";
import { ApiKeyList } from "../admin/integrations/ApiKeysPage";
import { primaryButton } from "../tasks/controls";
import { SettingsFrame } from "./SettingsFrame";

// Progetto → Settings → API keys (API pubbliche, fetta 1, Task 9): le chiavi
// che toccano il progetto, anche quelle su «tutti i progetti». La sezione c'è
// per chi gestisce le impostazioni del progetto; una chiave nuova nasce col
// progetto già scelto, senza «tutti» né ruolo d'istanza (quelli stanno
// nell'Amministrazione). Una chiave che tocca anche un progetto che chi
// guarda non gestisce è in sola lettura.

export function ApiKeysSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const access = useProjectSettingsAccess(project.id)["api-keys"];
  const [revoked, setRevoked] = useState(false);
  const [creating, setCreating] = useState(false);
  const keys = useProjectApiKeys(project.id, { includeRevoked: revoked });
  const scope = { kind: "project" as const, project };
  return (
    <SettingsFrame
      title={t("settings.sections.api-keys")}
      intro={t("apiKeys.introProject", { project: project.name })}
      action={
        access.canEdit ? (
          <button type="button" className={primaryButton} onClick={() => setCreating(true)}>
            {t("apiKeys.new")}
          </button>
        ) : undefined
      }
    >
      <ApiKeyList scope={scope} query={keys} revoked={revoked} onRevokedChange={setRevoked} />
      {creating && <ApiKeyDialog scope={scope} onClose={() => setCreating(false)} />}
    </SettingsFrame>
  );
}
