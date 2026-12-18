import { checkSubfolderTemplate, DRIVE_SUBFOLDERS_MAX, type SubfolderTemplateError } from "@stubwise/shared";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DriveSettingsResult, ProjectDriveSettingsView } from "../../data/drive/milestoneFolders";
import { useProjectDriveSettings, useUpdateProjectDriveSettings } from "../../data/queries";
import { useProjectSettingsAccess } from "../../data/queries/projectSettings";
import type { Project } from "../../data/types";
import { inputClass } from "../../tasks-ui/Dialog";
import { PageError } from "../../tasks-ui/PageStates";
import { useToast } from "../../tasks-ui/Toast";
import { WarningBox } from "../admin/integrations/parts";
import { ErrorLine } from "../entry/parts";
import { ExternalGlyph, FolderGlyph } from "../drive/glyphs";
import { primaryButton, quietButton, secondaryButton } from "../tasks/controls";
import { SettingsFrame } from "./SettingsFrame";
import { ViewOnlyLine } from "./ViewOnly";

// Progetto → Settings → Drive (sviluppo prodotti, fetta 5, D2, D8, S3): la
// cartella madre in un Drive condiviso dove il service account dell'istanza
// crea le cartelle dei traguardi, e il modello delle sottocartelle che ognuna
// riceve. La madre si incolla (il link di una cartella) e Stubwise verifica
// che il service account ci arriva prima di salvarla. Ogni membro legge;
// scrive chi gestisce le impostazioni. Il modello si controlla anche qui con
// la regola condivisa (`checkSubfolderTemplate`): lo stesso errore, sotto la
// riga giusta, prima di chiedere al server.

/** La frase di un rifiuto della madre o del modello, uno per codice. */
function useDriveSettingsErrorText() {
  const { t } = useTranslation();
  return (r: Extract<DriveSettingsResult, { ok: false }>): string =>
    t(`settings.drive.errors.${r.error}`, { defaultValue: t("settings.drive.errors.failed") });
}

export function DriveSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const access = useProjectSettingsAccess(project.id).drive;
  const settings = useProjectDriveSettings(project.id);
  const result = settings.data;
  const canEdit = access.canEdit;
  return (
    <SettingsFrame title={t("settings.sections.drive")} intro={t("settings.drive.intro", { project: project.name })}>
      {!canEdit && <ViewOnlyLine action={access.editAction ?? "manageProjectSettings"} projectId={project.id} code={project.code} />}
      {settings.isError || (result && !result.ok) ? (
        <PageError message={t("settings.drive.errors.load")} onRetry={() => void settings.refetch()} />
      ) : !result ? (
        <p className="text-sm text-ink-faint">{t("taskUi.states.loading")}</p>
      ) : (
        <div className="flex flex-col gap-8">
          {!result.settings.serviceAccount.configured && <ServiceAccountMissing />}
          <ParentFolder project={project} settings={result.settings} canEdit={canEdit} />
          <SubfolderTemplate key={result.settings.subfolders.join("\u0000")} project={project} settings={result.settings} canEdit={canEdit} />
        </div>
      )}
    </SettingsFrame>
  );
}

/**
 * L'istanza non ha il service account: niente cartelle finché chi gestisce le
 * integrazioni non lo imposta. Le pagine delle impostazioni non decidono i
 * permessi: la frase rimanda all'Amministrazione, senza un link per chi forse
 * non la vede.
 */
function ServiceAccountMissing() {
  const { t } = useTranslation();
  return (
    <div data-service-account-missing>
      <WarningBox title={t("settings.drive.noServiceAccount.title")}>{t("settings.drive.noServiceAccount.body")}</WarningBox>
    </div>
  );
}

/** La cartella madre: nome e link dopo il salvataggio; si cambia incollandone un altro, si toglie. */
function ParentFolder({ project, settings, canEdit }: { project: Project; settings: ProjectDriveSettingsView; canEdit: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const headingId = useId();
  const toast = useToast();
  const errorText = useDriveSettingsErrorText();
  const update = useUpdateProjectDriveSettings();
  const parent = settings.parentFolder;
  const [editing, setEditing] = useState(false);
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const showForm = canEdit && (editing || !parent);

  async function save(value: string | null) {
    if (value !== null && !value.trim()) return setError(t("settings.drive.errors.invalid_folder_link"));
    setError(null);
    const r = await update.mutateAsync({ projectId: project.id, patch: { parentFolder: value === null ? null : value.trim() } }).catch(() => null);
    if (!r) return setError(t("settings.drive.errors.failed"));
    if (!r.ok) return setError(errorText(r));
    setEditing(false);
    setLink("");
    toast.show(t(value === null ? "settings.drive.parent.removed" : "settings.drive.parent.saved"));
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-md font-semibold text-ink">
        {t("settings.drive.parent.title")}
      </h2>
      <p className="max-w-[62ch] text-sm text-pretty text-ink-muted">{t("settings.drive.parent.intro")}</p>
      {parent ? (
        <div data-drive-parent className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-rule py-3">
          <span className="text-ink-muted">
            <FolderGlyph />
          </span>
          <span className="min-w-0 truncate text-md font-medium text-ink">{parent.name}</span>
          <a
            href={parent.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline"
          >
            {t("settings.drive.parent.open")}
            <ExternalGlyph />
          </a>
          {canEdit && !editing && (
            <span className="ml-auto flex gap-1">
              <button type="button" className={quietButton} onClick={() => setEditing(true)}>
                {t("settings.drive.parent.change")}
              </button>
              <button type="button" className={quietButton} disabled={update.isPending} onClick={() => void save(null)}>
                {t("settings.drive.parent.remove")}
              </button>
            </span>
          )}
        </div>
      ) : (
        <p className="border-y border-rule py-3 text-md text-ink-muted">{t("settings.drive.parent.none")}</p>
      )}
      {showForm && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void save(link);
          }}
        >
          <label htmlFor={id} className="text-sm font-medium text-ink">
            {t("settings.drive.parent.linkLabel")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id={id}
              value={link}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://drive.google.com/drive/folders/…"
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                setLink(e.target.value);
                setError(null);
              }}
              className={`${inputClass} max-w-[480px] flex-1`}
            />
            <button type="submit" className={primaryButton} disabled={update.isPending}>
              {t("settings.drive.parent.save")}
            </button>
            {parent && (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setEditing(false);
                  setLink("");
                  setError(null);
                }}
              >
                {t("settings.drive.cancel")}
              </button>
            )}
          </div>
          <span className="text-xs text-ink-muted">{t("settings.drive.parent.linkHint")}</span>
        </form>
      )}
      {/* Fuori dal campo: anche il rifiuto di «Remove» (senza il campo aperto) si vede. */}
      {error && <ErrorLine>{error}</ErrorLine>}
    </section>
  );
}

