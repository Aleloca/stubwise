import { recordChange } from "../changelog/index";
import { encodeSwitch } from "../changelog/settingValues";
import { MODULE_ORDER } from "../../domain/templates";
import { PROJECT_CODE_PATTERN } from "@stubwise/shared";
import type { Project } from "../model";
import { state } from "../store";
import { writer } from "../writer";
import { managedProject, projectObject, refuse } from "./common";
import type { ProjectResult } from "./types";
import { DESCRIPTION_MAX, NAME_MAX } from "./limits";

export { DESCRIPTION_MAX, NAME_MAX } from "./limits";

// Progetto → Settings → General (area 9c, Task 2): il nome, la descrizione
// e, dal 10 dic 2026, il codice (il vecchio resta fra i `formerCodes`, come
// gli alias del server). Si scrive con
// `project.settings.manage` nel progetto; ordine dei controlli di
// `common.ts`. Una voce per campo cambiato: `project.renamed` col nome di
// prima e di dopo (un nome dato da una persona si salva com'è),
// `project.description_changed` senza il testo (dice che è cambiata:
// scelta del controller).

/** Il formato del codice che il server accetta (`projectCodeSchema`). */
const CODE_RE = new RegExp(`^${PROJECT_CODE_PATTERN}$`);

/** Cambia nome, descrizione e codice; i campi assenti restano com'erano. */
export async function updateProjectGeneral(
  projectId: string,
  input: { name?: string; description?: string; code?: string },
): Promise<ProjectResult> {
  return updateProjectGeneralAs(
    await writer("projectSettings.updateProjectGeneral"),
    projectId,
    input,
  );
}

/** La forma sincrona di `updateProjectGeneral` per chi ha già passato il cancello (il catalogo di Claude, area 10a). */
export function updateProjectGeneralAs(
  me: string,
  projectId: string,
  input: { name?: string; description?: string; code?: string },
): ProjectResult {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const { project } = managed;
  const name = input.name === undefined ? project.name : input.name.trim();
  if (!name || name.length > NAME_MAX) return refuse.invalid("name");
  const description =
    input.description === undefined ? (project.description ?? "") : input.description.trim();
  if (description.length > DESCRIPTION_MAX) return refuse.invalid("description");
  const code = input.code === undefined ? project.code : input.code.trim().toUpperCase();
  if (!CODE_RE.test(code)) return refuse.invalid("code");
  // Preso: il codice attuale o uno vecchio di un ALTRO progetto (i propri si riprendono).
  if (state.projects.some((p) => p.id !== project.id && (p.code === code || p.formerCodes?.includes(code))))
    return refuse.invalid("code_taken");

  const before = { name: project.name, description: project.description ?? "" };
  project.name = name;
  project.description = description;
  if (code !== project.code) changeCode(project, code);
  if (before.name !== name)
    recordChange({
      kind: "project.renamed",
      actorId: me,
      projectId: project.id,
      object: projectObject(project),
      before: before.name,
      after: name,
    });
  if (before.description !== description)
    recordChange({
      kind: "project.description_changed",
      actorId: me,
      projectId: project.id,
      object: projectObject(project),
    });
  return { ok: true };
}

/**
 * Il cambio di codice sui dati finti, come il server: il vecchio fra i
 * `formerCodes` (tornare a uno vecchio lo toglie da lì), e i codici col
 * prefisso degli oggetti del progetto (task `OLD-12`, richieste, automazioni,
 * rilasci…) passano al nuovo. Nel prototipo quei codici sono salvati, non
 * derivati: si riscrivono tutti, in ogni elenco dello stato.
 */
function changeCode(project: Project, code: string): void {
  const old = project.code;
  project.formerCodes = [...(project.formerCodes ?? []).filter((c) => c !== code), old];
  project.code = code;
  for (const list of Object.values(state)) {
    if (!Array.isArray(list)) continue;
    for (const item of list as { projectId?: unknown; code?: unknown }[]) {
      if (item && item.projectId === project.id && typeof item.code === "string" && item.code.startsWith(`${old}-`))
        item.code = code + item.code.slice(old.length);
    }
  }
}

/**
 * L'interruttore «Docs» di General (area 11a, Q4): spento nasconde i Docs e
 * lo spazio Prodotto, e tiene le pagine (riacceso, ci sono). Si scrive con
 * `project.settings.manage`; una voce `project.docs_toggled` con «on»/«off»
 * di prima e di dopo, nessuna se non cambia nulla.
 */
export async function setDocsModule(projectId: string, on: boolean): Promise<ProjectResult> {
  return setDocsModuleAs(await writer("projectSettings.setDocsModule"), projectId, on);
}

/** La forma sincrona di `setDocsModule`, per chi ha già passato il cancello. */
export function setDocsModuleAs(me: string, projectId: string, on: boolean): ProjectResult {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const { project } = managed;
  const before = project.modules.includes("docs");
  if (before === on) return { ok: true };
  const modules = new Set(project.modules);
  if (on) modules.add("docs");
  else modules.delete("docs");
  project.modules = MODULE_ORDER.filter((m) => modules.has(m));
  recordChange({
    kind: "project.docs_toggled",
    actorId: me,
    projectId: project.id,
    object: projectObject(project),
    before: encodeSwitch(before),
    after: encodeSwitch(on),
  });
  return { ok: true };
}
