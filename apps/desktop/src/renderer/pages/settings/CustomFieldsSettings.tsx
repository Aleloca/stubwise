import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CUSTOM_FIELD_TYPES, PROJECT_COMPANY_ROLES, customFieldKeyFrom, type CustomFieldColumnInput, type ProjectCompanyRole } from "@stubwise/shared";
import { useCustomFields, useCustomFieldWrites, useProjectSettingsAccess, useProjectTaskTypes } from "../../data/queries/projectSettings";
import type { CustomField, CustomFieldGroup, CustomFieldTarget, CustomFieldType, Project } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { PageError } from "../../tasks-ui/PageStates";
import { useToast } from "../../tasks-ui/Toast";
import { Switch } from "../preferences/SubscriptionRow";
import { dangerSolidButton, primaryButton, quietButton, secondaryButton } from "../tasks/controls";
import { SettingsFrame } from "./SettingsFrame";
import { TableColumnsEditor, columnDraftsOf, columnInputsOf, columnProblems, type ColumnDraft, type ColumnProblem } from "./TableColumnsEditor";
import { ViewOnlyLine } from "./ViewOnly";

// Progetto → Settings → Fields (Sviluppo prodotti, fetta 1b, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`, Task 6): i gruppi di campi
// personalizzati, divisi per bersaglio (prima i traguardi, poi un blocco per
// tipo di task), coi loro campi. Ogni membro li legge; chi gestisce le
// impostazioni li aggiunge, li modifica, li riordina e li archivia. Bersaglio,
// tipo e chiave non cambiano; niente elimina né riattiva.

type Refusal = { ok: false; error: string; reason?: string };
type Result = { ok: true } | Refusal;
type Target = { appliesTo: CustomFieldTarget; taskTypeId: string | null };
const ROW = "flex flex-wrap items-center gap-x-4 gap-y-1";
const ACTION = `${quietButton} compact:min-h-11`;

/** Il messaggio di un rifiuto (`invalid` col motivo del server). */
function useErrorText() {
  const { t } = useTranslation();
  return (r: Refusal, values: { name?: string; key?: string } = {}): string => {
    if (r.error === "forbidden") return t("customFields.errors.forbidden");
    if (r.error === "not_found") return t("customFields.errors.notFound");
    switch (r.reason) {
      case "name_taken":
        return t("customFields.errors.nameTaken", { name: values.name ?? "" });
      case "key_taken":
        return t("customFields.errors.keyTaken", { key: values.key ?? "" });
      case "name":
        return t("customFields.errors.name");
      case "key":
        return t("customFields.errors.key");
      case "group_archived":
      case "field_archived":
        return t("customFields.errors.archived");
      case "task_type_archived":
        return t("customFields.errors.taskTypeArchived");
      case "invalid_config":
      case "unknown_option":
        return t("customFields.errors.config");
      case "invalid_order":
        return t("customFields.errors.order");
      default:
        return t("customFields.errors.failed");
    }
  };
}

/** Una promessa di scrittura: il rifiuto e l'errore di rete (5xx, rete giù) diventano un messaggio, mai una promessa persa. */
function useRun() {
  const { t } = useTranslation();
  const toast = useToast();
  const errorText = useErrorText();
  return (p: Promise<Result>, done?: () => void) =>
    void p
      .then((r) => {
        if (r.ok) done?.();
        else toast.error(errorText(r));
      })
      .catch(() => toast.error(t("customFields.errors.failed")));
}

