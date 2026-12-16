import { useTranslation } from "react-i18next";
import { useProjectClients } from "../data/queries/projectSettings";

// Il segno del cliente di progetto su una riga (task, richiesta) — fetta 2 di
// clienti e cartelle del Drive, 4 dic 2026: il nome (e dalla fetta 3 dello sviluppo prodotti il ruolo), «(archived)» se il
// cliente è archiviato. Legge l'elenco del progetto (anche gli archiviati),
// che la cache tiene uno per progetto: le righe non moltiplicano le letture.

export function ClientMark({ projectId, clientId }: { projectId: string; clientId: string }) {
  const { t } = useTranslation();
  const result = useProjectClients(projectId, { includeArchived: true }).data;
  const client = result && result.ok ? result.items.find((c) => c.id === clientId) : undefined;
  if (!client) return null;
  const name = client.archivedAt ? t("clients.field.archivedMark", { name: client.name }) : client.name;
  // Sviluppo prodotti, fetta 3 (review della #221, D1): il ruolo accanto al nome, anche nel titolo e nel nome accessibile.
  const roles = client.roles.map((r) => t(`clients.roles.${r}`)).join(" · ");
  // Un'azienda coi soli ruoli che l'app non conosce: il nome, senza separatore pendente.
  const label = roles ? `${name} · ${roles}` : name;
  return (
    <span data-client-mark={client.id} title={label} aria-label={label} className="flex max-w-56 min-w-0 shrink-0 items-baseline gap-1 text-xs text-ink-muted">
      <span aria-hidden="true" className="min-w-0 truncate">
        {name}
      </span>
      {roles && (
        <span aria-hidden="true" data-company-roles className="shrink-0 text-ink-faint">
          {roles}
        </span>
      )}
    </span>
  );
}
