import { backlogItemRequesters, backlogItems, backlogItemTickets, customFieldGroups, customFields, customFieldValues, milestones, projectClients, projects, projectStatuses, projectTaskTypes, tickets, type Db } from "@stubwise/db";
import { and, asc, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { visibleCustomFieldValue, type CustomFieldConfig } from "@stubwise/shared";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Un evento delle Automations come lo leggono i campi dell'inizio: tipo, progetto, oggetto, la fotografia del trigger. */
export interface AutomationEventRef {
  kind: "task_created" | "task_closed" | "request_created" | "request_converted" | "milestone_reached" | "milestone_created";
  projectId: string;
  objectId: string;
  payload: unknown;
}

/**
 * I CAMPI DELL'INIZIO di un evento (`triggerFields.ts` di `@stubwise/shared`),
 * composti dalle righe vere (area 7, fetta 1). Sta qui perché lo usano il
 * consumatore del worker (l'esecuzione vera) e gli esempi della prova nel
 * server: la prova parte coi dati che leggerebbe l'esecuzione. Un oggetto
 * sparito ripiega sulla fotografia del trigger (`payload`).
 */

async function projectCodeOf(tx: Tx, projectId: string): Promise<string> {
  const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  return p?.code ?? "";
}

/** Un giorno (`date`) o un istante come stringa, vuoto se manca. */
const isoOf = (d: Date | string | null | undefined): string => (d instanceof Date ? d.toISOString() : (d ?? ""));

/**
 * I valori CONFERMATI dei campi vivi di una task o di un traguardo, per
 * chiave (Sviluppo prodotti, fetta 4.1, D3): mai le bozze. Una tabella è l'elenco delle celle
 * delle righe (si usa in un «per ogni»); il resto com'è salvato (scelta e
 * azienda sono l'id).
 */
async function customValues(tx: Tx, target: { ticketId: string } | { milestoneId: string }): Promise<Record<string, unknown>> {
  // I campi VIVI dei gruppi vivi del bersaglio, come le letture (`liveValueRows` del server):
  // per una task, solo il gruppo del suo tipo di adesso.
  const live = [isNotNull(customFieldValues.value), isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)];
  const rows =
    "ticketId" in target
      ? await tx
          .select({ key: customFields.key, type: customFields.type, config: customFields.config, value: customFieldValues.value })
          .from(customFieldValues)
          .innerJoin(tickets, eq(tickets.id, customFieldValues.ticketId))
          .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
          .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
          .where(
            and(
              eq(customFieldValues.ticketId, target.ticketId),
              ...live,
              eq(customFieldGroups.appliesTo, "task_type"),
              eq(tickets.type, "task"),
              sql`${customFieldGroups.taskTypeId} = ${tickets.taskTypeId}`,
            ),
          )
      : await tx
          .select({ key: customFields.key, type: customFields.type, config: customFields.config, value: customFieldValues.value })
          .from(customFieldValues)
          .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
          .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
          .where(and(eq(customFieldValues.milestoneId, target.milestoneId), ...live, eq(customFieldGroups.appliesTo, "milestone")));
  return Object.fromEntries(
    rows.map((r) => {
      // Review B4: le celle delle colonne archiviate non escono (come le letture, `visibleCustomFieldValue`).
      const value = visibleCustomFieldValue({ type: r.type, config: r.config as CustomFieldConfig }, r.value);
      return [r.key, r.type === "table" && Array.isArray(value) ? (value as { cells?: Record<string, unknown> }[]).map((row) => ({ ...(row.cells ?? {}) })) : value];
    }),
  );
}