export function CustomFieldsSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const toast = useToast();
  const run = useRun();
  const access = useProjectSettingsAccess(project.id).fields;
  const canEdit = access.canEdit;
  const [archived, setArchived] = useState(false);
  const fields = useCustomFields(project.id, { includeArchived: archived });
  const typesQuery = useProjectTaskTypes(project.id, { includeArchived: true });
  const typesResult = typesQuery.data;
  const types = typesResult && typesResult.ok ? typesResult.items : [];
  // Senza i tipi i loro blocchi sparirebbero in silenzio (review della #216): l'errore, con il riprova.
  const typesFailed = typesQuery.isError || (typesResult !== undefined && !typesResult.ok);
  const w = useCustomFieldWrites();
  const [groupDialog, setGroupDialog] = useState<{ target: Target; group?: CustomFieldGroup } | null>(null);
  const [fieldDialog, setFieldDialog] = useState<{ group: CustomFieldGroup; field?: CustomField } | null>(null);
  const [archiving, setArchiving] = useState<{ kind: "group"; group: CustomFieldGroup } | { kind: "field"; field: CustomField } | null>(null);
  const result = fields.data;
  const groups = result && result.ok ? result.groups : [];

  // I blocchi: i traguardi, poi i tipi vivi (anche senza gruppi, per aggiungerne), poi gli archiviati che ne hanno.
  const blocks: { key: string; label: string; target: Target; canAdd: boolean }[] = [
    { key: "milestone", label: t("customFields.milestones"), target: { appliesTo: "milestone", taskTypeId: null }, canAdd: true },
    ...types
      .filter((x) => !x.archivedAt || groups.some((g) => g.taskTypeId === x.id))
      .map((x) => ({
        key: x.id,
        label: x.archivedAt ? t("customFields.archivedType", { name: x.name }) : x.name,
        target: { appliesTo: "task_type" as const, taskTypeId: x.id },
        canAdd: !x.archivedAt,
      })),
  ];
  const groupsOf = (target: Target) => groups.filter((g) => g.appliesTo === target.appliesTo && (g.taskTypeId ?? null) === target.taskTypeId);

  function moveGroup(target: Target, group: CustomFieldGroup, delta: -1 | 1) {
    const ids = groupsOf(target).filter((g) => !g.archivedAt).map((g) => g.id);
    const from = ids.indexOf(group.id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    run(w.reorderGroups.mutateAsync({ projectId: project.id, input: { appliesTo: target.appliesTo, ...(target.taskTypeId ? { taskTypeId: target.taskTypeId } : {}), ids } }));
  }

  function moveField(group: CustomFieldGroup, field: CustomField, delta: -1 | 1) {
    const ids = group.fields.filter((f) => !f.archivedAt).map((f) => f.id);
    const from = ids.indexOf(field.id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    run(w.reorderFields.mutateAsync({ projectId: project.id, input: { groupId: group.id, ids } }));
  }

  return (
    <SettingsFrame title={t("settings.sections.fields")} intro={t("customFields.intro", { project: project.name })}>
      {!canEdit && <ViewOnlyLine action={access.editAction ?? "manageProjectSettings"} projectId={project.id} code={project.code} />}
      <div className="flex items-center gap-2 pb-3">
        <Switch checked={archived} label={t("customFields.showArchived")} onChange={setArchived} />
        <span aria-hidden="true" className="text-sm text-ink-muted">
          {t("customFields.showArchived")}
        </span>
      </div>
      {fields.isError || (result && !result.ok) || typesFailed ? (
        <PageError
          message={t("customFields.errors.load")}
          onRetry={() => {
            void fields.refetch();
            void typesQuery.refetch();
          }}
        />
      ) : (
        blocks.map((block) => {
          const own = groupsOf(block.target);
          const live = own.filter((g) => !g.archivedAt);
          return (
            <section key={block.key} aria-label={block.label} className="border-t border-rule py-3">
              <div className={`${ROW} pb-2`}>
                <h2 className="heading-group min-w-0 flex-1 truncate">{block.label}</h2>
                {canEdit && block.canAdd && (
                  <button
                    type="button"
                    className={ACTION}
                    aria-label={t("customFields.newGroupLabel", { target: block.label })}
                    onClick={() => setGroupDialog({ target: block.target })}
                  >
                    {t("customFields.newGroup")}
                  </button>
                )}
              </div>
              {own.length === 0 && result ? (
                <p className="pb-1 text-sm text-ink-muted">{t("customFields.empty")}</p>
              ) : (
                own.map((group) => {
                  const at = live.findIndex((g) => g.id === group.id);
                  const liveFields = group.fields.filter((f) => !f.archivedAt);
                  return (
                    <div key={group.id} role="group" aria-label={group.name} className="mb-3 rounded-md border border-rule px-3 py-2">
                      <div className={ROW}>
                        <span className="flex min-w-0 flex-1 items-baseline gap-2">
                          <span className="truncate text-md font-semibold text-ink">{group.name}</span>
                          {group.archivedAt && <span className="text-xs text-ink-faint">{t("customFields.archived")}</span>}
                        </span>
                        {canEdit && !group.archivedAt && (
                          <span className="flex min-w-0 flex-wrap items-center gap-1">
                            <button type="button" className={ACTION} aria-label={t("customFields.moveUpLabel", { name: group.name })} disabled={at <= 0} onClick={() => moveGroup(block.target, group, -1)}>
                              {t("customFields.moveUp")}
                            </button>
                            <button
                              type="button"
                              className={ACTION}
                              aria-label={t("customFields.moveDownLabel", { name: group.name })}
                              disabled={at === -1 || at >= live.length - 1}
                              onClick={() => moveGroup(block.target, group, 1)}
                            >
                              {t("customFields.moveDown")}
                            </button>
                            <button type="button" className={ACTION} aria-label={t("customFields.renameLabel", { name: group.name })} onClick={() => setGroupDialog({ target: block.target, group })}>
                              {t("customFields.rename")}
                            </button>
                            <button type="button" className={ACTION} aria-label={t("customFields.archiveLabel", { name: group.name })} onClick={() => setArchiving({ kind: "group", group })}>
                              {t("customFields.archive")}
                            </button>
                            <button type="button" className={ACTION} aria-label={t("customFields.newFieldLabel", { name: group.name })} onClick={() => setFieldDialog({ group })}>
                              {t("customFields.newField")}
                            </button>
                          </span>
                        )}
                      </div>
                      {group.fields.length === 0 ? (
                        <p className="py-1 text-sm text-ink-muted">{t("customFields.emptyGroup")}</p>
                      ) : (
                        <ul aria-label={group.name} className="mt-1">
                          {group.fields.map((f) => {
                            const fat = liveFields.findIndex((x) => x.id === f.id);
                            return (
                              <li key={f.id} aria-label={f.label} className={`${ROW} border-t border-rule py-2`}>
                                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                  <span className="flex items-baseline gap-2">
                                    <span className="truncate text-md text-ink">{f.label}</span>
                                    {f.required && <span className="text-xs text-ink-muted">{t("customFields.required")}</span>}
                                    {f.archivedAt && <span className="text-xs text-ink-faint">{t("customFields.archived")}</span>}
                                  </span>
                                  <span className="text-sm text-ink-muted [overflow-wrap:anywhere]">
                                    <span className="font-mono">{f.key}</span> · {t(`customFields.types.${f.type}`)}
                                    {f.config.columns && f.config.columns.some((c) => !c.archived)
                                      ? ` · ${f.config.columns
                                          .filter((c) => !c.archived)
                                          .map((c) => c.label)
                                          .join(", ")}`
                                      : ""}
                                    {f.config.options && f.config.options.some((o) => !o.archived)
                                      ? ` · ${f.config.options
                                          .filter((o) => !o.archived)
                                          .map((o) => o.label)
                                          .join(", ")}`
                                      : ""}
                                  </span>
                                </span>
                                {canEdit && !f.archivedAt && !group.archivedAt && (
                                  <span className="flex min-w-0 flex-wrap items-center gap-1">
                                    <button type="button" className={ACTION} aria-label={t("customFields.moveUpLabel", { name: f.label })} disabled={fat <= 0} onClick={() => moveField(group, f, -1)}>
                                      {t("customFields.moveUp")}
                                    </button>
                                    <button
                                      type="button"
                                      className={ACTION}
                                      aria-label={t("customFields.moveDownLabel", { name: f.label })}
                                      disabled={fat === -1 || fat >= liveFields.length - 1}
                                      onClick={() => moveField(group, f, 1)}
                                    >
                                      {t("customFields.moveDown")}
                                    </button>
                                    <button type="button" className={ACTION} aria-label={t("customFields.editLabel", { name: f.label })} onClick={() => setFieldDialog({ group, field: f })}>
                                      {t("customFields.edit")}
                                    </button>
                                    <button type="button" className={ACTION} aria-label={t("customFields.archiveLabel", { name: f.label })} onClick={() => setArchiving({ kind: "field", field: f })}>
                                      {t("customFields.archive")}
                                    </button>
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          );
        })
      )}
      {groupDialog && (
        <GroupDialog
          group={groupDialog.group}
          onSave={(name) =>
            groupDialog.group
              ? w.updateGroup.mutateAsync({ projectId: project.id, groupId: groupDialog.group.id, name })
              : w.createGroup.mutateAsync({
                  projectId: project.id,
                  input: { name, appliesTo: groupDialog.target.appliesTo, ...(groupDialog.target.taskTypeId ? { taskTypeId: groupDialog.target.taskTypeId } : {}) },
                })
          }
          onClose={() => setGroupDialog(null)}
        />
      )}
      {fieldDialog && (
        <FieldDialog
          field={fieldDialog.field}
          onCreate={(input) => w.createField.mutateAsync({ projectId: project.id, input: { ...input, groupId: fieldDialog.group.id } })}
          onUpdate={(patch) => w.updateField.mutateAsync({ projectId: project.id, fieldId: fieldDialog.field!.id, patch })}
          onClose={() => setFieldDialog(null)}
        />
      )}
      {archiving && (
        <Dialog
          title={
            archiving.kind === "group"
              ? t("customFields.archiveGroupTitle", { name: archiving.group.name })
              : t("customFields.archiveFieldTitle", { name: archiving.field.label })
          }
          description={archiving.kind === "group" ? t("customFields.archiveGroupBody") : t("customFields.archiveFieldBody")}
          onClose={() => setArchiving(null)}
          width={440}
          footer={
            <>
              <button type="button" className={secondaryButton} onClick={() => setArchiving(null)}>
                {t("customFields.cancel")}
              </button>
              <button
                type="button"
                data-autofocus
                className={dangerSolidButton}
                onClick={() => {
                  const a = archiving;
                  const name = a.kind === "group" ? a.group.name : a.field.label;
                  setArchiving(null);
                  run(
                    a.kind === "group"
                      ? w.archiveGroup.mutateAsync({ projectId: project.id, groupId: a.group.id })
                      : w.archiveField.mutateAsync({ projectId: project.id, fieldId: a.field.id }),
                    () => toast.show(t("customFields.archivedToast", { name })),
                  );
                }}
              >
                {t("customFields.archive")}
              </button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </SettingsFrame>
  );
}

/** Un dialogo con un campo solo che salva: rifiuti, rete giù e nome vuoto senza restare bloccato. Esportato per i test. */
export function GroupDialog({ group, onSave, onClose }: { group?: CustomFieldGroup; onSave: (name: string) => Promise<Result>; onClose: () => void }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const id = useId();
  const [name, setName] = useState(group?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    const clean = name.trim();
    if (!clean) return setError(errorText({ ok: false, error: "invalid", reason: "name" }));
    setPending(true);
    setError(null);
    try {
      const r = await onSave(clean);
      if (!r.ok) return setError(errorText(r, { name: clean }));
      onClose();
    } catch {
      setError(t("customFields.errors.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={group ? t("customFields.groupDialog.renameTitle", { name: group.name }) : t("customFields.groupDialog.newTitle")}
      onClose={onClose}
      width={440}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("customFields.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {group ? t("customFields.save") : t("customFields.create")}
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
        <DialogField label={t("customFields.groupDialog.name")} htmlFor={`${id}-name`}>
          <input id={`${id}-name`} data-autofocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />
        </DialogField>
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

type FieldInput = {
  key?: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  config?: { options?: { id?: string; label: string }[]; decimals?: number; columns?: CustomFieldColumnInput[]; role?: ProjectCompanyRole | null };
};

/**
 * Un campo nuovo o da modificare: etichetta, chiave (proposta dall'etichetta,
 * modificabile solo alla creazione), tipo (fisso dopo), obbligatorio, e la
 * configurazione del tipo (decimali, opzioni). Esportato per i test.
 */
export function FieldDialog({
  field,
  onCreate,
  onUpdate,
  onClose,
}: {
  field?: CustomField;
  onCreate: (input: FieldInput) => Promise<Result>;
  onUpdate: (patch: Omit<FieldInput, "key" | "type">) => Promise<Result>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const id = useId();
  const [label, setLabel] = useState(field?.label ?? "");
  const [key, setKey] = useState(field?.key ?? "");
  const [keyEdited, setKeyEdited] = useState(Boolean(field));
  const [type, setType] = useState<CustomFieldType>(field?.type ?? "text");
  const [required, setRequired] = useState(field?.required ?? false);
  const [decimals, setDecimals] = useState(field?.config.decimals ?? 0);
  // Un campo «azienda» (Sviluppo prodotti, fetta 3, D7): il ruolo delle aziende ammesse, "" per tutte.
  const [role, setRole] = useState<ProjectCompanyRole | "">(field?.config.role ?? "");
  // `local` è la chiave React stabile di una riga (review della #216): l'id per le esistenti, un contatore per le nuove. Non va al server.
  const nextLocal = useRef(0);
  const [options, setOptions] = useState<{ local: string; id?: string; label: string }[]>(
    (field?.config.options ?? []).filter((o) => !o.archived).map((o) => ({ local: o.id, id: o.id, label: o.label })),
  );
  // Le colonne di una tabella (Sviluppo prodotti, fetta 1e, D4): come le opzioni, le esistenti col loro id.
  const [columns, setColumns] = useState<ColumnDraft[]>(() => columnDraftsOf(field));
  // Gli avvisi delle colonne dal primo salvataggio in poi, ricalcolati a ogni modifica: una
  // colonna sistemata perde il suo subito (review della #219, R2).
  const [checkedColumns, setCheckedColumns] = useState(false);
  const problems: Map<string, ColumnProblem> = checkedColumns && type === "table" ? columnProblems(columns) : new Map();
  const moveOption = (i: number, delta: -1 | 1) =>
    setOptions((all) => {
      const j = i + delta;
      if (j < 0 || j >= all.length) return all;
      const next = [...all];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const choice = type === "choice" || type === "multi_choice";
  const shownKey = keyEdited ? key : customFieldKeyFrom(label);

  async function submit() {
    const clean = label.trim();
    if (!clean) return setError(errorText({ ok: false, error: "invalid", reason: "name" }));
    if (!field && !/^[a-z][a-z0-9_]{0,62}$/.test(shownKey)) return setError(errorText({ ok: false, error: "invalid", reason: "key" }));
    const config = choice
      ? { options: options.map((o) => ({ ...(o.id ? { id: o.id } : {}), label: o.label.trim() })) }
      : type === "number"
        ? { decimals }
        : type === "table"
          ? { columns: columnInputsOf(columns) }
          : type === "company"
            ? { role: role || null }
            : undefined;
    if (choice && options.some((o) => !o.label.trim())) return setError(errorText({ ok: false, error: "invalid", reason: "invalid_config" }));
    // Una tabella vuole almeno una colonna, ognuna con un'etichetta.
    if (type === "table" && (columns.length === 0 || columns.some((c) => !c.label.trim()))) return setError(errorText({ ok: false, error: "invalid", reason: "invalid_config" }));
    // Etichette doppie e scelte senza opzioni: sulla colonna sbagliata, prima di salvare (review della #219, F6).
    setCheckedColumns(true);
    if (type === "table" && columnProblems(columns).size > 0) return;
    setPending(true);
    setError(null);
    try {
      // Una chiave non toccata non si manda (review della #216): la propone il server, che sceglie anche il `_2`.
      const r = field
        ? await onUpdate({ label: clean, required, ...(config ? { config } : {}) })
        : await onCreate({ ...(keyEdited ? { key: shownKey } : {}), label: clean, type, required, ...(config ? { config } : {}) });
      if (!r.ok) return setError(errorText(r, { key: shownKey }));
      onClose();
    } catch {
      setError(t("customFields.errors.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={field ? t("customFields.fieldDialog.editTitle", { name: field.label }) : t("customFields.fieldDialog.newTitle")}
      onClose={onClose}
      width={520}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("customFields.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {field ? t("customFields.save") : t("customFields.create")}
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
        <DialogField label={t("customFields.fieldDialog.label")} htmlFor={`${id}-label`}>
          <input id={`${id}-label`} data-autofocus value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} className={inputClass} />
        </DialogField>
        <DialogField label={t("customFields.fieldDialog.key")} htmlFor={`${id}-key`}>
          <input
            id={`${id}-key`}
            value={shownKey}
            maxLength={63}
            readOnly={Boolean(field)}
            aria-describedby={`${id}-key-hint`}
            onChange={(e) => {
              setKeyEdited(true);
              setKey(e.target.value);
            }}
            className={`${inputClass} font-mono`}
          />
          <p id={`${id}-key-hint`} className="mt-1 text-xs text-ink-muted">
            {t("customFields.fieldDialog.keyHint")}
          </p>
        </DialogField>
        <DialogField label={t("customFields.fieldDialog.type")} htmlFor={`${id}-type`}>
          <select id={`${id}-type`} value={type} disabled={Boolean(field)} onChange={(e) => setType(e.target.value as CustomFieldType)} className={inputClass}>
            {CUSTOM_FIELD_TYPES.map((x) => (
              <option key={x} value={x}>
                {t(`customFields.types.${x}`)}
              </option>
            ))}
          </select>
          {field && <p className="mt-1 text-xs text-ink-muted">{t("customFields.fieldDialog.typeFixed")}</p>}
        </DialogField>
        <label className="flex items-center gap-2 text-sm text-ink compact:min-h-11">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
          {t("customFields.fieldDialog.required")}
        </label>
        {type === "number" && (
          <DialogField label={t("customFields.fieldDialog.decimals")} htmlFor={`${id}-decimals`}>
            <select id={`${id}-decimals`} value={decimals} onChange={(e) => setDecimals(Number(e.target.value))} className={inputClass}>
              {[0, 1, 2, 3, 4].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </DialogField>
        )}
        {type === "company" && (
          <DialogField label={t("customFields.fieldDialog.role")} htmlFor={`${id}-role`}>
            <select id={`${id}-role`} value={role} onChange={(e) => setRole(e.target.value as ProjectCompanyRole | "")} className={inputClass}>
              <option value="">{t("customFields.fieldDialog.anyCompany")}</option>
              {PROJECT_COMPANY_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`clients.roles.${r}`)}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-ink-muted">{t("customFields.fieldDialog.roleHint")}</p>
          </DialogField>
        )}
        {choice && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink">{t("customFields.fieldDialog.options")}</legend>
            {options.map((o, i) => (
              <div key={o.local} className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={t("customFields.fieldDialog.option", { n: i + 1 })}
                  value={o.label}
                  maxLength={80}
                  onChange={(e) => setOptions((all) => all.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                  className={`${inputClass} min-w-0 flex-1`}
                />
                <button
                  type="button"
                  className={ACTION}
                  aria-label={t("customFields.fieldDialog.moveOptionUp", { label: o.label || i + 1 })}
                  disabled={i === 0}
                  onClick={() => moveOption(i, -1)}
                >
                  {t("customFields.moveUp")}
                </button>
                <button
                  type="button"
                  className={ACTION}
                  aria-label={t("customFields.fieldDialog.moveOptionDown", { label: o.label || i + 1 })}
                  disabled={i === options.length - 1}
                  onClick={() => moveOption(i, 1)}
                >
                  {t("customFields.moveDown")}
                </button>
                {/* Un'opzione che esiste già si ARCHIVIA (resta sui valori che l'hanno); una nuova si toglie e basta. */}
                <button
                  type="button"
                  className={ACTION}
                  aria-label={t(o.id ? "customFields.fieldDialog.archiveOption" : "customFields.fieldDialog.removeOption", { label: o.label || i + 1 })}
                  onClick={() => setOptions((all) => all.filter((_, j) => j !== i))}
                >
                  {t(o.id ? "customFields.archive" : "customFields.fieldDialog.remove")}
                </button>
              </div>
            ))}
            {options.some((o) => o.id) && <p className="text-xs text-ink-muted">{t("customFields.fieldDialog.archiveOptionHint")}</p>}
            <button type="button" className={`${secondaryButton} self-start compact:min-h-11`} onClick={() => setOptions((all) => [...all, { local: `new-${nextLocal.current++}`, label: "" }])}>
              {t("customFields.fieldDialog.addOption")}
            </button>
          </fieldset>
        )}
        {type === "table" && <TableColumnsEditor columns={columns} setColumns={setColumns} problems={problems} />}
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
