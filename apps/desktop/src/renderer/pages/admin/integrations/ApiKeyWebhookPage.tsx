import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useDeleteKeyWebhook,
  useKeyWebhook,
  useRotateKeyWebhookSecret,
  useTestKeyWebhook,
  useUpdateKeyWebhook,
  type ApiKeyWebhookView,
} from "../../../data/queries";
import { useReauth } from "../../../layout/useReauth";
import { formatDate } from "../../../notifications/time";
import { Dialog, DialogField, inputClass } from "../../../tasks-ui/Dialog";
import { useToast } from "../../../tasks-ui/Toast";
import { ReadError } from "../../preferences/parts";
import { SecretOnce } from "../../preferences/SecretOnce";
import { dangerSolidButton, primaryButton, quietButton, secondaryButton } from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { KeyLink, useGoToKey, type KeyBase } from "./apiKeyLinks";
import { EventsPicker, useWebhookErrorText, useWebhookState } from "./ApiKeyWebhooks";
import { IntegrationPage } from "./parts";
import { WebhookDeliveries } from "./WebhookDeliveries";

// La pagina di un webhook di una chiave (API pubbliche, fetta 3, Task 10):
// lo stato (acceso, spento a mano, spento dopo 24 ore di errori con
// «Turn back on»), nome/URL/eventi (un URL nuovo chiede la riconferma), il
// segreto (impostato il …; «Regenerate» con la riconferma, il nuovo una
// volta), la prova, l'eliminazione e lo storico delle consegne. Modello:
// `WebhooksPage` dei webhook in uscita.

export function ApiKeyWebhookPage({ keyId, webhookId, base }: { keyId: string; webhookId: string; base: KeyBase }) {
  const { t } = useTranslation();
  const hook = useKeyWebhook(keyId, webhookId);
  if (hook.isPending)
    return (
      <div className="p-8">
        <AiSkeleton rows={3} height={40} />
      </div>
    );
  if (hook.isError || !hook.data)
    return <ReadError message={t("apiKeys.webhooks.loadError")} onRetry={() => void hook.refetch()} />;
  const w = hook.data;
  return (
    <IntegrationPage title={w.name} intro={t("apiKeys.webhooks.pageIntro")}>
      <KeyLink base={base} keyId={keyId} className="text-sm text-ink-muted underline-offset-4 hover:underline">
        {t("apiKeys.webhooks.back")}
      </KeyLink>
      <StateRow keyId={keyId} webhook={w} />
      <WebhookForm key={`${w.id}:${w.url}:${w.name}`} keyId={keyId} webhook={w} />
      <SecretRow keyId={keyId} webhook={w} />
      <Actions keyId={keyId} webhook={w} base={base} />
      <WebhookDeliveries keyId={keyId} webhookId={w.id} enabled={w.enabled} />
    </IntegrationPage>
  );
}

function StateRow({ keyId, webhook: w }: { keyId: string; webhook: ApiKeyWebhookView }) {
  const { t } = useTranslation();
  const update = useUpdateKeyWebhook();
  const errorText = useWebhookErrorText();
  const toast = useToast();
  const stateOf = useWebhookState();
  const set = (enabled: boolean) =>
    void update.mutateAsync([keyId, w.id, { enabled }]).then((r) => {
      if (!r.ok) toast.error(errorText(r) ?? t("apiKeys.webhooks.errors.failed"));
    });
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-rule pt-4">
      {w.disabledReason === "failures" ? (
        <p className="text-md font-medium text-warning">{t("apiKeys.webhooks.offAfterErrors")}</p>
      ) : (
        <p className="text-md text-ink">{stateOf(w)}</p>
      )}
      <button
        type="button"
        className={w.enabled ? quietButton : primaryButton}
        disabled={update.isPending}
        onClick={() => set(!w.enabled)}
      >
        {w.enabled ? t("apiKeys.webhooks.turnOff") : t("apiKeys.webhooks.turnOn")}
      </button>
      {w.consecutiveFailures > 0 && (
        <span className="text-sm text-ink-muted">
          {t("apiKeys.webhooks.failures", { count: w.consecutiveFailures })}
        </span>
      )}
    </div>
  );
}

function WebhookForm({ keyId, webhook: w }: { keyId: string; webhook: ApiKeyWebhookView }) {
  const { t } = useTranslation();
  const id = useId();
  const reauth = useReauth();
  const update = useUpdateKeyWebhook();
  const errorText = useWebhookErrorText();
  const toast = useToast();
  const [name, setName] = useState(w.name);
  const [url, setUrl] = useState(w.url);
  const [events, setEvents] = useState<string[]>(w.events);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    const patch = {
      ...(name.trim() !== w.name ? { name } : {}),
      ...(url.trim() !== w.url ? { url } : {}),
      // Un server con eventi che questo client non conosce: gli eventi non si toccano.
      ...(!w.unknownEvents && [...events].sort().join() !== [...w.events].sort().join() ? { events } : {}),
    };
    if (Object.keys(patch).length === 0) return toast.show(t("apiKeys.webhooks.saved"));
    const run = () => update.mutateAsync([keyId, w.id, patch]);
    const r = await (patch.url !== undefined
      ? reauth(run, { action: t("apiKeys.webhooks.urlAction", { name: w.name }) })
      : run()
    ).catch(() => ({ ok: false as const, error: "failed" }));
    if (!r.ok) return setError(errorText(r));
    toast.show(t("apiKeys.webhooks.saved"));
  }

  return (
    <form
      id={id}
      noValidate
      className="mt-6 flex max-w-[640px] flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <DialogField label={t("apiKeys.webhooks.name")} htmlFor={`${id}-name`}>
        <input id={`${id}-name`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </DialogField>
      <DialogField label={t("apiKeys.webhooks.url")} htmlFor={`${id}-url`} hint={t("apiKeys.webhooks.urlHint")}>
        <input id={`${id}-url`} value={url} inputMode="url" onChange={(e) => setUrl(e.target.value)} className={inputClass} />
      </DialogField>
      <EventsPicker value={events} onChange={setEvents} disabled={!!w.unknownEvents} />
      {w.unknownEvents && <p className="text-sm text-ink-muted">{t("apiKeys.webhooks.unknownEvents")}</p>}
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className={primaryButton} disabled={update.isPending}>
          {t("apiKeys.webhooks.save")}
        </button>
      </div>
    </form>
  );
}

