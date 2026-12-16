import { projectClientListSchema, projectClientSchema } from "@stubwise/shared";
import type { AddProjectClientContactInput, CreateProjectClientInput, Reader, ProjectClient, UpdateProjectClientInput } from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * I clienti di un progetto (fetta 2 di clienti e cartelle del Drive, 4 dic
 * 2026), dalla fetta 3 dello sviluppo prodotti le AZIENDE coi ruoli (`roles`: client, supplier,
 * partner). L'elenco lo legge ogni membro (i contatti solo chi ha
 * `project.settings.manage`: per gli altri `contacts` è null); scrivere vuole
 * `project.settings.manage`. Creare un'azienda crea anche la sua cartella nel
 * Drive, sotto la radice del suo PRIMO ruolo: «Clienti», «Fornitori» o
 * «Partner» (cambiare i ruoli dopo non la sposta). Errori: 404 `not_found`
 * (progetto o azienda che non si vede, o di un altro progetto), 403
 * `forbidden`, 409 `name_taken` / `contact_exists`, 400
 * `responsible_not_member` / `invalid_contact` / `public_domain` /
 * `client_archived` / `invalid_roles` (ruoli vuoti, ignoti o ripetuti).
 */
export function createProjectClientsEndpoints(request: ApiRequest) {
  const base = (projectId: string) => `/api/projects/${seg(projectId)}/clients`;
  return {
    /** I clienti vivi; con `archived: "include"` anche gli archiviati. */
    list(projectId: string, opts: { archived?: "include" } = {}) {
      return request("GET", `${base(projectId)}${toQuery({ archived: opts.archived })}`, undefined, projectClientListSchema);
    },
    create(projectId: string, body: CreateProjectClientInput): Promise<Reader<ProjectClient>> {
      return request("POST", base(projectId), body, projectClientSchema);
    },
    update(projectId: string, clientId: string, body: UpdateProjectClientInput): Promise<Reader<ProjectClient>> {
      return request("PATCH", `${base(projectId)}/${seg(clientId)}`, body, projectClientSchema);
    },
    /** Archivia: sparisce dalle scelte; la cartella, i contatti e le voci che lo avevano restano. */
    archive(projectId: string, clientId: string): Promise<Reader<ProjectClient>> {
      return request("POST", `${base(projectId)}/${seg(clientId)}/archive`, undefined, projectClientSchema);
    },
    addContact(projectId: string, clientId: string, body: AddProjectClientContactInput): Promise<Reader<ProjectClient>> {
      return request("POST", `${base(projectId)}/${seg(clientId)}/contacts`, body, projectClientSchema);
    },
    removeContact(projectId: string, clientId: string, contactId: string): Promise<void> {
      return request("DELETE", `${base(projectId)}/${seg(clientId)}/contacts/${seg(contactId)}`);
    },
  };
}
