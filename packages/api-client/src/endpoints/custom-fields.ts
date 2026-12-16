import { customFieldGroupSchema, customFieldListSchema, customFieldSchema } from "@stubwise/shared";
import type {
  CreateCustomFieldGroupInput,
  CreateCustomFieldInput,
  CustomField,
  CustomFieldGroup,
  CustomFieldList,
  Reader,
  ReorderCustomFieldGroupsInput,
  ReorderCustomFieldsInput,
  UpdateCustomFieldGroupInput,
  UpdateCustomFieldInput,
} from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * Le definizioni dei campi personalizzati di un progetto (Sviluppo prodotti, fetta 1b, 14 dic
 * 2026): gruppi (dei traguardi o di un tipo di task) e campi. L'elenco lo
 * legge ogni membro; scrivere vuole `project.settings.manage`. Si archiviano,
 * non si eliminano. Errori: 404 `not_found`, 403 `forbidden`, 409
 * `name_taken` / `key_taken`, 400 `invalid_task_type` / `task_type_archived` /
 * `invalid_group` / `group_archived` / `field_archived` / `invalid_config` /
 * `unknown_option` / `invalid_order`.
 */
export function createCustomFieldsEndpoints(request: ApiRequest) {
  const base = (projectId: string) => `/api/projects/${seg(projectId)}/fields`;
  return {
    /** I gruppi vivi coi loro campi vivi, nell'ordine; con `archived: "include"` anche gli archiviati. */
    list(projectId: string, opts: { archived?: "include" } = {}): Promise<Reader<CustomFieldList>> {
      return request("GET", `${base(projectId)}${toQuery({ archived: opts.archived })}`, undefined, customFieldListSchema);
    },
    createGroup(projectId: string, body: CreateCustomFieldGroupInput): Promise<Reader<CustomFieldGroup>> {
      return request("POST", `${base(projectId)}/groups`, body, customFieldGroupSchema);
    },
    updateGroup(projectId: string, groupId: string, body: UpdateCustomFieldGroupInput): Promise<Reader<CustomFieldGroup>> {
      return request("PATCH", `${base(projectId)}/groups/${seg(groupId)}`, body, customFieldGroupSchema);
    },
    archiveGroup(projectId: string, groupId: string): Promise<Reader<CustomFieldGroup>> {
      return request("POST", `${base(projectId)}/groups/${seg(groupId)}/archive`, undefined, customFieldGroupSchema);
    },
    reorderGroups(projectId: string, body: ReorderCustomFieldGroupsInput): Promise<Reader<CustomFieldList>> {
      return request("PUT", `${base(projectId)}/groups/order`, body, customFieldListSchema);
    },
    createField(projectId: string, body: CreateCustomFieldInput): Promise<Reader<CustomField>> {
      return request("POST", base(projectId), body, customFieldSchema);
    },
    updateField(projectId: string, fieldId: string, body: UpdateCustomFieldInput): Promise<Reader<CustomField>> {
      return request("PATCH", `${base(projectId)}/${seg(fieldId)}`, body, customFieldSchema);
    },
    archiveField(projectId: string, fieldId: string): Promise<Reader<CustomField>> {
      return request("POST", `${base(projectId)}/${seg(fieldId)}/archive`, undefined, customFieldSchema);
    },
    reorderFields(projectId: string, body: ReorderCustomFieldsInput): Promise<Reader<CustomFieldGroup>> {
      return request("PUT", `${base(projectId)}/order`, body, customFieldGroupSchema);
    },
  };
}
