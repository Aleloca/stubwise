import { useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DESCRIPTION_MAX,
  NAME_MAX,
  useProjectSettings,
  useSetDocsModule,
  useUpdateProjectGeneral,
  useSetProjectWorkspace,
  useWorkspaceEffect,
  useWorkspaceOfProject,
  useWorkspaces,
  workspacesAvailable,
  type ProjectSettingsView,
  type WorkspaceOperation,
} from "../../data/queries";
import { useReauth } from "../../layout/useReauth";
import { useToast } from "../../tasks-ui/Toast";
import { useRefusalWords } from "../projects/workspaces/dialogs";
import { EffectLine, blocks } from "../projects/workspaces/EffectLine";
import type { Project } from "../../data/types";
import { ErrorLine } from "../entry/parts";
import { queryState } from "../home/blocks/BlockSection";
import { useFlash } from "../preferences/parts";
import { Switch } from "../preferences/SubscriptionRow";
import { primaryButton, secondaryButton } from "../tasks/controls";
import {
  LeaveConfirm,
  SavedNote,
  SettingsFrame,
  SettingsState,
  useLeaveGuard,
  useSettingsWrite,
} from "./SettingsFrame";
import { ViewOnlyLine } from "./ViewOnly";

// Progetto → Settings → General (shape project-settings.md «General»):
// «come si chiama?». Nome e descrizione si cambiano con
// `project.settings.manage` (lo dice `access.general` della lettura), e dal
// 10 dic 2026 anche il codice: il vecchio resta come alias, i link vecchi
// aprono ancora il progetto, e la riga sotto il campo lo dice. Save acceso solo con
// una modifica, «Saved» accanto per 2 s; il nome nuovo arriva da solo in
// colonna, binario e ⌘K (le aree che la scrittura ricarica). In sola
// lettura: i valori come testo e la riga ○, nessun bottone.

const fieldClass =
  "w-full rounded-md border border-rule-strong bg-transparent px-2.5 text-md text-ink placeholder:text-ink-faint compact:min-h-11 transition-colors duration-[var(--duration-fast)] ease-out hover:border-ink/40 focus-visible:border-transparent aria-invalid:border-critical";

export function GeneralSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const settings = useProjectSettings(project.id);
  return (
    <SettingsFrame title={t("settings.sections.general")} intro={t("settings.general.intro")}>
      <SettingsState
        state={queryState([settings])}
        error={t("settings.common.loadError", { code: project.code })}
        rows={3}
      >
        {settings.data && (
          <>
            <GeneralForm
              // Una lettura nuova dopo un salvataggio non rimonta: la bozza la azzera chi salva.
              view={settings.data}
              onReload={() => void settings.refetch()}
            />
            <DocsModule view={settings.data} onReload={() => void settings.refetch()} />
            {workspacesAvailable() && <WorkspaceRow project={project} />}
          </>
        )}
      </SettingsState>
    </SettingsFrame>
  );
}

