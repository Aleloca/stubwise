import { OAUTH_RATE_LIMIT_DEFAULT, OAUTH_RATE_LIMIT_MAX } from "@stubwise/shared";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useCreateOAuthApp,
  useOAuthApps,
  useProjects,
  useRegenerateOAuthAppSecret,
  useRevokeOAuthAppForAll,
  useSetOAuthAppDisabled,
  useUpdateOAuthApp,
  type OAuthAppView,
} from "../../../data/queries";
import { useReauth } from "../../../layout/useReauth";
import { formatDate } from "../../../notifications/time";
import { Dialog, DialogField, inputClass } from "../../../tasks-ui/Dialog";
import { useToast } from "../../../tasks-ui/Toast";
import { ReadError } from "../../preferences/parts";
import { SecretOnce } from "../../preferences/SecretOnce";
import { dangerSolidButton, primaryButton, quietButton, secondaryButton } from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { IntegrationPage } from "./parts";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6): Amministrazione → OAuth
// apps, con `oauth_apps.manage`. Un'app esterna fa entrare una persona con il
// suo account Stubwise e agisce per lei, solo nei progetti scelti qui e da lei
// consentiti. Creare, modificare, rigenerare il segreto e «Sign everyone out»
// chiedono la riconferma; il segreto si vede UNA volta. Le app non si
// eliminano: si disattivano (la storia ne dice il nome).

type Refusal = { ok: false; error: string; reason?: string };

function useErrorText() {
  const { t } = useTranslation();
  return (r: Refusal): string | null => {
    if (r.error === "reauth_cancelled") return null;
    if (r.error === "forbidden") return t("oauthApps.errors.forbidden");
    if (r.error === "not_found") return t("oauthApps.errors.notFound");
    switch (r.reason) {
      case "invalid_name":
        return t("oauthApps.errors.name");
      case "invalid_rate_limit":
        return t("oauthApps.errors.rateLimit");
      case "name_taken":
        return t("oauthApps.errors.nameTaken");
      case "invalid_redirect_uri":
        return t("oauthApps.errors.redirectUri");
      case "empty_projects":
        return t("oauthApps.errors.projects");
      default:
        return t("oauthApps.errors.failed");
    }
  };
}

