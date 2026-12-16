import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { PROJECT_COMPANY_ROLES, type ProjectCompanyRole } from "@stubwise/shared";
import type { Person, ProjectClient } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { primaryButton, quietButton, secondaryButton } from "../tasks/controls";

// Crea o modifica un cliente di progetto (fetta 2 di clienti e cartelle del
// Drive, Task 7): nome, responsabile (un membro del progetto) e contatti
// (email o dominio). Creando, i contatti partono col cliente; modificando,
// ogni contatto si aggiunge o si toglie subito (le rotte del server sono una
// per contatto). Gli errori del server nelle parole della pagina.
// Sviluppo prodotti, fetta 3: le AZIENDE, coi ruoli (almeno uno); un errore di rete o un 5xx
// non lascia il dialogo bloccato (rimando della 1a): il bottone torna, e la
// pagina lo dice.

type Kind = "email" | "domain";
type Refusal = { ok: false; error: string; reason?: string };
type Result = { ok: true } | Refusal;

/** Il messaggio di un rifiuto (`invalid` col motivo del server), o null. */
export function useClientErrorText() {
  const { t } = useTranslation();
  return (r: Refusal, name?: string): string => {
    if (r.error === "forbidden") return t("clients.errors.forbidden");
    if (r.error === "not_found") return t("clients.errors.notFound");
    switch (r.reason) {
      case "name_taken":
        return t("clients.errors.nameTaken", { name: name ?? "" });
      case "name":
        return t("clients.errors.name");
      case "public_domain":
        return t("clients.errors.publicDomain");
      case "invalid_contact":
        return t("clients.errors.invalidContact");
      case "contact_exists":
        return t("clients.errors.contactExists");
      case "client_archived":
        return t("clients.errors.clientArchived");
      case "responsible_not_member":
        return t("clients.errors.responsibleNotMember");
      case "invalid_roles":
        return t("clients.errors.invalidRoles");
      default:
        return t("clients.errors.failed");
    }
  };
}

