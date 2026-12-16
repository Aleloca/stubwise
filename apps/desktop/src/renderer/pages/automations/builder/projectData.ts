import { useMemo } from "react";
import type { AutomationCustomFields } from "@stubwise/shared";
import { automationCustomFieldsFrom } from "../../../domain/automations/customFields";
import { useCustomFields, useProjectClients, useProjectTaskTypes } from "../../../data/queries/projectSettings";
import type { BuilderState } from "./context";

const NONE: AutomationCustomFields = { task: [], milestone: [] };

/**
 * I dati del progetto che il costruttore usa (Sviluppo prodotti, fetta 4.1): i campi
 * personalizzati come dati dell'inizio (D3), i tipi di task e le aziende vivi
 * per i selettori di «crea task» (D6). Una generale non ne ha (D8). Letture
 * accessorie: finché caricano, o se non rispondono, sono vuote.
 */
export function useAutomationProjectData(projectId: string | null): Pick<BuilderState, "customFields" | "projectRefs"> {
  const id = projectId ?? "";
  const fields = useCustomFields(id);
  const types = useProjectTaskTypes(id);
  const clients = useProjectClients(id);
  return useMemo(() => {
    const groups = fields.data && fields.data.ok ? fields.data.groups : [];
    const taskTypes = types.data && types.data.ok ? types.data.items.map((x) => ({ id: x.id, name: x.name })) : [];
    const companies = clients.data && clients.data.ok ? clients.data.items.map((c) => ({ id: c.id, name: c.name, roles: [...(c.roles ?? [])] })) : [];
    const fieldsByType: BuilderState["projectRefs"]["fieldsByType"] = {};
    for (const g of groups.filter((x) => x.archivedAt === null && x.appliesTo === "task_type" && x.taskTypeId)) {
      const list = (fieldsByType[g.taskTypeId!] ??= []);
      for (const f of g.fields.filter((x) => x.archivedAt === null)) {
        list.push({
          key: f.key,
          label: f.label,
          type: f.type,
          options: (f.config.options ?? []).filter((o) => !o.archived).map((o) => ({ id: o.id, label: o.label })),
          role: f.config.role ?? null,
        });
      }
    }
    const dataFields: BuilderState["projectRefs"]["dataFields"] = {};
    for (const g of groups.filter((x) => x.archivedAt === null)) {
      const prefix = g.appliesTo === "milestone" ? "traguardo" : "task";
      for (const f of g.fields.filter((x) => x.archivedAt === null)) {
        dataFields[`${prefix}.campi.${f.key}`] = {
          type: f.type,
          options: (f.config.options ?? []).filter((o) => !o.archived).map((o) => ({ id: o.id, label: o.label })),
          role: f.config.role ?? null,
        };
      }
    }
    return { customFields: projectId ? automationCustomFieldsFrom(groups) : NONE, projectRefs: { taskTypes, companies, fieldsByType, dataFields } };
  }, [projectId, fields.data, types.data, clients.data]);
}