/** `/admin/oauth-apps`. */
export function OAuthAppsPage() {
  const { t } = useTranslation();
  const apps = useOAuthApps();
  const [editing, setEditing] = useState<OAuthAppView | "new" | null>(null);
  const [secretOf, setSecretOf] = useState<OAuthAppView | null>(null);
  const [signingOut, setSigningOut] = useState<OAuthAppView | null>(null);
  return (
    <IntegrationPage
      title={t("oauthApps.title")}
      intro={t("oauthApps.intro")}
      action={
        <button type="button" className={primaryButton} onClick={() => setEditing("new")}>
          {t("oauthApps.new")}
        </button>
      }
    >
      <div className="mt-6">
        {apps.isPending ? (
          <AiSkeleton rows={2} height={64} />
        ) : apps.isError || !apps.data ? (
          <ReadError message={t("oauthApps.loadError")} onRetry={() => void apps.refetch()} />
        ) : apps.data.length === 0 ? (
          <p className="border-t border-rule py-6 text-md text-ink-muted">{t("oauthApps.empty")}</p>
        ) : (
          <ul aria-label={t("oauthApps.title")} className="border-t border-rule">
            {apps.data.map((a) => (
              <AppRow key={a.id} app={a} onEdit={() => setEditing(a)} onSecret={() => setSecretOf(a)} onSignOut={() => setSigningOut(a)} />
            ))}
          </ul>
        )}
      </div>
      {editing && <AppDialog app={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {secretOf && <SecretDialog app={secretOf} onClose={() => setSecretOf(null)} />}
      {signingOut && <SignOutDialog app={signingOut} onClose={() => setSigningOut(null)} />}
    </IntegrationPage>
  );
}

function AppRow({ app: a, onEdit, onSecret, onSignOut }: { app: OAuthAppView; onEdit: () => void; onSecret: () => void; onSignOut: () => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const errorText = useErrorText();
  const setDisabled = useSetOAuthAppDisabled();
  const disabled = a.disabledAt !== null;
  const details = [
    t("oauthApps.connected", { count: a.connectedCount }),
    t("oauthApps.rate", { count: a.rateLimitPerMinute }),
    a.createdBy ? t("oauthApps.createdBy", { name: a.createdBy.name, date: formatDate(a.createdAt, i18n.language) }) : null,
  ].filter((x): x is string => !!x);
  return (
    <li aria-label={a.name} className="flex flex-wrap items-start gap-x-4 gap-y-1 border-b border-rule py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-md font-semibold text-ink">{a.name}</span>
          {disabled && <span className="text-xs text-ink-faint">{t("oauthApps.disabled")}</span>}
        </span>
        <span className="font-mono text-sm text-ink-muted">{a.clientId}</span>
        <span className="text-sm text-ink">{a.projects.map((p) => p.code).join(", ")}</span>
        <span className="text-sm text-ink-muted">{a.redirectUris.join(" · ")}</span>
        <span className="text-xs text-ink-faint">{details.join(" · ")}</span>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        <button type="button" className={quietButton} aria-label={t("oauthApps.editLabel", { name: a.name })} onClick={onEdit}>
          {t("oauthApps.edit")}
        </button>
        <button type="button" className={quietButton} aria-label={t("oauthApps.secretLabel", { name: a.name })} onClick={onSecret}>
          {t("oauthApps.regenerate")}
        </button>
        <button
          type="button"
          className={quietButton}
          disabled={setDisabled.isPending}
          onClick={() =>
            void setDisabled.mutateAsync([a.id, !disabled]).then((r) => {
              if (r.ok) toast.show(t(disabled ? "oauthApps.enabledToast" : "oauthApps.disabledToast", { name: a.name }));
              else toast.error(errorText(r as Refusal) ?? t("oauthApps.errors.failed"));
            })
          }
        >
          {t(disabled ? "oauthApps.enable" : "oauthApps.disable")}
        </button>
        <button type="button" className={quietButton} aria-label={t("oauthApps.signOutLabel", { name: a.name })} onClick={onSignOut}>
          {t("oauthApps.signOut")}
        </button>
      </div>
    </li>
  );
}

/** Crea o modifica: nome, URL di ritorno (uno per riga), progetti ammessi. */
function AppDialog({ app, onClose }: { app: OAuthAppView | null; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const reauth = useReauth();
  const errorText = useErrorText();
  const create = useCreateOAuthApp();
  const update = useUpdateOAuthApp();
  const projects = useProjects().data ?? [];
  const [name, setName] = useState(app?.name ?? "");
  const [uris, setUris] = useState(app?.redirectUris.join("\n") ?? "");
  const [projectIds, setProjectIds] = useState<string[]>(app?.projects.map((p) => p.id) ?? []);
  const [rate, setRate] = useState(String(app?.rateLimitPerMinute ?? OAUTH_RATE_LIMIT_DEFAULT));
  const [secret, setSecret] = useState<{ clientId: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const toggle = (pid: string) => setProjectIds((ids) => (ids.includes(pid) ? ids.filter((x) => x !== pid) : [...ids, pid]));

  async function submit() {
    setError(null);
    setPending(true);
    const input = {
      name: name.trim(),
      redirectUris: uris.split("\n").map((u) => u.trim()).filter(Boolean),
      projectIds,
      // Un valore che non è un intero lo rifiuta il servizio (`invalid_rate_limit`), con la sua frase.
      rateLimitPerMinute: Number.isInteger(Number(rate)) ? Number(rate) : -1,
    };
    const failed = () => ({ ok: false as const, error: "failed" });
    if (app) {
      const r = await reauth(() => update.mutateAsync([app.id, input]), { action: t("oauthApps.editAction", { name: app.name }) }).catch(failed);
      setPending(false);
      if (r.ok) return onClose();
      return setError(errorText(r as Refusal));
    }
    const r = await reauth(() => create.mutateAsync(input), { action: t("oauthApps.createAction") }).catch(failed);
    setPending(false);
    if (r.ok && "clientSecret" in r) return setSecret({ clientId: r.app.clientId, value: r.clientSecret });
    setError(errorText(r as Refusal));
  }

  return (
    <Dialog
      title={app ? t("oauthApps.dialog.editTitle", { name: app.name }) : t("oauthApps.dialog.newTitle")}
      onClose={onClose}
      width={560}
      footer={
        secret ? undefined : (
          <>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t("oauthApps.dialog.cancel")}
            </button>
            <button type="submit" form={id} className={primaryButton} disabled={pending}>
              {app ? t("oauthApps.dialog.save") : t("oauthApps.dialog.create")}
            </button>
          </>
        )
      }
    >
      {secret ? (
        <SecretOnce title={t("oauthApps.secret.title")} value={secret.value} onDone={onClose}>
          <p className="text-sm text-pretty text-ink-muted">{t("oauthApps.secret.usage", { clientId: secret.clientId })}</p>
        </SecretOnce>
      ) : (
        <form
          id={id}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogField label={t("oauthApps.dialog.name")} htmlFor={`${id}-name`}>
            <input id={`${id}-name`} data-autofocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </DialogField>
          <DialogField label={t("oauthApps.dialog.redirectUris")} htmlFor={`${id}-uris`}>
            <textarea id={`${id}-uris`} rows={3} value={uris} onChange={(e) => setUris(e.target.value)} className={inputClass} />
          </DialogField>
          <p className="-mt-2 text-xs text-ink-muted">{t("oauthApps.dialog.redirectHint")}</p>
          <DialogField label={t("oauthApps.dialog.rate")} htmlFor={`${id}-rate`}>
            <input
              id={`${id}-rate`}
              type="number"
              min={1}
              max={OAUTH_RATE_LIMIT_MAX}
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className={inputClass}
            />
          </DialogField>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink">{t("oauthApps.dialog.projects")}</legend>
            <ul aria-label={t("oauthApps.dialog.projects")} className="flex max-h-48 flex-col gap-1 overflow-y-auto">
              {projects.map((p) => (
                <li key={p.id}>
                  <label className="flex items-center gap-2 text-md text-ink">
                    <input type="checkbox" checked={projectIds.includes(p.id)} onChange={() => toggle(p.id)} />
                    <span className="font-mono text-sm text-ink-muted">{p.code}</span>
                    <span className="min-w-0 truncate">{p.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-critical">
              {error}
            </p>
          )}
        </form>
      )}
    </Dialog>
  );
}

/** Rigenera il segreto: la riconferma, poi il valore nuovo una volta; il vecchio smette subito. */
function SecretDialog({ app, onClose }: { app: OAuthAppView; onClose: () => void }) {
  const { t } = useTranslation();
  const regenerate = useRegenerateOAuthAppSecret();
  const reauth = useReauth();
  const errorText = useErrorText();
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    const r = await reauth(() => regenerate.mutateAsync(app.id), { action: t("oauthApps.regenerateAction", { name: app.name }) }).catch(() => ({
      ok: false as const,
      error: "failed",
    }));
    if (r.ok && "clientSecret" in r) return setValue(r.clientSecret);
    if (!r.ok) setError(errorText(r as Refusal));
  }
  return (
    <Dialog
      title={t("oauthApps.regenerateTitle", { name: app.name })}
      onClose={onClose}
      width={520}
      footer={
        value ? undefined : (
          <>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t("oauthApps.dialog.cancel")}
            </button>
            <button type="button" data-autofocus className={dangerSolidButton} disabled={regenerate.isPending} onClick={() => void run()}>
              {t("oauthApps.regenerate")}
            </button>
          </>
        )
      }
    >
      {value ? (
        <SecretOnce title={t("oauthApps.secret.title")} value={value} onDone={onClose}>
          <p className="text-sm text-pretty text-ink-muted">{t("oauthApps.secret.usage", { clientId: app.clientId })}</p>
        </SecretOnce>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-md text-pretty text-ink">{t("oauthApps.regenerateBody")}</p>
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

/** «Sign everyone out»: consensi e token di tutti; ognuno rientra e riconsente. */
function SignOutDialog({ app, onClose }: { app: OAuthAppView; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const reauth = useReauth();
  const errorText = useErrorText();
  const revoke = useRevokeOAuthAppForAll();
  return (
    <Dialog
      title={t("oauthApps.signOutTitle", { name: app.name })}
      description={t("oauthApps.signOutBody")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("oauthApps.dialog.cancel")}
          </button>
          <button
            type="button"
            data-autofocus
            className={dangerSolidButton}
            disabled={revoke.isPending}
            onClick={() =>
              void reauth(() => revoke.mutateAsync(app.id), { action: t("oauthApps.signOutAction", { name: app.name }) })
                .catch(() => ({ ok: false as const, error: "failed" }))
                .then((r) => {
                  onClose();
                  if (r.ok) toast.show(t("oauthApps.signedOutToast", { name: app.name }));
                  else {
                    const text = errorText(r as Refusal);
                    if (text) toast.error(text);
                  }
                })
            }
          >
            {t("oauthApps.signOut")}
          </button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