export function ClientDialog({
  client,
  members,
  personName,
  onCreate,
  onUpdate,
  onAddContact,
  onRemoveContact,
  onClose,
}: {
  /** Assente: un cliente nuovo. */
  client?: ProjectClient;
  members: Person[];
  /** Il nome di una persona (anche non più membro): per il responsabile di prima. */
  personName: (id: string) => string;
  onCreate: (input: { name: string; roles: ProjectCompanyRole[]; responsibleUserId: string | null; contacts: { kind: Kind; value: string }[] }) => Promise<Result>;
  onUpdate: (patch: { name?: string; roles?: ProjectCompanyRole[]; responsibleUserId?: string | null }) => Promise<Result>;
  onAddContact: (contact: { kind: Kind; value: string }) => Promise<Result & { client?: ProjectClient }>;
  onRemoveContact: (contactId: string) => Promise<Result & { client?: ProjectClient }>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useClientErrorText();
  const id = useId();
  const [name, setName] = useState(client?.name ?? "");
  const [responsible, setResponsible] = useState<string>(client?.responsibleUserId ?? "");
  const [roles, setRoles] = useState<ProjectCompanyRole[]>(client?.roles ?? ["client"]);
  // Creando: i contatti scritti qui, che partono col cliente. Modificando: quelli del server.
  const [draft, setDraft] = useState<{ kind: Kind; value: string }[]>([]);
  const [saved, setSaved] = useState(client?.contacts ?? []);
  const [kind, setKind] = useState<Kind>("email");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function addContact() {
    const v = value.trim();
    if (!v) return;
    setError(null);
    if (!client) {
      setDraft((d) => [...d, { kind, value: v }]);
      setValue("");
      return;
    }
    // La rete giù o un 5xx: lo dice, come Crea/Salva (review della #221, D8).
    const r = await onAddContact({ kind, value: v }).catch(() => null);
    if (!r) return setError(t("clients.errors.failed"));
    if (!r.ok) return setError(errorText(r));
    if (r.client?.contacts) setSaved(r.client.contacts);
    setValue("");
  }

  async function removeContact(index: number, contactId?: string) {
    setError(null);
    if (!client) return setDraft((d) => d.filter((_, i) => i !== index));
    const r = await onRemoveContact(contactId!).catch(() => null);
    if (!r) return setError(t("clients.errors.failed"));
    if (!r.ok) return setError(errorText(r));
    if (r.client?.contacts) setSaved(r.client.contacts);
  }

  async function submit() {
    // Un ruolo che questa versione non conosce (un server più giovane) conta, e torna intatto (D12).
    const otherRoles = client?.otherRoles ?? [];
    if (roles.length === 0 && otherRoles.length === 0) return setError(t("clients.errors.invalidRoles"));
    setPending(true);
    setError(null);
    // Il responsabile si manda solo se cambia (review della #193): uno che ha
    // lasciato il progetto resta com'era quando si cambia solo il nome. I
    // ruoli in ordine canonico; si mandano solo se cambiano.
    const nextResponsible = responsible || null;
    const nextRoles = PROJECT_COMPANY_ROLES.filter((r) => roles.includes(r));
    let r: Result;
    try {
      r = client
        ? await onUpdate({
            name: name.trim(),
            ...(nextRoles.join(",") !== client.roles.join(",") ? { roles: [...nextRoles, ...otherRoles] as ProjectCompanyRole[] } : {}),
            ...(nextResponsible !== client.responsibleUserId ? { responsibleUserId: nextResponsible } : {}),
          })
        : await onCreate({ name: name.trim(), roles: nextRoles, responsibleUserId: responsible || null, contacts: draft });
    } catch {
      // La rete giù o un 5xx (rimando della 1a): il dialogo resta usabile e lo dice.
      return setError(t("clients.errors.failed"));
    } finally {
      setPending(false);
    }
    if (!r.ok) return setError(errorText(r, name.trim()));
    onClose();
  }

  const contacts: { id?: string; kind: Kind; value: string }[] = client
    ? saved.map((c) => ({ id: c.id, kind: c.kind, value: c.value }))
    : draft;

  return (
    <Dialog
      title={client ? t("clients.dialog.editTitle", { name: client.name }) : t("clients.dialog.newTitle")}
      onClose={onClose}
      width={520}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("clients.dialog.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {client ? t("clients.dialog.save") : t("clients.dialog.create")}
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
        <DialogField label={t("clients.dialog.name")} htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            data-autofocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </DialogField>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium text-ink">{t("clients.dialog.roles")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {PROJECT_COMPANY_ROLES.map((role) => (
              <label key={role} className="flex items-center gap-2 text-sm text-ink compact:min-h-11">
                <input
                  type="checkbox"
                  checked={roles.includes(role)}
                  onChange={(e) => setRoles((rs) => (e.target.checked ? [...rs, role] : rs.filter((x) => x !== role)))}
                />
                {t(`clients.roles.${role}`)}
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-muted">{t("clients.dialog.rolesHint")}</p>
        </fieldset>
        <DialogField label={t("clients.dialog.responsible")} htmlFor={`${id}-resp`}>
          <select
            id={`${id}-resp`}
            value={responsible}
            onChange={(e) => setResponsible(e.target.value)}
            className={inputClass}
          >
            <option value="">{t("clients.dialog.nobody")}</option>
            {/* Un responsabile che non è più membro: lo si vede com'è, non come «nessuno». */}
            {client?.responsibleUserId && !members.some((p) => p.id === client.responsibleUserId) && (
              <option value={client.responsibleUserId}>
                {t("clients.dialog.notMember", { name: personName(client.responsibleUserId) })}
              </option>
            )}
            {members.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </DialogField>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink">{t("clients.dialog.contacts")}</legend>
          <p className="text-xs text-ink-muted">{t("clients.dialog.contactsHint")}</p>
          {contacts.length > 0 && (
            <ul aria-label={t("clients.dialog.contacts")} className="flex flex-col gap-1">
              {contacts.map((c, i) => (
                <li key={c.id ?? `${c.kind}:${c.value}`} className="flex items-center gap-2 text-sm text-ink">
                  <span className="w-16 shrink-0 text-xs text-ink-muted">{t(`clients.kinds.${c.kind}`)}</span>
                  <span className="min-w-0 flex-1 truncate">{c.value}</span>
                  <button
                    type="button"
                    className={quietButton}
                    aria-label={t("clients.dialog.removeContact", { value: c.value })}
                    onClick={() => void removeContact(i, c.id)}
                  >
                    {t("clients.dialog.remove")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-2">
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              {t("clients.dialog.contactType")}
              <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} className={inputClass}>
                <option value="email">{t("clients.kinds.email")}</option>
                <option value="domain">{t("clients.kinds.domain")}</option>
              </select>
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-ink-muted">
              {t("clients.dialog.contact")}
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void addContact();
                  }
                }}
                placeholder={kind === "email" ? "name@company.com" : "company.com"}
                className={inputClass}
              />
            </label>
            <button type="button" className={secondaryButton} onClick={() => void addContact()}>
              {t("clients.dialog.addContact")}
            </button>
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