function GeneralForm({ view, onReload }: { view: ProjectSettingsView; onReload: () => void }) {
  const { t } = useTranslation();
  const access = view.access.general;
  const update = useUpdateProjectGeneral();
  const toast = useToast();
  const write = useSettingsWrite(view.code, onReload);
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [justSaved, flash] = useFlash();
  const lineId = useId();
  const nameId = useId();
  const descriptionId = useId();
  const codeId = useId();
  const draftName = name ?? view.name;
  const draftDescription = description ?? view.description;
  const draftCode = code ?? view.code;
  const codeChanged = draftCode !== view.code;
  const dirty = draftName !== view.name || draftDescription !== view.description || codeChanged;

  const guard = useLeaveGuard(access.canEdit && dirty);

  // Permesso perso nel frattempo: la bozza si perde, e la frase lo dice.
  if (!access.canEdit && (name !== null || description !== null || code !== null)) {
    setName(null);
    setDescription(null);
    setCode(null);
  }

  async function save() {
    if (!dirty || busy) return;
    // Formato (`code`) e codice preso, attuale o vecchio di un altro progetto
    // (`code_taken`), li dice il livello dati: l'errore va sotto il campo.
    setBusy(true);
    setInvalid(null);
    await write.run(
      () =>
        update.mutateAsync({
          projectId: view.projectId,
          ...(draftName !== view.name ? { name: draftName } : {}),
          ...(draftDescription !== view.description ? { description: draftDescription } : {}),
          ...(codeChanged ? { code: draftCode } : {}),
        }),
      setInvalid,
      // Il seguito sta in `onDone`: vale anche dopo un Retry riuscito.
      () => {
        guard.clear();
        setName(null);
        setDescription(null);
        setCode(null);
        flash();
        // La pagina passa all'indirizzo col codice nuovo e si rimonta: «Saved»
        // accanto al bottone non si vedrebbe, il toast sì.
        if (codeChanged) toast.show(t("settings.general.codeSaved", { code: draftCode }));
      },
    );
    setBusy(false);
  }

  if (!access.canEdit)
    return (
      <>
        {write.lost && <div className="pb-3">{write.message}</div>}
        <ViewOnlyLine
          id={lineId}
          action={access.editAction ?? "manageProjectSettings"}
          projectId={view.projectId}
          code={view.code}
        />
        <dl className="@container border-t border-rule">
          <Row label={t("settings.general.name")}>
            <dd className="text-md text-ink [overflow-wrap:anywhere] @min-[720px]:pt-2">
              {view.name}
            </dd>
          </Row>
          <Row label={t("settings.general.description")}>
            <dd
              className={`max-w-[72ch] text-md whitespace-pre-line [overflow-wrap:anywhere] @min-[720px]:pt-2 ${view.description ? "text-ink" : "text-ink-muted"}`}
            >
              {view.description || t("settings.general.noDescription")}
            </dd>
          </Row>
          <CodeRow code={view.code} />
        </dl>
      </>
    );

  const nameError = invalid === "name" ? t("settings.general.nameError") : null;
  const descriptionError =
    invalid === "description" ? t("settings.general.descriptionError") : null;
  const codeError =
    invalid === "code"
      ? t("settings.general.codeFormatError")
      : invalid === "code_taken"
        ? t("settings.general.codeTakenError", { next: draftCode })
        : null;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <dl className="@container border-t border-rule">
        <Row label={t("settings.general.name")} htmlFor={nameId}>
          <dd className="flex flex-col gap-1.5">
            <input
              id={nameId}
              value={draftName}
              maxLength={NAME_MAX}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${nameId}-error` : undefined}
              onChange={(e) => {
                setName(e.target.value);
                if (invalid === "name") setInvalid(null);
              }}
              className={`${fieldClass} h-9`}
            />
            {nameError && <ErrorLine id={`${nameId}-error`}>{nameError}</ErrorLine>}
          </dd>
        </Row>
        <Row
          label={t("settings.general.description")}
          note={t("settings.general.optional")}
          htmlFor={descriptionId}
        >
          <dd className="flex flex-col gap-1.5">
            <textarea
              id={descriptionId}
              rows={4}
              value={draftDescription}
              maxLength={DESCRIPTION_MAX}
              placeholder={t("settings.general.descriptionPlaceholder")}
              aria-invalid={descriptionError ? true : undefined}
              aria-describedby={`${descriptionId}-hint${descriptionError ? ` ${descriptionId}-error` : ""}`}
              onChange={(e) => {
                setDescription(e.target.value);
                if (invalid === "description") setInvalid(null);
              }}
              // Quattro righe che crescono fino a dieci, poi scorre.
              className={`${fieldClass} max-h-[218px] min-h-[98px] resize-none py-2 leading-5 [field-sizing:content]`}
            />
            <p id={`${descriptionId}-hint`} className="text-xs text-ink-muted">
              {t("settings.general.descriptionHint")}
            </p>
            {descriptionError && (
              <ErrorLine id={`${descriptionId}-error`}>{descriptionError}</ErrorLine>
            )}
          </dd>
        </Row>
        <Row label={t("settings.general.code")} htmlFor={codeId}>
          <dd className="flex flex-col gap-1.5">
            <input
              id={codeId}
              value={draftCode}
              maxLength={6}
              autoComplete="off"
              spellCheck={false}
              data-project-code
              aria-invalid={codeError ? true : undefined}
              aria-describedby={`${codeId}-hint${codeError ? ` ${codeId}-error` : ""}`}
              onChange={(e) => {
                // Maiuscole da sole, come nel dialogo «New project».
                setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
                if (invalid === "code" || invalid === "code_taken") setInvalid(null);
              }}
              className={`${fieldClass} num h-9 max-w-[12ch] font-semibold tracking-[0.04em]`}
            />
            <p id={`${codeId}-hint`} className="max-w-[62ch] text-xs text-pretty text-ink-muted">
              {codeChanged && draftCode
                ? t("settings.general.codeChange", { code: view.code, next: draftCode })
                : t("settings.general.codeHint", { code: view.code })}
            </p>
            {codeError && <ErrorLine id={`${codeId}-error`}>{codeError}</ErrorLine>}
          </dd>
        </Row>
      </dl>
      <div className="mt-6 flex flex-col gap-3">
        {write.message}
        <LeaveConfirm guard={guard} />
        <div className="flex items-center gap-3">
          {/* `aria-disabled`, non `disabled`: dopo Save il fuoco resta sul bottone. */}
          <button
            type="submit"
            aria-disabled={!dirty || busy || undefined}
            className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-40`}
          >
            {t("settings.common.save")}
          </button>
          <SavedNote on={justSaved} />
        </div>
      </div>
    </form>
  );
}

