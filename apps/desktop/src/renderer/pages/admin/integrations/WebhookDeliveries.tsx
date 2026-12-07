import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useKeyWebhookDeliveries,
  useResendKeyWebhookDelivery,
  type ApiKeyWebhookDelivery,
  type DeliveryStatus,
} from "../../../data/queries";
import { formatDate } from "../../../notifications/time";
import { useToast } from "../../../tasks-ui/Toast";
import { ReadError } from "../../preferences/parts";
import { quietButton } from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { useWebhookErrorText } from "./ApiKeyWebhooks";

// Lo storico delle consegne di un webhook di una chiave (API pubbliche, fetta
// 3, Task 10): dalla più recente, filtrato per stato. Per riga: l'evento, lo
// stato, il codice HTTP, la durata, l'errore in parole (dal codice breve del
// server, mai il corpo della risposta), quando. «Resend» su una inviata,
// fallita o saltata: una consegna nuova in coda, in cima.

const FILTERS: readonly (DeliveryStatus | "all")[] = ["all", "failed", "sent", "pending", "skipped"];

/** L'errore di una consegna in parole: i codici noti, altrimenti il codice com'è. */
function useDeliveryError() {
  const { t } = useTranslation();
  return (code: string | null): string | null => {
    if (!code) return null;
    if (/^http_\d{3}$/.test(code)) return t("apiKeys.webhooks.deliveries.errors.http", { status: code.slice(5) });
    const known = ["timeout", "blocked_address", "redirect", "tls", "dns", "connection"];
    return known.includes(code) ? t(`apiKeys.webhooks.deliveries.errors.${code}`) : code;
  };
}

export function WebhookDeliveries({ keyId, webhookId, enabled }: { keyId: string; webhookId: string; enabled: boolean }) {
  const { t } = useTranslation();
  const headingId = useId();
  const [filter, setFilter] = useState<DeliveryStatus | "all">("all");
  const page = useKeyWebhookDeliveries(keyId, webhookId, filter === "all" ? undefined : filter);
  return (
    <section aria-labelledby={headingId} className="mt-10">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={headingId} className="flex-1 text-lg font-semibold text-ink">
          {t("apiKeys.webhooks.deliveries.title")}
        </h2>
        <label className="flex items-center gap-2 text-sm text-ink-muted">
          {t("apiKeys.webhooks.deliveries.filter")}
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as DeliveryStatus | "all")}
            className="rounded-md border border-rule-strong bg-transparent px-2 py-1 text-sm text-ink"
          >
            {FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`apiKeys.webhooks.deliveries.status.${f}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {page.isPending ? (
        <div className="mt-4">
          <AiSkeleton rows={3} height={44} />
        </div>
      ) : page.isError || !page.data ? (
        <ReadError message={t("apiKeys.webhooks.deliveries.loadError")} onRetry={() => void page.refetch()} />
      ) : page.data.items.length === 0 ? (
        <p className="mt-4 border-t border-rule py-6 text-md text-ink-muted">{t("apiKeys.webhooks.deliveries.empty")}</p>
      ) : (
        <ul aria-label={t("apiKeys.webhooks.deliveries.title")} className="mt-4 border-t border-rule">
          {page.data.items.map((d) => (
            <DeliveryRow key={d.id} keyId={keyId} webhookId={webhookId} delivery={d} canResend={enabled} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DeliveryRow({
  keyId,
  webhookId,
  delivery: d,
  canResend,
}: {
  keyId: string;
  webhookId: string;
  delivery: ApiKeyWebhookDelivery;
  canResend: boolean;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const resend = useResendKeyWebhookDelivery();
  const errorText = useWebhookErrorText();
  const errorOf = useDeliveryError();
  const error = errorOf(d.lastError);
  const facts = [
    d.lastStatusCode !== null ? t("apiKeys.webhooks.deliveries.code", { code: d.lastStatusCode }) : null,
    d.durationMs !== null ? t("apiKeys.webhooks.deliveries.duration", { ms: d.durationMs }) : null,
    d.attempts > 1 ? t("apiKeys.webhooks.deliveries.attempts", { count: d.attempts }) : null,
    d.skipReason ? t(`apiKeys.webhooks.deliveries.skip.${d.skipReason}`) : null,
  ].filter((x): x is string => !!x);
  const tone =
    d.status === "failed" ? "text-critical" : d.status === "sent" ? "text-ink" : "text-ink-muted";
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-1 border-b border-rule py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-3">
          <span className="font-mono text-sm text-ink">{d.eventType}</span>
          <span className={`text-sm font-medium ${tone}`}>{t(`apiKeys.webhooks.deliveries.status.${d.status}`)}</span>
          {d.resendOf && <span className="text-xs text-ink-faint">{t("apiKeys.webhooks.deliveries.resent")}</span>}
          <span className="num ml-auto shrink-0 text-xs text-ink-muted">{formatDate(d.createdAt, i18n.language)}</span>
        </span>
        {(facts.length > 0 || error) && (
          <span className="text-sm text-ink-muted">{[...facts, error].filter(Boolean).join(" · ")}</span>
        )}
      </div>
      {canResend && (d.status === "sent" || d.status === "failed" || d.status === "skipped") && (
        <button
          type="button"
          className={quietButton}
          disabled={resend.isPending}
          onClick={() =>
            void resend.mutateAsync([keyId, webhookId, d.id]).then((r) => {
              if (r.ok) toast.show(t("apiKeys.webhooks.deliveries.resentToast"));
              else toast.error(errorText(r) ?? t("apiKeys.webhooks.errors.failed"));
            })
          }
        >
          {t("apiKeys.webhooks.deliveries.resend")}
        </button>
      )}
    </li>
  );
}
