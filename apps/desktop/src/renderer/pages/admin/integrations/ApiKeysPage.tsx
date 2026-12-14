import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useApiKeys,
  useRegenerateApiKey,
  useRevokeApiKey,
  type ApiKeyView,
} from "../../../data/queries";
import type { Project } from "../../../data/types";
import { useReauth } from "../../../layout/useReauth";
import { formatDate } from "../../../notifications/time";
import { Dialog } from "../../../tasks-ui/Dialog";
import { useToast } from "../../../tasks-ui/Toast";
import { ReadError } from "../../preferences/parts";
import { Switch } from "../../preferences/SubscriptionRow";
import {
  dangerSolidButton,
  primaryButton,
  quietButton,
  secondaryButton,
} from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { ApiKeyDialog, useApiKeyErrorText } from "./ApiKeyDialog";
import { ApiKeySecret } from "./ApiKeySecret";
import { KeyLink, type KeyBase } from "./apiKeyLinks";
import { IntegrationPage } from "./parts";

// Le chiavi API (API pubbliche, fetta 1, Task 9; shape
// `apps/desktop/.impeccable/shape/api-keys.md`). Una chiave non è di nessuno:
// chiama l'API dal server di chi integra, con un perimetro di progetti e un
// ruolo. Due pagine, un elenco:
// - Amministrazione → API keys (`api_keys.manage`): tutte, e si creano su
//   «tutti i progetti» o con un ruolo d'istanza;
// - Progetto → Settings → API keys (`project.settings.manage`): quelle che
//   toccano il progetto, anche le «tutti»; si creano col progetto già scelto.
// Le azioni (modifica, rigenera, revoca) solo dove il server dice `canManage`
// (la regola della creazione su TUTTO il perimetro): altrove la riga è in sola
// lettura. Le revocate sotto l'interruttore. Il segreto si vede una volta.

type Scope =
  | { kind: "instance" }
  | { kind: "project"; project: Pick<Project, "id" | "code" | "name"> };

/** `/admin/api-keys`. */
export function ApiKeysPage() {
  const { t } = useTranslation();
  const [revoked, setRevoked] = useState(false);
  const [creating, setCreating] = useState(false);
  const keys = useApiKeys({ includeRevoked: revoked });
  return (
    <IntegrationPage
      title={t("apiKeys.title")}
      intro={t("apiKeys.intro")}
      action={
        <button type="button" className={primaryButton} onClick={() => setCreating(true)}>
          {t("apiKeys.new")}
        </button>
      }
    >
      <ApiKeyList
        scope={{ kind: "instance" }}
        query={keys}
        revoked={revoked}
        onRevokedChange={setRevoked}
      />
      {creating && <ApiKeyDialog scope={{ kind: "instance" }} onClose={() => setCreating(false)} />}
    </IntegrationPage>
  );
}