/** Una riga del modulo: etichetta a sinistra (140 px) da larga, sopra il campo da stretta. */
function Row({
  label,
  note,
  htmlFor,
  children,
}: {
  label: string;
  note?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  const text = (
    <>
      {label}
      {note && <span className="ml-1 font-normal text-ink-faint">({note})</span>}
    </>
  );
  return (
    <div className="flex flex-col gap-1.5 border-b border-rule py-4 @min-[720px]:grid @min-[720px]:grid-cols-[140px_minmax(0,560px)] @min-[720px]:gap-x-6">
      <dt className="text-sm font-medium text-ink @min-[720px]:pt-2">
        {htmlFor ? <label htmlFor={htmlFor}>{text}</label> : text}
      </dt>
      {children}
    </div>
  );
}

/**
 * La workspace del progetto (shape `workspaces.md`): un menu con le
 * workspace e «No workspace», e prima di salvare chi comincia o smette di
 * vederlo. Serve `workspaces.manage` e la gestione dei membri del progetto
 * (D4); altrimenti si legge soltanto.
 */
function WorkspaceRow({ project }: { project: Project }) {
  const { t } = useTranslation();
  const toast = useToast();
  const reauth = useReauth();
  const list = useWorkspaces().data;
  const of = useWorkspaceOfProject(project.id).data;
  const current = of === undefined ? undefined : of.workspace;
  const set = useSetProjectWorkspace();
  const words = useRefusalWords();
  const [choice, setChoice] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();
  const currentId = current?.id ?? null;
  const chosen = choice === undefined ? currentId : choice;
  const changed = choice !== undefined && choice !== currentId;
  const op = useMemo<WorkspaceOperation | null>(
    () =>
      !changed
        ? null
        : chosen === null
          ? { kind: "removeProject", projectId: project.id }
          : { kind: "addProject", workspaceId: chosen, projectId: project.id },
    [changed, chosen, project.id],
  );
  const effect = useWorkspaceEffect(op).data;
  if (!list || current === undefined) return null;
  const editable = of?.canChange === true;

  async function save() {
    const r = (await reauth(() => set.mutateAsync([project.id, chosen ?? null]), {
      action: t("settings.general.workspaceReauth", { code: project.code }),
    })) as { ok: boolean; error?: string; reason?: string };
    if (!r.ok) return setError(words(r as never));
    setChoice(undefined);
    setError(null);
    toast.show(t("workspaces.toast.saved"));
  }

  return (
    <dl className="@container">
      <Row label={t("settings.general.workspace")} htmlFor={editable ? selectId : undefined}>
        <dd className="flex flex-col gap-2" data-workspace-row>
          {editable ? (
            <select
              id={selectId}
              value={chosen ?? ""}
              onChange={(e) => setChoice(e.target.value === "" ? null : e.target.value)}
              className="h-8 max-w-80 rounded-md border border-rule-strong bg-transparent px-2 text-md"
            >
              <option value="">{t("workspaces.none")}</option>
              {list.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-md text-ink @min-[720px]:pt-2">
              {current
                ? t("settings.general.inWorkspace", { name: current.name })
                : t("workspaces.none")}
            </span>
          )}
          {changed && (
            <>
              <EffectLine effect={effect} />
              <span className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => setChoice(undefined)}
                >
                  {t("workspaces.panel.discard")}
                </button>
                <button
                  type="button"
                  className={primaryButton}
                  disabled={blocks(effect)}
                  onClick={() => void save()}
                >
                  {t("workspaces.dialog.save")}
                </button>
              </span>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-critical">
              {error}
            </p>
          )}
        </dd>
      </Row>
    </dl>
  );
}

/** Il codice: testo (non un campo spento), con il perché non cambia [PS 5]. */
function CodeRow({ code }: { code: string }) {
  const { t } = useTranslation();
  return (
    <Row label={t("settings.general.code")}>
      <dd className="flex flex-col gap-1 @min-[720px]:pt-2">
        <span data-project-code className="num text-md font-semibold text-ink">
          {code}
        </span>
        <span className="max-w-[62ch] text-xs text-pretty text-ink-muted">
          {t("settings.general.codeHint", { code })}
        </span>
      </dd>
    </Row>
  );
}

/**
 * Il modulo Docs (area 11a, maintainer, 5 nov 2026, Q4): una riga con
 * l'interruttore, che scrive subito (nessun dialogo: è reversibile e non
 * perde dati). Spento, o mentre lo si spegne, la riga dice che le pagine
 * restano [PS 7]. Chi non gestisce le impostazioni vede l'interruttore
 * spento con la frase della riga di sola lettura qui sopra.
 */
function DocsModule({ view, onReload }: { view: ProjectSettingsView; onReload: () => void }) {
  const { t } = useTranslation();
  const access = view.access.general;
  const setDocs = useSetDocsModule();
  const write = useSettingsWrite(view.code, onReload);
  const hintId = useId();
  // Dove va l'interruttore, dal clic finché la lettura non lo conferma: un
  // secondo clic in quel tempo (un doppio clic) non scrive di nuovo.
  const [target, setTarget] = useState<boolean | null>(null);
  if (target !== null && view.docsModule === target) setTarget(null);
  // Una lettura senza `docsModule` (cambio additivo) non disegna la riga.
  if (view.docsModule === undefined) return null;
  const on = target ?? view.docsModule;
  const readOnlyWhy = access.canEdit
    ? undefined
    : t(`settings.viewOnly.lines.${access.editAction ?? "manageProjectSettings"}`, {
        code: view.code,
      });
  return (
    <section aria-labelledby={`${hintId}-title`} className="mt-10 flex flex-col">
      <h2 id={`${hintId}-title`} className="heading-group pb-2">
        {t("settings.general.modules")}
      </h2>
      <div className="flex items-start gap-4 border-y border-rule py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span aria-hidden="true" className="text-md font-semibold text-ink">
            {t("settings.general.docs")}
          </span>
          <p id={hintId} className="max-w-[64ch] text-sm text-pretty text-ink-muted">
            {t("settings.general.docsHint")}
          </p>
          {!on && (
            <p className="max-w-[64ch] text-sm text-pretty text-ink-muted">
              {t("settings.general.docsKept")}
            </p>
          )}
        </div>
        <span className="flex h-6 shrink-0 items-center">
          <Switch
            checked={on}
            label={t("settings.general.docs")}
            describedBy={hintId}
            // Spento per permesso: la frase della riga di sola lettura (col suo «Who?»).
            disabledReason={readOnlyWhy}
            onChange={(next) => {
              if (target !== null) return;
              setTarget(next);
              void write
                .run(
                  () => setDocs.mutateAsync({ projectId: view.projectId, on: next }),
                  () => undefined,
                )
                // Non riuscita (o rifiutata): l'interruttore torna alla lettura.
                .then((ok) => {
                  if (!ok) setTarget(null);
                });
            }}
          />
        </span>
      </div>
      {write.message && <div className="mt-3">{write.message}</div>}
    </section>
  );
}
