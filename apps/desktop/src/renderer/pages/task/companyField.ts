import { useTranslation } from "react-i18next";
import { useProjectClients } from "../../data/queries/projectSettings";
import type { ProjectClient } from "../../data/types";

/**
 * Le aziende di un campo «azienda» (Wilco 3, D7–D9): il nome per la lettura
 * (anche di un'azienda archiviata, marcata) e le scelte per la scrittura, le
 * aziende VIVE col ruolo del campo o della colonna, più quella che il valore
 * ha già (si tiene anche se nel frattempo ha perso il ruolo o è archiviata,
 * come sul server: un valore che c'era non si riverifica). Legge l'elenco del
 * progetto (anche le archiviate), che la cache tiene uno per progetto.
 */
export function useCompanies(projectId: string): {
  label: (id: string) => string;
  choices: (role: string | undefined, current: string) => ProjectClient[];
} {
  const { t } = useTranslation();
  const result = useProjectClients(projectId, { includeArchived: true }).data;
  const items = result && result.ok ? result.items : [];
  return {
    label: (id) => {
      const c = items.find((x) => x.id === id);
      // Mentre l'elenco carica, o un'azienda che non c'è più: niente id grezzo.
      if (!c) return t("taskDetail.customFields.someCompany");
      return c.archivedAt ? t("clients.field.archivedMark", { name: c.name }) : c.name;
    },
    choices: (role, current) =>
      items.filter((c) => c.id === current || (!c.archivedAt && (!role || (c.roles as readonly string[]).includes(role)))),
  };
}