/** L'elenco delle chiavi con l'interruttore delle revocate: lo usano le due pagine. */
export function ApiKeyList({
  scope,
  query,
  revoked,
  onRevokedChange,
}: {
  scope: Scope;
  query: { data?: ApiKeyView[]; isPending: boolean; isError: boolean; refetch: () => unknown };
  revoked: boolean;
  onRevokedChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<ApiKeyView | null>(null);
  const [regenerating, setRegenerating] = useState<ApiKeyView | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyView | null>(null);
  return (
    <div className="mt-6">
      <div className="flex items-center gap-2 pb-3">
        <Switch checked={revoked} label={t("apiKeys.showRevoked")} onChange={onRevokedChange} />
        <span aria-hidden="true" className="text-sm text-ink-muted">
          {t("apiKeys.showRevoked")}
        </span>
      </div>
      {query.isPending ? (
        <AiSkeleton rows={2} height={64} />
      ) : query.isError || !query.data ? (
        <ReadError message={t("apiKeys.loadError")} onRetry={() => void query.refetch()} />
      ) : query.data.length === 0 ? (
        <p className="border-t border-rule py-6 text-md text-ink-muted">{t("apiKeys.empty")}</p>
      ) : (
        <ul aria-label={t("apiKeys.title")} className="border-t border-rule">
          {query.data.map((k) => (
            <ApiKeyRow
              key={k.id}
              apiKey={k}
              base={
                scope.kind === "instance"
                  ? { kind: "admin" }
                  : { kind: "project", code: scope.project.code }
              }
              showInstanceRole={scope.kind === "instance"}
              onEdit={() => setEditing(k)}
              onRegenerate={() => setRegenerating(k)}
              onRevoke={() => setRevoking(k)}
            />
          ))}
        </ul>
      )}
      {editing && <ApiKeyDialog scope={scope} apiKey={editing} onClose={() => setEditing(null)} />}
      {regenerating && (
        <RegenerateDialog apiKey={regenerating} onClose={() => setRegenerating(null)} />
      )}
      {revoking && <RevokeDialog apiKey={revoking} onClose={() => setRevoking(null)} />}
    </div>
  );
}

function ApiKeyRow({
  apiKey: k,
  base,
  showInstanceRole,
  onEdit,
  onRegenerate,
  onRevoke,
}: {
  apiKey: ApiKeyView;
  /** Dove sta la pagina della chiave (fetta 3: coi suoi webhook). */
  base: KeyBase;
  showInstanceRole: boolean;
  onEdit: () => void;
  onRegenerate: () => void;
  onRevoke: () => void;
}) {
  const { t, i18n } = useTranslation();
  const date = (iso: string) => formatDate(iso, i18n.language);
  const perimeter = k.allProjects
    ? t("apiKeys.allProjects")
    : [
        k.projects.map((p) => p.code).join(", "),
        k.hiddenProjectCount > 0 ? t("apiKeys.hidden", { count: k.hiddenProjectCount }) : "",
      ]
        .filter(Boolean)
        .join(" ");
  const details = [
    t("apiKeys.projectRole", { name: k.projectRole?.name ?? t("apiKeys.deletedRole") }),
    showInstanceRole && k.instanceRole
      ? t("apiKeys.instanceRole", { name: k.instanceRole.name })
      : null,
    t("apiKeys.rate", { count: k.rateLimitPerMinute }),
    k.lastUsedAt ? t("apiKeys.lastUsed", { date: date(k.lastUsedAt) }) : t("apiKeys.neverUsed"),
    k.expiresAt ? t("apiKeys.expires", { date: date(k.expiresAt) }) : null,
  ].filter((x): x is string => !!x);
  const live = k.revokedAt === null;
  return (
    <li
      aria-label={k.name}
      className="flex flex-wrap items-start gap-x-4 gap-y-1 border-b border-rule py-3"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <KeyLink
            base={base}
            keyId={k.id}
            className="truncate text-md font-semibold text-ink underline-offset-4 compact:leading-11 hover:underline"
          >
            {k.name}
          </KeyLink>
          {!live && <span className="text-xs text-ink-faint">{t("apiKeys.revoked")}</span>}
          {live && !k.canManage && (
            <span className="text-xs text-ink-faint">{t("apiKeys.viewOnly")}</span>
          )}
        </span>
        <span className="text-sm text-ink">{perimeter}</span>
        <span className="text-sm text-ink-muted">{details.join(" · ")}</span>
        {k.createdBy && (
          <span className="text-xs text-ink-faint">
            {t("apiKeys.createdBy", { name: k.createdBy.name, date: date(k.createdAt) })}
          </span>
        )}
      </div>
      {live && k.canManage && (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className={quietButton}
            aria-label={t("apiKeys.editLabel", { name: k.name })}
            onClick={onEdit}
          >
            {t("apiKeys.edit")}
          </button>
          <button
            type="button"
            className={quietButton}
            aria-label={t("apiKeys.regenerateLabel", { name: k.name })}
            onClick={onRegenerate}
          >
            {t("apiKeys.regenerate")}
          </button>
          <button
            type="button"
            className={quietButton}
            aria-label={t("apiKeys.revokeLabel", { name: k.name })}
            onClick={onRevoke}
          >
            {t("apiKeys.revoke")}
          </button>
        </div>
      )}
    </li>
  );
}

/** Rigenera: la riconferma, poi il segreto nuovo una volta; il vecchio smette subito. */
function RegenerateDialog({ apiKey: k, onClose }: { apiKey: ApiKeyView; onClose: () => void }) {
  const { t } = useTranslation();
  const regenerate = useRegenerateApiKey();
  const reauth = useReauth();
  const errorText = useApiKeyErrorText();
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    const r = await reauth(() => regenerate.mutateAsync(k.id), {
      action: t("apiKeys.regenerateAction", { name: k.name }),
    }).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok && "token" in r) return setToken(r.token);
    if (!r.ok) setError(errorText(r));
  }
  return (
    <Dialog
      title={t("apiKeys.regenerateTitle", { name: k.name })}
      onClose={onClose}
      width={520}
      footer={
        token ? undefined : (
          <>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t("apiKeys.dialog.cancel")}
            </button>
            <button
              type="button"
              data-autofocus
              className={dangerSolidButton}
              disabled={regenerate.isPending}
              onClick={() => void run()}
            >
              {t("apiKeys.regenerate")}
            </button>
          </>
        )
      }
    >
      {token ? (
        <ApiKeySecret token={token} onDone={onClose} />
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-md text-pretty text-ink">{t("apiKeys.regenerateBody")}</p>
          {error && (
            <p role="alert" className="text-sm text-critical">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Revoca, con conferma: le richieste con la chiave smettono subito; la storia resta. */
function RevokeDialog({ apiKey: k, onClose }: { apiKey: ApiKeyView; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const revoke = useRevokeApiKey();
  const errorText = useApiKeyErrorText();
  return (
    <Dialog
      title={t("apiKeys.revokeTitle", { name: k.name })}
      description={t("apiKeys.revokeBody")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("apiKeys.dialog.cancel")}
          </button>
          <button
            type="button"
            data-autofocus
            className={dangerSolidButton}
            disabled={revoke.isPending}
            onClick={() =>
              void revoke.mutateAsync(k.id).then((r) => {
                onClose();
                if (r.ok) toast.show(t("apiKeys.revokedToast", { name: k.name }));
                else toast.error(errorText(r) ?? t("apiKeys.errors.failed"));
              })
            }
          >
            {t("apiKeys.revoke")}
          </button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
