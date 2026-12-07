import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { API_KEY_RATE_LIMIT_DEFAULT, API_KEY_RATE_LIMIT_MAX } from "@stubwise/shared";
import {
  useCreateApiKey,
  useProjects,
  useRoles,
  useUpdateApiKey,
  type ApiKeyPatch,
  type ApiKeyView,
} from "../../../data/queries";
import type { Project } from "../../../data/types";
import { useReauth } from "../../../layout/useReauth";
import { Dialog, DialogField, inputClass } from "../../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../../tasks/controls";
import { ApiKeySecret } from "./ApiKeySecret";

// Crea o modifica una chiave API (API pubbliche, fetta 1, Task 9). Due modi:
// - nell'Amministrazione (`scope: "instance"`) c'è tutto: «tutti i progetti» o
//   un elenco, il ruolo di progetto, il ruolo d'istanza (mai uno con
//   `instance.full_admin`: il server lo rifiuta, qui non si offre);
// - in Progetto → Settings (`scope: project`) il perimetro è il progetto, e
//   non c'è né «tutti» né il ruolo d'istanza.
// Creando, la riconferma e poi il segreto UNA volta (`ApiKeySecret`), nello
// stato del dialogo. Modificando si manda solo ciò che è cambiato. Gli
// errori del livello dati in parole, sotto il modulo.

type Scope = { kind: "instance" } | { kind: "project"; project: Pick<Project, "id" | "code" | "name"> };
type Refusal = { ok: false; error: string; reason?: string; missing?: string[] };

const FULL_ADMIN = "instance.full_admin";

/** La frase di un rifiuto (la riconferma annullata non dice niente). */
export function useApiKeyErrorText() {
  const { t } = useTranslation();
  return (r: Refusal): string | null => {
    if (r.error === "reauth_cancelled") return null;
    if (r.error === "forbidden") return t("apiKeys.errors.forbidden");
    if (r.error === "not_found") return t("apiKeys.errors.notFound");
    if (r.error === "escalation") {
      const names = (r.missing ?? []).map((p) => t(`permissions.${p}.label`, { defaultValue: p }));
      return t("apiKeys.errors.escalation", { permissions: names.join(", ") });
    }
    switch (r.reason) {
      case "empty_perimeter":
        return t("apiKeys.errors.emptyPerimeter");
      case "full_admin_not_allowed":
        return t("apiKeys.errors.fullAdmin");
      case "invalid_expiry":
        return t("apiKeys.errors.invalidExpiry");
      case "invalid_role_scope":
        return t("apiKeys.errors.invalidRoleScope");
      case "name":
        return t("apiKeys.errors.name");
      case "rate_limit":
        return t("apiKeys.errors.rateLimit");
      case "revoked":
        return t("apiKeys.errors.revoked");
      case "projects":
        return t("apiKeys.errors.projects");
      default:
        return t("apiKeys.errors.failed");
    }
  };
}

/** L'ultimo istante del giorno scelto (UTC): la chiave vale per tutto quel giorno. */
const endOfDay = (date: string): string => `${date}T23:59:59.000Z`;