function SecretRow({ keyId, webhook: w }: { keyId: string; webhook: ApiKeyWebhookView }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-8 flex flex-col gap-1 border-t border-rule pt-4">
      <h2 className="text-md font-semibold text-ink">{t("apiKeys.webhooks.secret.title")}</h2>
      <p className="text-sm text-ink">{t("apiKeys.webhooks.secret.set", { date: formatDate(w.secretRotatedAt, i18n.language) })}</p>
      <p className="text-sm text-pretty text-ink-muted">{t("apiKeys.webhooks.secret.usage")}</p>
      <div className="mt-1">
        <button type="button" className={secondaryButton} onClick={() => setOpen(true)}>
          {t("apiKeys.webhooks.secret.regenerate")}
        </button>
      </div>
      {open && <RegenerateDialog keyId={keyId} webhook={w} onClose={() => setOpen(false)} />}
    </div>
  );
}

function RegenerateDialog({ keyId, webhook: w, onClose }: { keyId: string; webhook: ApiKeyWebhookView; onClose: () => void }) {
  const { t } = useTranslation();
  const rotate = useRotateKeyWebhookSecret();
  const reauth = useReauth();
  const errorText = useWebhookErrorText();
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    const r = await reauth(() => rotate.mutateAsync([keyId, w.id]), {
      action: t("apiKeys.webhooks.secret.action", { name: w.name }),
    }).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok && "secret" in r) return setSecret(r.secret);
    if (!r.ok) setError(errorText(r));
  }
  return (
    <Dialog
      title={t("apiKeys.webhooks.secret.dialogTitle", { name: w.name })}
      onClose={onClose}
      width={560}
      footer={
        secret ? undefined : (
          <>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t("apiKeys.dialog.cancel")}
            </button>
            <button type="button" data-autofocus className={dangerSolidButton} disabled={rotate.isPending} onClick={() => void run()}>
              {t("apiKeys.webhooks.secret.regenerate")}
            </button>
          </>
        )
      }
    >
      {secret ? (
        <SecretOnce title={t("apiKeys.webhooks.secret.shownTitle")} value={secret} onDone={onClose} />
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-md text-pretty text-ink">{t("apiKeys.webhooks.secret.dialogBody")}</p>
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

function Actions({ keyId, webhook: w, base }: { keyId: string; webhook: ApiKeyWebhookView; base: KeyBase }) {
  const { t } = useTranslation();
  const toast = useToast();
  const test = useTestKeyWebhook();
  const remove = useDeleteKeyWebhook();
  const errorText = useWebhookErrorText();
  const [deleting, setDeleting] = useState(false);
  const goToKey = useGoToKey();
  return (
    <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-rule pt-4">
      <button
        type="button"
        className={secondaryButton}
        disabled={!w.enabled || test.isPending}
        title={w.enabled ? undefined : t("apiKeys.webhooks.errors.disabled")}
        onClick={() =>
          void test.mutateAsync([keyId, w.id]).then((r) => {
            if (r.ok) toast.show(t("apiKeys.webhooks.testQueued"));
            else toast.error(errorText(r) ?? t("apiKeys.webhooks.errors.failed"));
          })
        }
      >
        {t("apiKeys.webhooks.test")}
      </button>
      <button type="button" className={quietButton} onClick={() => setDeleting(true)}>
        {t("apiKeys.webhooks.delete")}
      </button>
      {deleting && (
        <Dialog
          title={t("apiKeys.webhooks.deleteTitle", { name: w.name })}
          description={t("apiKeys.webhooks.deleteBody")}
          onClose={() => setDeleting(false)}
          width={440}
          footer={
            <>
              <button type="button" className={secondaryButton} onClick={() => setDeleting(false)}>
                {t("apiKeys.dialog.cancel")}
              </button>
              <button
                type="button"
                data-autofocus
                className={dangerSolidButton}
                disabled={remove.isPending}
                onClick={() =>
                  void remove.mutateAsync([keyId, w.id]).then((r) => {
                    setDeleting(false);
                    if (!r.ok) return toast.error(errorText(r) ?? t("apiKeys.webhooks.errors.failed"));
                    toast.show(t("apiKeys.webhooks.deleted", { name: w.name }));
                    void goToKey(base, keyId);
                  })
                }
              >
                {t("apiKeys.webhooks.delete")}
              </button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </div>
  );
}
