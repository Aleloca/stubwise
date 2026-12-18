import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, milestones, projects, projectTaskTypes, tickets, type Db } from "@stubwise/db";
import type { AnalysisFieldDef, CustomFieldConfig, CustomFieldType } from "@stubwise/shared";

/**
 * Il contesto CHIUSO del lavoro di analisi (sviluppo prodotti, fetta 4b;
 * `docs/invariants/task-analysis.md`, punti 5 e 6). È tutto ciò che il
 * modello vede, ed è quindi anche tutto ciò che una pagina ostile può fargli
 * mandare fuori:
 * - della task: codice, titolo, descrizione, tipo;
 * - del tipo: nome e istruzioni per Claude;
 * - le definizioni dei campi vivi dei gruppi vivi del tipo;
 * - i valori CONFERMATI della task in quei campi e del suo traguardo;
 * - il nome del progetto.
 * Mai bozze, commenti, altre task, persone per nome (escono come «persona»),
 * posta, calendario, Chat, Drive, segreti, repository. Le tabelle che questo
 * modulo legge sono un elenco chiuso: lo tiene `context.test.ts`.
 */
export interface AnalysisField extends AnalysisFieldDef {
  label: string;
  /** Il valore confermato, già reso leggibile (persone e aziende mascherate); null se manca. */
  confirmed: string | null;
}

export interface AnalysisContext {
  ticketId: string;
  projectId: string;
  taskTypeId: string;
  milestoneId: string | null;
  code: string;
  title: string;
  description: string;
  projectName: string;
  typeName: string;
  instructions: string | null;
  /** I campi che Claude può compilare (persona e azienda compresi: il filtro li scarta, il prompt li dice esclusi). */
  fields: AnalysisField[];
  /** I valori confermati del traguardo, per contesto (etichetta → valore). */
  milestoneValues: { label: string; value: string }[];
}

/** Il contesto, o null se la task non è (più) di un tipo «analisi». */
export async function buildAnalysisContext(db: Db, ticketId: string): Promise<AnalysisContext | null> {
  const [row] = await db
    .select({
      projectId: tickets.projectId,
      number: tickets.number,
      title: tickets.title,
      body: tickets.body,
      type: tickets.type,
      milestoneId: tickets.milestoneId,
      taskTypeId: tickets.taskTypeId,
      projectCode: projects.code,
      projectName: projects.name,
      typeName: projectTaskTypes.name,
      claudeWork: projectTaskTypes.claudeWork,
      instructions: projectTaskTypes.claudeInstructions,
    })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .leftJoin(projectTaskTypes, and(eq(projectTaskTypes.id, tickets.taskTypeId), eq(projectTaskTypes.projectId, tickets.projectId)))
    .where(eq(tickets.id, ticketId));
  if (!row || row.type !== "task" || !row.taskTypeId || row.claudeWork !== "analysis") return null;

  const fieldRows = await db
    .select({ id: customFields.id, key: customFields.key, label: customFields.label, type: customFields.type, config: customFields.config })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(
      and(
        eq(customFields.projectId, row.projectId),
        eq(customFieldGroups.appliesTo, "task_type"),
        eq(customFieldGroups.taskTypeId, row.taskTypeId),
        isNull(customFields.archivedAt),
        isNull(customFieldGroups.archivedAt),
      ),
    )
    .orderBy(asc(customFieldGroups.position), asc(customFields.position), asc(customFields.id));
  const values =
    fieldRows.length === 0
      ? []
      : await db
          .select({ fieldId: customFieldValues.fieldId, value: customFieldValues.value })
          .from(customFieldValues)
          .where(and(eq(customFieldValues.ticketId, ticketId), inArray(customFieldValues.fieldId, fieldRows.map((f) => f.id)), isNotNull(customFieldValues.value)));
  const valueOf = new Map(values.map((v) => [v.fieldId, v.value]));

  const fields: AnalysisField[] = fieldRows.map((f) => {
    const def = { key: f.key, type: f.type as CustomFieldType, config: f.config as CustomFieldConfig };
    return { ...def, label: f.label, confirmed: readable(def, valueOf.get(f.id)) };
  });

  const milestoneValues = row.milestoneId ? await milestoneContext(db, row.projectId, row.milestoneId) : [];
  return {
    ticketId,
    projectId: row.projectId,
    taskTypeId: row.taskTypeId,
    milestoneId: row.milestoneId,
    code: `${row.projectCode}-${row.number}`,
    title: row.title,
    description: row.body,
    projectName: row.projectName,
    typeName: row.typeName ?? "",
    instructions: row.instructions,
    fields,
    milestoneValues,
  };
}

async function milestoneContext(db: Db, projectId: string, milestoneId: string): Promise<{ label: string; value: string }[]> {
  const [milestone] = await db.select({ id: milestones.id }).from(milestones).where(and(eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
  if (!milestone) return [];
  const rows = await db
    .select({ label: customFields.label, key: customFields.key, type: customFields.type, config: customFields.config, value: customFieldValues.value })
    .from(customFieldValues)
    .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFieldValues.milestoneId, milestoneId), isNotNull(customFieldValues.value), isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)))
    .orderBy(asc(customFieldGroups.position), asc(customFields.position));
  return rows.flatMap((r) => {
    const value = readable({ key: r.key, type: r.type as CustomFieldType, config: r.config as CustomFieldConfig }, r.value);
    return value === null ? [] : [{ label: r.label, value }];
  });
}

const MAX_VALUE = 2000;

/** Un valore confermato come testo per il prompt: le scelte con l'etichetta, persone e aziende mascherate. */
export function readable(def: AnalysisFieldDef, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const optionLabel = (id: unknown) => (def.config.options ?? []).find((o) => o.id === id)?.label ?? "?";
  let out: string;
  switch (def.type) {
    case "person":
      out = "(persona)";
      break;
    case "company":
      out = "(azienda)";
      break;
    case "choice":
      out = optionLabel(value);
      break;
    case "multi_choice":
      out = Array.isArray(value) ? value.map(optionLabel).join(", ") : "";
      break;
    case "table": {
      const columns = new Map((def.config.columns ?? []).filter((c) => !c.archived).map((c) => [c.key, c]));
      const rows = Array.isArray(value) ? value : [];
      out = rows
        .map((r) => {
          const cells = (r as { cells?: Record<string, unknown> }).cells ?? {};
          return Object.entries(cells)
            .filter(([k]) => columns.has(k))
            .map(([k, v]) => {
              const col = columns.get(k)!;
              return `${col.label}: ${readable({ key: k, type: col.type, config: col.config }, v) ?? ""}`;
            })
            .join("; ");
        })
        .join("\n");
      break;
    }
    default:
      out = typeof value === "string" ? value : JSON.stringify(value);
  }
  return out.length > MAX_VALUE ? `${out.slice(0, MAX_VALUE)}…` : out;
}
