import { DATA_EVENT_CATALOG, STORED_DATA_EVENT_TYPES } from "@stubwise/shared";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateKeyWebhook, useKeyWebhooks, type ApiKeyWebhookView } from "../../../data/queries";
import { useReauth } from "../../../layout/useReauth";
import { Dialog, DialogField, inputClass } from "../../../tasks-ui/Dialog";
import { ReadError } from "../../preferences/parts";
import { SecretOnce } from "../../preferences/SecretOnce";
import { primaryButton, secondaryButton } from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { WebhookLink, type KeyBase } from "./apiKeyLinks";

// I webhook di una chiave (API pubbliche, fetta 3, Task 10; shape
// `apps/desktop/.impeccable/shape/api-key-webhooks.md`): la sezione nella
// pagina della chiave, solo per chi la gestisce su tutto il perimetro (gli
// altri non la vedono). Un webhook nuovo nasce in un dialogo: la riconferma,
// poi il segreto UNA volta (`SecretOnce`, nello stato del dialogo). Il resto
// (modifica, segreto, prova, storico) sta nella pagina del webhook.

type Refusal = { ok: false; error: string; reason?: string };

/** I gruppi degli eventi, nell'ordine del catalogo (il ping non si sceglie). */
export const EVENT_GROUPS = ["tasks", "requests", "comments", "docs", "releases", "milestones", "decisions", "companies"] as const;
const eventsOf = (group: string) =>
  STORED_DATA_EVENT_TYPES.filter((t) => DATA_EVENT_CATALOG[t].group === group);

/** La frase di un rifiuto (la riconferma annullata non dice niente). */
export function useWebhookErrorText() {
  const { t } = useTranslation();
  return (r: Refusal): string | null => {
    if (r.error === "reauth_cancelled") return null;
    if (r.error === "not_found") return t("apiKeys.webhooks.errors.notFound");
    if (r.error === "forbidden") return t("apiKeys.webhooks.errors.forbidden");
    switch (r.reason) {
      case "invalid_url":
        return t("apiKeys.webhooks.errors.invalidUrl");
      case "blocked_address":
        return t("apiKeys.webhooks.errors.blockedAddress");
      case "name":
        return t("apiKeys.webhooks.errors.name");
      case "events":
        return t("apiKeys.webhooks.errors.events");
      case "webhook_limit":
        return t("apiKeys.webhooks.errors.limit");
      case "webhook_disabled":
        return t("apiKeys.webhooks.errors.disabled");
      default:
        return t("apiKeys.webhooks.errors.failed");
    }
  };
}

