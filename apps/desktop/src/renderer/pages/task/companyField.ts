import { useTranslation } from "react-i18next";
import { useProjectClients } from "../../data/queries/projectSettings";

/**
 * Le aziende di un campo «azienda» (Sviluppo prodotti, fetta 3, D7–D9): il nome per la lettura
 * (anche di un'azienda archiviata, marcata) e le scelte per la scrittura, le
 * aziende VIVE col ruolo del campo o della colonna, più quella che il valore
 * ha già (si tiene anche se nel frattempo ha perso il ruolo o è archiviata,
 * come sul server: un valore che c'era non si riverifica). Il valore è quello
 * SALVATO, non il testo dell'editor; se l'elenco non lo ha (carica, o la
 * lettura è fallita) resta come opzione di riserva col suo `label`, come per
 * la persona (review della #221, D4). Legge l'elenco del
 * progetto (anche le archiviate), che la cache tiene uno per progetto.
 */
export function useCompanies(projectId: string): {
  label: (id: string) => string;
  choices: (role: string | undefined, saved: string | null) => { id: string; label: string }[];
} {
  const { t } = useTranslation();
  const result = useProjectClients(projectId, { includeArchived: true }).data;
  const items = result && result.ok ? result.items : [];
  const label = (id: string) => {
    const c = items.find((x) => x.id === id);
    // Mentre l'elenco carica, o un'azienda che non c'è più: niente id grezzo.
    if (!c) return t("taskDetail.customFields.someCompany");
    return c.archivedAt ? t("clients.field.archivedMark", { name: c.name }) : c.name;
  };
  return {
    label,
    choices(role, saved) {
      const live = items.filter((c) => c.id === saved || (!c.archivedAt && (!role || (c.roles as readonly string[]).includes(role))));
      const out = live.map((c) => ({ id: c.id, label: label(c.id) }));
      return saved && !live.some((c) => c.id === saved) ? [{ id: saved, label: label(saved) }, ...out] : out;
    },
  };
}
