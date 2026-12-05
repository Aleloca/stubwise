import { useTranslation } from "react-i18next";
import { useProjectClients } from "../data/queries/projectSettings";

// Il segno del cliente di progetto su una riga (task, richiesta) — fetta 2 di
// clienti e cartelle del Drive, 4 dic 2026: il nome, «(archived)» se il
// cliente è archiviato. Legge l'elenco del progetto (anche gli archiviati),
// che la cache tiene uno per progetto: le righe non moltiplicano le letture.

export function ClientMark({ projectId, clientId }: { projectId: string; clientId: string }) {
  const { t } = useTranslation();
  const result = useProjectClients(projectId, { includeArchived: true }).data;
  const client = result && result.ok ? result.items.find((c) => c.id === clientId) : undefined;
  if (!client) return null;
  const label = client.archivedAt ? t("clients.field.archivedMark", { name: client.name }) : client.name;
  return (
    <span data-client-mark={client.id} title={label} className="max-w-40 shrink-0 truncate text-xs text-ink-muted">
      {label}
    </span>
  );
}