export function ApiKeyDialog({
  scope,
  apiKey,
  onClose,
}: {
  scope: Scope;
  /** Assente: una chiave nuova. */
  apiKey?: ApiKeyView;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const reauth = useReauth();
  const errorText = useApiKeyErrorText();
  const create = useCreateApiKey();
  const update = useUpdateApiKey();
  const projects = useProjects().data ?? [];
  const rolesQuery = useRoles();
  const roles = rolesQuery.data ?? [];
  const projectRoles = roles.filter((r) => r.scope === "project");
  const instanceRoles = roles.filter((r) => r.scope === "instance" && !r.permissions.includes(FULL_ADMIN));
  const inInstance = scope.kind === "instance";
  // Un perimetro con progetti che chi guarda non vede non si tocca da qui: non li conosce.
  const perimeterLocked = !!apiKey && apiKey.hiddenProjectCount > 0;

  const [name, setName] = useState(apiKey?.name ?? "");
  const [allProjects, setAllProjects] = useState(apiKey?.allProjects ?? false);
  const [projectIds, setProjectIds] = useState<string[]>(
    apiKey ? apiKey.projects.map((p) => p.id) : scope.kind === "project" ? [scope.project.id] : [],
  );
  // Il ruolo di progetto SCELTO nel menu; null = non toccato. Senza scelta vale
  // quello della chiave o, per una chiave nuova, il preset Viewer dei ruoli
  // CARICATI (per chiave, non per nome né per l'id del seme: nella build «app»
  // gli id sono UUID), altrimenti il primo ruolo di progetto (review della #195).
  const [pickedRoleId, setPickedRoleId] = useState<string | null>(null);
  const defaultRoleId = projectRoles.find((r) => r.key === "viewer")?.id ?? projectRoles[0]?.id ?? "";
  const projectRoleId = pickedRoleId ?? apiKey?.projectRole?.id ?? defaultRoleId;
  // Una chiave nuova si crea solo coi ruoli caricati: prima il ruolo non c'è.
  const rolesReady = !!rolesQuery.data && projectRoleId !== "";
  const [instanceRoleId, setInstanceRoleId] = useState<string>(apiKey?.instanceRole?.id ?? "");
  const [rate, setRate] = useState(String(apiKey?.rateLimitPerMinute ?? API_KEY_RATE_LIMIT_DEFAULT));
  const [expires, setExpires] = useState(apiKey?.expiresAt?.slice(0, 10) ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  const toggleProject = (projectId: string) =>
    setProjectIds((ids) => (ids.includes(projectId) ? ids.filter((x) => x !== projectId) : [...ids, projectId]));

  /** Ciò che è cambiato rispetto alla chiave (modificando). */
  function patchOf(key: ApiKeyView): ApiKeyPatch {
    const patch: ApiKeyPatch = {};
    if (name.trim() !== key.name) patch.name = name;
    if (inInstance && !perimeterLocked) {
      if (allProjects !== key.allProjects) patch.allProjects = allProjects;
      const before = key.projects.map((p) => p.id).sort().join(",");
      if (!allProjects && [...projectIds].sort().join(",") !== before) patch.projectIds = projectIds;
    }
    // Solo se l'utente l'ha cambiato: una chiave senza ruolo leggibile non
    // manda una patch spuria del ruolo.
    if (pickedRoleId !== null && pickedRoleId !== key.projectRole?.id) patch.projectRoleId = pickedRoleId;
    if (inInstance && (instanceRoleId || null) !== (key.instanceRole?.id ?? null))
      patch.instanceRoleId = instanceRoleId || null;
    if (Number(rate) !== key.rateLimitPerMinute) patch.rateLimitPerMinute = Number(rate);
    const nextExpiry = expires ? endOfDay(expires) : null;
    if ((key.expiresAt?.slice(0, 10) ?? "") !== expires) patch.expiresAt = nextExpiry;
    return patch;
  }

  async function submit() {
    setError(null);
    setPending(true);
    const result = await (
      apiKey
        ? update.mutateAsync([apiKey.id, patchOf(apiKey)])
        : reauth(
            () =>
              create.mutateAsync({
                name,
                allProjects: inInstance && allProjects,
                projectIds: inInstance && allProjects ? [] : projectIds,
                projectRoleId,
                instanceRoleId: inInstance ? instanceRoleId || null : null,
                rateLimitPerMinute: Number(rate),
                expiresAt: expires ? endOfDay(expires) : null,
              }),
            { action: t("apiKeys.dialog.createAction", { name: name.trim() }) },
          )
    ).catch(() => ({ ok: false as const, error: "failed" }));
    setPending(false);
    if (!result.ok) return setError(errorText(result as Refusal));
    if ("token" in result && typeof result.token === "string") return setToken(result.token);
    onClose();
  }

  const title = apiKey ? t("apiKeys.dialog.editTitle", { name: apiKey.name }) : t("apiKeys.dialog.newTitle");

  if (token)
    return (
      <Dialog title={title} onClose={onClose} width={560}>
        <ApiKeySecret token={token} onDone={onClose} />
      </Dialog>
    );

  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={560}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("apiKeys.dialog.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending || (!apiKey && !rolesReady)}>
            {apiKey ? t("apiKeys.dialog.save") : t("apiKeys.dialog.create")}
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
        <DialogField label={t("apiKeys.dialog.name")} htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            data-autofocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </DialogField>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink">{t("apiKeys.dialog.perimeter")}</legend>
          {scope.kind === "project" ? (
            <p className="text-md text-ink">
              <span className="font-mono text-sm text-ink-muted">{scope.project.code}</span> {scope.project.name}
            </p>
          ) : perimeterLocked ? (
            <p className="text-sm text-ink-muted">{t("apiKeys.dialog.perimeterLocked")}</p>
          ) : (
            <>
              <label className="flex items-center gap-2 text-md text-ink">
                <input type="radio" name={`${id}-perimeter`} checked={allProjects} onChange={() => setAllProjects(true)} />
                {t("apiKeys.dialog.all")}
              </label>
              <label className="flex items-center gap-2 text-md text-ink">
                <input type="radio" name={`${id}-perimeter`} checked={!allProjects} onChange={() => setAllProjects(false)} />
                {t("apiKeys.dialog.some")}
              </label>
              {!allProjects && (
                <ul aria-label={t("apiKeys.dialog.some")} className="ml-6 flex max-h-48 flex-col gap-1 overflow-y-auto">
                  {projects.map((p) => (
                    <li key={p.id}>
                      <label className="flex items-center gap-2 text-md text-ink">
                        <input type="checkbox" checked={projectIds.includes(p.id)} onChange={() => toggleProject(p.id)} />
                        <span className="font-mono text-sm text-ink-muted">{p.code}</span>
                        <span className="min-w-0 truncate">{p.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </fieldset>

        <DialogField label={t("apiKeys.dialog.projectRole")} htmlFor={`${id}-prole`}>
          <select
            id={`${id}-prole`}
            value={projectRoleId}
            onChange={(e) => setPickedRoleId(e.target.value)}
            className={inputClass}
          >
            {projectRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </DialogField>

        {inInstance && (
          <DialogField
            label={t("apiKeys.dialog.instanceRole")}
            htmlFor={`${id}-irole`}
            hint={t("apiKeys.dialog.instanceRoleHint")}
          >
            <select
              id={`${id}-irole`}
              value={instanceRoleId}
              onChange={(e) => setInstanceRoleId(e.target.value)}
              className={inputClass}
            >
              <option value="">{t("apiKeys.dialog.noInstanceRole")}</option>
              {instanceRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </DialogField>
        )}

        <div className="flex flex-wrap gap-4">
          <DialogField label={t("apiKeys.dialog.rate")} htmlFor={`${id}-rate`}>
            <input
              id={`${id}-rate`}
              type="number"
              min={1}
              max={API_KEY_RATE_LIMIT_MAX}
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className={`${inputClass} w-32`}
            />
          </DialogField>
          <DialogField label={t("apiKeys.dialog.expires")} htmlFor={`${id}-expires`} hint={`${t("apiKeys.dialog.expiresEndOfDay")} ${t("apiKeys.dialog.noExpiry")}`}>
            <input
              id={`${id}-expires`}
              type="date"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
              className={inputClass}
            />
          </DialogField>
        </div>

        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