/** Gli eventi a gruppi, con «All» per gruppo. */
export function EventsPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const toggle = (e: string) =>
    onChange(value.includes(e) ? value.filter((x) => x !== e) : [...value, e]);
  return (
    <fieldset className="flex flex-col gap-3" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium text-ink">{t("apiKeys.webhooks.events")}</legend>
      {EVENT_GROUPS.map((group) => {
        const events = eventsOf(group);
        const all = events.every((e) => value.includes(e));
        return (
          <div key={group} className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm font-medium text-ink">
              <input
                type="checkbox"
                checked={all}
                aria-label={t("apiKeys.webhooks.allOf", {
                  group: t(`apiKeys.webhooks.groups.${group}`),
                })}
                onChange={() =>
                  onChange(
                    all
                      ? value.filter((x) => !events.includes(x as never))
                      : [...new Set([...value, ...events])],
                  )
                }
              />
              {t(`apiKeys.webhooks.groups.${group}`)}
            </label>
            <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
              {events.map((e) => (
                <label key={e} className="flex items-center gap-1.5 font-mono text-sm text-ink">
                  <input type="checkbox" checked={value.includes(e)} onChange={() => toggle(e)} />
                  {e}
                </label>
              ))}
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Lo stato in parole: acceso, spento a mano, spento dopo gli errori. */
export function useWebhookState() {
  const { t } = useTranslation();
  return (w: ApiKeyWebhookView): string =>
    w.enabled
      ? t("apiKeys.webhooks.on")
      : w.disabledReason === "failures"
        ? t("apiKeys.webhooks.offFailures")
        : t("apiKeys.webhooks.off");
}

/** La sezione «Webhooks» della pagina di una chiave. */
export function ApiKeyWebhooks({ keyId, base }: { keyId: string; base: KeyBase }) {
  const { t } = useTranslation();
  const headingId = useId();
  const hooks = useKeyWebhooks(keyId);
  const stateOf = useWebhookState();
  const [creating, setCreating] = useState(false);
  return (
    <section aria-labelledby={headingId} className="mt-10">
      <div className="flex items-center gap-4">
        <h2 id={headingId} className="flex-1 text-lg font-semibold text-ink">
          {t("apiKeys.webhooks.title")}
        </h2>
        <button type="button" className={primaryButton} onClick={() => setCreating(true)}>
          {t("apiKeys.webhooks.new")}
        </button>
      </div>
      <p className="mt-1 max-w-[640px] text-sm text-pretty text-ink-muted">
        {t("apiKeys.webhooks.intro")}
      </p>
      {hooks.isPending ? (
        <div className="mt-4">
          <AiSkeleton rows={2} height={52} />
        </div>
      ) : hooks.isError || !hooks.data ? (
        <ReadError message={t("apiKeys.webhooks.loadError")} onRetry={() => void hooks.refetch()} />
      ) : hooks.data.length === 0 ? (
        <p className="mt-4 border-t border-rule py-6 text-md text-ink-muted">
          {t("apiKeys.webhooks.empty")}
        </p>
      ) : (
        <ul aria-label={t("apiKeys.webhooks.title")} className="mt-4 border-t border-rule">
          {hooks.data.map((w) => (
            <li key={w.id} className="border-b border-rule py-3">
              <div className="flex items-baseline gap-3">
                <WebhookLink
                  base={base}
                  keyId={keyId}
                  webhookId={w.id}
                  className="min-w-0 truncate text-md font-medium text-ink underline-offset-4 compact:leading-11 hover:underline"
                >
                  {w.name}
                </WebhookLink>
                <span className={`text-sm ${w.enabled ? "text-ink-muted" : "text-warning"}`}>
                  {stateOf(w)}
                </span>
                <span className="num ml-auto shrink-0 text-sm text-ink-muted">
                  {t("apiKeys.webhooks.eventCount", { count: w.events.length })}
                </span>
              </div>
              <p className="mt-0.5 truncate text-sm text-ink-muted">{hostOf(w.url)}</p>
            </li>
          ))}
        </ul>
      )}
      {creating && <NewWebhookDialog keyId={keyId} onClose={() => setCreating(false)} />}
    </section>
  );
}

function NewWebhookDialog({ keyId, onClose }: { keyId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const reauth = useReauth();
  const create = useCreateKeyWebhook();
  const errorText = useWebhookErrorText();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const r = await reauth(() => create.mutateAsync([keyId, { name, url, events }]), {
      action: t("apiKeys.webhooks.createAction", { name: name.trim() }),
    }).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok && "secret" in r) return setSecret(r.secret);
    if (!r.ok) setError(errorText(r));
  }

  const title = t("apiKeys.webhooks.newTitle");
  if (secret)
    return (
      <Dialog title={title} onClose={onClose} width={600}>
        <SecretOnce title={t("apiKeys.webhooks.secret.shownTitle")} value={secret} onDone={onClose}>
          <p className="text-sm text-pretty text-ink-muted">{t("apiKeys.webhooks.secret.usage")}</p>
        </SecretOnce>
      </Dialog>
    );
  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={600}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("apiKeys.dialog.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={create.isPending}>
            {t("apiKeys.webhooks.create")}
          </button>
        </>
      )}
    >
      <form
        id={id}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <DialogField label={t("apiKeys.webhooks.name")} htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            data-autofocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </DialogField>
        <DialogField
          label={t("apiKeys.webhooks.url")}
          htmlFor={`${id}-url`}
          hint={t("apiKeys.webhooks.urlHint")}
        >
          <input
            id={`${id}-url`}
            value={url}
            type="text"
            inputMode="url"
            placeholder="https://"
            onChange={(e) => setUrl(e.target.value)}
            className={inputClass}
          />
        </DialogField>
        <EventsPicker value={events} onChange={setEvents} />
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