/** Il modello delle sottocartelle: un elenco di nomi, al più 20, un livello solo (S3). */
function SubfolderTemplate({ project, settings, canEdit }: { project: Project; settings: ProjectDriveSettingsView; canEdit: boolean }) {
  const { t } = useTranslation();
  const headingId = useId();
  const toast = useToast();
  const errorText = useDriveSettingsErrorText();
  const update = useUpdateProjectDriveSettings();
  const saved = settings.subfolders;
  const [names, setNames] = useState<string[]>(saved);
  const [problem, setProblem] = useState<{ error: SubfolderTemplateError; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Una lettura nuova (dopo il salvataggio, o di un altro) rimonta la sezione: la chiave è il modello salvato.
  const dirty = names.join("\u0000") !== saved.join("\u0000");

  async function save() {
    const check = checkSubfolderTemplate(names);
    if (!check.ok) return setProblem({ error: check.error, index: check.index });
    setProblem(null);
    setError(null);
    const r = await update.mutateAsync({ projectId: project.id, patch: { subfolders: check.names } }).catch(() => null);
    if (!r) return setError(t("settings.drive.errors.failed"));
    if (!r.ok) {
      if (r.subfolderError !== undefined && r.index !== undefined) return setProblem({ error: r.subfolderError, index: r.index });
      return setError(errorText(r));
    }
    toast.show(t("settings.drive.subfolders.saved"));
  }

  const problemText = (p: { error: SubfolderTemplateError; index: number }) =>
    t(`settings.drive.subfolders.errors.${p.error}`, { max: DRIVE_SUBFOLDERS_MAX, n: p.index + 1 });

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-md font-semibold text-ink">
        {t("settings.drive.subfolders.title")}
      </h2>
      <p className="max-w-[62ch] text-sm text-pretty text-ink-muted">{t("settings.drive.subfolders.intro", { max: DRIVE_SUBFOLDERS_MAX })}</p>
      {!canEdit ? (
        saved.length === 0 ? (
          <p className="border-y border-rule py-3 text-md text-ink-muted">{t("settings.drive.subfolders.none")}</p>
        ) : (
          <ul aria-label={t("settings.drive.subfolders.title")} className="border-t border-rule">
            {saved.map((name) => (
              <li key={name} className="border-b border-rule py-2 text-md text-ink">
                {name}
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          {names.length === 0 && <p className="text-md text-ink-muted">{t("settings.drive.subfolders.none")}</p>}
          <ol aria-label={t("settings.drive.subfolders.title")} className="flex flex-col gap-2">
            {names.map((name, i) => {
              const bad = problem && problem.index === i && problem.error !== "too_many";
              return (
                <li key={i} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="num w-6 shrink-0 text-right text-xs text-ink-muted">{i + 1}</span>
                    <input
                      value={name}
                      aria-label={t("settings.drive.subfolders.nameLabel", { n: i + 1 })}
                      aria-invalid={bad ? true : undefined}
                      onChange={(e) => {
                        setNames(names.map((n, j) => (j === i ? e.target.value : n)));
                        setProblem(null);
                      }}
                      className={`${inputClass} max-w-[360px] flex-1`}
                    />
                    <button
                      type="button"
                      className={quietButton}
                      aria-label={t("settings.drive.subfolders.removeLabel", { name: name || i + 1 })}
                      onClick={() => {
                        setNames(names.filter((_, j) => j !== i));
                        setProblem(null);
                      }}
                    >
                      {t("settings.drive.subfolders.remove")}
                    </button>
                  </div>
                  {bad && <ErrorLine>{problemText(problem)}</ErrorLine>}
                </li>
              );
            })}
          </ol>
          {problem?.error === "too_many" && <ErrorLine>{problemText(problem)}</ErrorLine>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={secondaryButton}
              disabled={names.length >= DRIVE_SUBFOLDERS_MAX}
              onClick={() => {
                setNames([...names, ""]);
                setProblem(null);
              }}
            >
              {t("settings.drive.subfolders.add")}
            </button>
            <button type="button" className={primaryButton} disabled={!dirty || update.isPending} onClick={() => void save()}>
              {t("settings.drive.subfolders.save")}
            </button>
          </div>
          {names.length >= DRIVE_SUBFOLDERS_MAX && (
            <p className="text-xs text-ink-muted">{t("settings.drive.subfolders.atMax", { max: DRIVE_SUBFOLDERS_MAX })}</p>
          )}
          {error && <ErrorLine>{error}</ErrorLine>}
        </>
      )}
    </section>
  );
}
