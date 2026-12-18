import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useGoogleServiceAccount,
  useRemoveGoogleServiceAccount,
  useSetGoogleServiceAccount,
} from "../../../data/queries";
import { useReauth } from "../../../layout/useReauth";
import { formatDate } from "../../../notifications/time";
import { Dialog, inputClass } from "../../../tasks-ui/Dialog";
import { useToast } from "../../../tasks-ui/Toast";
import { ErrorLine } from "../../entry/parts";
import { ReadError } from "../../preferences/parts";
import { dangerSolidButton, primaryButton, secondaryButton } from "../../tasks/controls";
import { AiSkeleton } from "../ai/parts";
import { Dot, useRefusalWords } from "./parts";

// Il service account Google dell'istanza (sviluppo prodotti, fetta 5, D5/D6),
// in fondo alla pagina Google Workspace: crea le cartelle dei traguardi nel
// Drive condiviso dove lo si aggiunge come «Gestore contenuti», senza delega a
// livello di dominio. La chiave JSON si incolla e non torna mai indietro:
// la riga dice solo l'email, quando e da chi. Impostarla e toglierla chiedono
// la riconferma, come gli altri segreti d'istanza.

type Dialogs = "set" | "remove" | null;

export function GoogleServiceAccountSection() {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const sa = useGoogleServiceAccount();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const configured = sa.data?.configured === true;

  return (
    <section aria-labelledby={headingId} className="mt-10 flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="text-lg font-semibold text-ink">
            {t("admin.google.serviceAccount.title")}
          </h2>
          <p className="mt-1 max-w-[62ch] text-md text-pretty text-ink-muted">{t("admin.google.serviceAccount.intro")}</p>
        </div>
        {sa.data && (
          <button type="button" className={configured ? secondaryButton : primaryButton} onClick={() => setDialog("set")}>
            {t(configured ? "admin.google.serviceAccount.replace" : "admin.google.serviceAccount.set")}
          </button>
        )}
      </div>
      {sa.isPending ? (
        <AiSkeleton rows={1} height={60} />
      ) : sa.isError ? (
        <ReadError message={t("admin.google.serviceAccount.loadError")} onRetry={() => void sa.refetch()} />
      ) : configured ? (
        <div data-service-account className="flex min-h-[60px] items-center gap-3 border-y border-rule py-2 pl-1">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span title={sa.data.email ?? ""} className="truncate text-md font-semibold text-ink">
              {sa.data.email}
            </span>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-ink-muted">
              {sa.data.configuredAt && (
                <span className="num">
                  {t("admin.google.serviceAccount.configuredOn", { date: formatDate(sa.data.configuredAt, i18n.language) })}
                </span>
              )}
              {sa.data.configuredBy && (
                <>
                  <Dot />
                  <span className="min-w-0 truncate">{t("admin.google.serviceAccount.configuredBy", { name: sa.data.configuredBy.label })}</span>
                </>
              )}
            </p>
          </div>
          <button type="button" className={secondaryButton} onClick={() => setDialog("remove")}>
            {t("admin.google.serviceAccount.remove")}
          </button>
        </div>
      ) : (
        <p className="border-y border-rule py-4 text-md text-ink">{t("admin.google.serviceAccount.empty")}</p>
      )}
      <ol className="flex max-w-[62ch] list-decimal flex-col gap-1 pl-5 text-sm text-pretty text-ink-muted">
        <li>{t("admin.google.serviceAccount.howCreate")}</li>
        <li>{t("admin.google.serviceAccount.howShare")}</li>
        <li>{t("admin.google.serviceAccount.howParent")}</li>
      </ol>
      <p className="max-w-[62ch] text-sm text-pretty text-ink-muted">{t("admin.google.serviceAccount.noDelegation")}</p>
      {dialog === "set" && <SetKeyDialog replacing={configured} onClose={() => setDialog(null)} />}
      {dialog === "remove" && sa.data?.email && <RemoveDialog email={sa.data.email} onClose={() => setDialog(null)} />}
    </section>
  );
}

/** «Set key…» / «Replace key…»: la chiave JSON incollata, poi la riconferma. */
function SetKeyDialog({ replacing, onClose }: { replacing: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const set = useSetGoogleServiceAccount();
  const reauth = useReauth();
  const toast = useToast();
  const refusalWords = useRefusalWords();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!key.trim()) return setError(t("admin.google.serviceAccount.errors.empty"));
    setBusy(true);
    const result = await reauth(() => set.mutateAsync(key), { action: t("admin.google.serviceAccount.setAction") }).catch(() => null);
    setBusy(false);
    if (result === null) return setError(t("admin.integrations.saveFailed"));
    if (!result.ok) {
      if (result.error === "invalid" && (result.reason === "invalid_key" || result.reason === "token_failed"))
        return setError(t(`admin.google.serviceAccount.errors.${result.reason}`));
      return setError(refusalWords(result.error) || null);
    }
    toast.show(t("admin.google.serviceAccount.saved", { email: result.serviceAccount.email ?? "" }));
    onClose();
  }

  return (
    <Dialog
      title={t(replacing ? "admin.google.serviceAccount.replaceTitle" : "admin.google.serviceAccount.setTitle")}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("admin.integrations.cancel")}
          </button>
          <button type="button" disabled={busy} className={`${primaryButton} disabled:opacity-40`} onClick={() => void submit()}>
            {t("admin.google.serviceAccount.save")}
          </button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {t("admin.google.serviceAccount.keyLabel")}
        </label>
        <textarea
          id={id}
          value={key}
          autoFocus
          rows={8}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          placeholder={t("admin.google.serviceAccount.keyPlaceholder")}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
          className={`${inputClass} h-auto font-code text-sm`}
        />
        <span className="text-xs text-ink-muted">{t("admin.google.serviceAccount.keyHint")}</span>
      </div>
      {error && <ErrorLine>{error}</ErrorLine>}
    </Dialog>
  );
}

/** «Remove…»: la conferma, poi la riconferma. Le cartelle già create restano. */
function RemoveDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useRemoveGoogleServiceAccount();
  const reauth = useReauth();
  const toast = useToast();
  const refusalWords = useRefusalWords();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    const result = await reauth(() => remove.mutateAsync(undefined), { action: t("admin.google.serviceAccount.removeAction") }).catch(() => null);
    setBusy(false);
    if (result === null) return setError(t("admin.integrations.saveFailed"));
    if (!result.ok) return setError(refusalWords(result.error) || null);
    toast.show(t("admin.google.serviceAccount.removed"));
    onClose();
  }

  return (
    <Dialog
      title={t("admin.google.serviceAccount.removeTitle")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("admin.integrations.cancel")}
          </button>
          <button type="button" disabled={busy} className={`${dangerSolidButton} disabled:opacity-40`} onClick={() => void submit()}>
            {t("admin.google.serviceAccount.removeSubmit")}
          </button>
        </>
      }
    >
      <p className="text-md text-pretty text-ink">{t("admin.google.serviceAccount.removeBody", { email })}</p>
      {error && <ErrorLine>{error}</ErrorLine>}
    </Dialog>
  );
}