async function taskFields(tx: Tx, ticketId: string, code: string, snapshot: Record<string, unknown>) {
  const [t] = await tx
    .select({
      number: tickets.number,
      title: tickets.title,
      assigneeId: tickets.assigneeId,
      status: projectStatuses.name,
      taskTypeId: tickets.taskTypeId,
      taskTypeName: projectTaskTypes.name,
      milestoneId: tickets.milestoneId,
      milestoneName: milestones.name,
      clientId: tickets.clientId,
      clientName: projectClients.name,
      clientRoles: projectClients.roles,
      startDate: tickets.startDate,
      dueDate: tickets.dueDate,
    })
    .from(tickets)
    .leftJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
    .leftJoin(projectTaskTypes, eq(projectTaskTypes.id, tickets.taskTypeId))
    .leftJoin(milestones, eq(milestones.id, tickets.milestoneId))
    .leftJoin(projectClients, eq(projectClients.id, tickets.clientId))
    .where(eq(tickets.id, ticketId));
  const number = t?.number ?? (snapshot.number as number | undefined) ?? null;
  return {
    codice: number === null ? "" : `${code}-${number}`,
    titolo: t?.title ?? (snapshot.title as string | undefined) ?? "",
    progetto: code,
    incaricato: t?.assigneeId ?? (snapshot.assigneeId as string | null | undefined) ?? "",
    stato: t?.status ?? "",
    // Sviluppo prodotti, fetta 4.1 (D3): per id, col nome accanto; i valori confermati dei campi.
    id: t ? ticketId : "",
    tipo: { id: t?.taskTypeId ?? "", nome: t?.taskTypeName ?? "" },
    traguardo: { id: t?.milestoneId ?? "", nome: t?.milestoneName ?? "" },
    azienda: { id: t?.clientId ?? "", nome: t?.clientName ?? "", ruoli: t?.clientRoles ?? [] },
    inizio: isoOf(t?.startDate),
    scadenza: isoOf(t?.dueDate),
    campi: t ? await customValues(tx, { ticketId }) : {},
  };
}

async function milestoneFields(tx: Tx, milestoneId: string, code: string, snapshot: Record<string, unknown>) {
  const [m] = await tx.select({ name: milestones.name, dueDate: milestones.dueDate }).from(milestones).where(eq(milestones.id, milestoneId));
  return {
    nome: m?.name ?? (snapshot.name as string | undefined) ?? "",
    progetto: code,
    // Sviluppo prodotti, fetta 4.1 (D3, D4).
    id: m ? milestoneId : "",
    data: isoOf(m?.dueDate ?? (snapshot.dueDate as string | null | undefined)),
    campi: m ? await customValues(tx, { milestoneId }) : {},
  };
}

async function requestFields(tx: Tx, itemId: string, code: string, snapshot: Record<string, unknown>) {
  const [r] = await tx
    .select({ number: backlogItems.number, title: backlogItems.title, document: backlogItems.document, urgency: backlogItems.urgency })
    .from(backlogItems)
    .where(eq(backlogItems.id, itemId));
  const [requester] = await tx
    .select({ userId: backlogItemRequesters.userId })
    .from(backlogItemRequesters)
    .where(eq(backlogItemRequesters.itemId, itemId))
    .orderBy(asc(backlogItemRequesters.requestedAt), asc(backlogItemRequesters.userId))
    .limit(1);
  // «Dal supporto»: la voce nasce da una task del widget del customer service.
  const [support] = await tx
    .select({ id: tickets.id })
    .from(backlogItemTickets)
    .innerJoin(tickets, eq(tickets.id, backlogItemTickets.ticketId))
    .where(and(eq(backlogItemTickets.itemId, itemId), notInArray(backlogItemTickets.role, ["converted_to"]), eq(tickets.source, "widget")))
    .limit(1);
  const number = r?.number ?? (snapshot.number as number | undefined) ?? null;
  return {
    codice: number === null ? "" : `${code}-R${number}`,
    titolo: r?.title ?? (snapshot.title as string | undefined) ?? "",
    descrizione: r?.document ?? "",
    progetto: code,
    richiedente: requester?.userId ?? "",
    urgenza: r?.urgency ?? (snapshot.urgency as string | null | undefined) ?? "",
    dal_supporto: support !== undefined,
  };
}

/** I campi dell'inizio di un evento, dalle righe vere al consumo. */
export async function automationEventFields(tx: Tx | Db, event: AutomationEventRef): Promise<Record<string, unknown>> {
  const t = tx as Tx;
  const snapshot = (event.payload ?? {}) as Record<string, unknown>;
  const code = await projectCodeOf(t, event.projectId);
  switch (event.kind) {
    case "task_created":
    case "task_closed":
      return { task: await taskFields(t, event.objectId, code, snapshot) };
    case "request_created":
      return { richiesta: await requestFields(t, event.objectId, code, snapshot) };
    case "request_converted": {
      const ticketId = typeof snapshot.ticketId === "string" ? snapshot.ticketId : null;
      return {
        richiesta: await requestFields(t, event.objectId, code, snapshot),
        ...(ticketId ? { task: await taskFields(t, ticketId, code, {}) } : {}),
      };
    }
    case "milestone_reached":
    case "milestone_created":
      return { traguardo: await milestoneFields(t, event.objectId, code, snapshot) };
  }
}
