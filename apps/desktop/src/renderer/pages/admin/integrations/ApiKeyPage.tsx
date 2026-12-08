import { useTranslation } from "react-i18next";
import { useApiKey } from "../../../data/queries";
import { formatDate } from "../../../notifications/time";
import { ReadError } from "../../preferences/parts";
import { AiSkeleton } from "../ai/parts";
import { KeysLink, type KeyBase } from "./apiKeyLinks";
import { ApiKeyWebhooks } from "./ApiKeyWebhooks";
import { IntegrationPage } from "./parts";

// La pagina di una chiave API (API pubbliche, fetta 3, Task 10: la fetta 1
// creava e modificava in un dialogo, senza pagina). Il riassunto della chiave
// e, per chi la gestisce su tutto il perimetro (`canManage`), la sezione dei
// webhook. Una revocata o una in sola lettura: solo il riassunto.

export function ApiKeyPage({ keyId, base }: { keyId: string; base: KeyBase }) {
  const { t, i18n } = useTranslation();
  const key = useApiKey(keyId);
  const date = (iso: string) => formatDate(iso, i18n.language);
  if (key.isPending)
    return (
      <div className="p-8">
        <AiSkeleton rows={3} height={40} />
      </div>
    );
  if (key.isError || !key.data)
    return <ReadError message={t("apiKeys.page.loadError")} onRetry={() => void key.refetch()} />;
  const k = key.data;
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
    k.instanceRole ? t("apiKeys.instanceRole", { name: k.instanceRole.name }) : null,
    t("apiKeys.rate", { count: k.rateLimitPerMinute }),
    k.lastUsedAt ? t("apiKeys.lastUsed", { date: date(k.lastUsedAt) }) : t("apiKeys.neverUsed"),
    k.expiresAt ? t("apiKeys.expires", { date: date(k.expiresAt) }) : null,
  ].filter((x): x is string => !!x);
  const live = k.revokedAt === null;
  return (
    <IntegrationPage title={k.name} intro={perimeter}>
      <KeysLink base={base} className="text-sm text-ink-muted underline-offset-4 hover:underline">
        {t("apiKeys.page.back")}
      </KeysLink>
      <div className="mt-4 flex flex-col gap-1 border-t border-rule pt-4">
        <p className="flex items-baseline gap-2">
          {!live && <span className="text-xs text-ink-faint">{t("apiKeys.revoked")}</span>}
          {live && !k.canManage && <span className="text-xs text-ink-faint">{t("apiKeys.viewOnly")}</span>}
        </p>
        <p className="text-sm text-ink-muted">{details.join(" · ")}</p>
        {k.createdBy && (
          <p className="text-xs text-ink-faint">
            {t("apiKeys.createdBy", { name: k.createdBy.name, date: date(k.createdAt) })}
          </p>
        )}
      </div>
      {live && k.canManage && <ApiKeyWebhooks keyId={k.id} base={base} />}
    </IntegrationPage>
  );
}
