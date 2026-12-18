import { z } from "zod";
import { milestoneDriveFolderSchema } from "../drive-milestone.js";
import { customFieldValueViewSchema } from "./custom-field-values.js";
import { personRefSchema } from "./person-ref.js";
import { ticketStatusSchema } from "./ticket.js";

/**
 * Milestone di PROGETTO: raggruppa i ticket verso un obiettivo con scadenza.
 *
 * Gli schemi vivono qui, e non solo dentro la rotta del server, perché la web
 * app li usa per tipare il proprio client: prima aveva le sue interfacce
 * scritte a mano, ed è così che la creazione dalla UI è potuta divergere dal
 * body che il server esigeva senza che nulla se ne accorgesse.
 *
 * `repositoryId` NON fa parte della proiezione pubblica: dalla fase 5 è un
 * dettaglio d'origine nullable sulla riga, non un'informazione di prodotto.
 */
export const milestoneStatusSchema = z.enum(["open", "closed"]);
export type MilestoneStatus = z.infer<typeof milestoneStatusSchema>;

export const milestoneSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  /** Descrizione libera; null = nessuna. */
  description: z.string().nullable(),
  /** Scadenza ISO 8601; null = nessuna scadenza. */
  dueDate: z.iso.datetime().nullable(),
  status: milestoneStatusSchema,
  /**
   * Quando la milestone è stata chiusa; null se aperta (riaprirla lo azzera).
   * `status` dice CHE è chiusa, questo QUANDO — è il dato che serve alla
   * timeline di progetto per collocare l'evento.
   */
  closedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /**
   * Area 7 (fetta 1): l'ha creato un'esecuzione di un'automazione
   * (`milestones.automation_run_id`). Dice solo SE chiedere la riga d'origine
   * (`GET /api/automation-origin?milestone=`), che decide cosa mostrare.
   * Additivo e FACOLTATIVO: un server di prima non lo manda, e assente vale
   * «no» (`automationCreated === true` per chiedere la riga).
   */
  automationCreated: z.boolean().optional(),
  /**
   * Sviluppo prodotti, fetta 1d (D7): i valori dei campi personalizzati del traguardo (i campi
   * vivi dei gruppi `milestone`), col confermato e il SEGNALE della bozza; il
   * contenuto della bozza si legge solo da `…/fields/drafts`. Additivo con
   * default: MCP e mobile leggono già i traguardi, e un server di prima non
   * lo manda.
   */
  customFields: z.array(customFieldValueViewSchema).default([]),
  /**
   * Sviluppo prodotti, fetta 5 (D10): la cartella Google del traguardo, creata
   * dal service account o collegata a mano; DERIVATA a lettura. Additivo col
   * default: un server di prima non la manda.
   */
  driveFolder: milestoneDriveFolderSchema.nullable().default(null),
});
export type Milestone = z.infer<typeof milestoneSchema>;

/**
 * Avanzamento di una milestone: totale, completati e ripartizione per stato.
 *
 * `byStatus` è un record PARZIALE: il server oggi emette tutti gli stati, ma
 * promettere al client che ci siano sempre tutti è una garanzia che nessuno
 * vuole dover mantenere quando l'insieme degli stati cambia — e i consumatori
 * leggono comunque una chiave alla volta.
 */
export const milestoneCountsSchema = z.object({
  total: z.number().int(),
  completed: z.number().int(),
  byStatus: z.partialRecord(ticketStatusSchema, z.number().int()),
});
export type MilestoneCounts = z.infer<typeof milestoneCountsSchema>;

/** Milestone con avanzamento (lista, dettaglio, PATCH). */
export const milestoneWithCountsSchema = milestoneSchema.extend({
  counts: milestoneCountsSchema,
});
export type MilestoneWithCounts = z.infer<typeof milestoneWithCountsSchema>;

const nameSchema = z.string().min(1).max(200);
const descriptionSchema = z.string().max(5000).nullable();
// ISO datetime o null (azzeramento). `.optional()` separa "campo assente" da "null".
const dueDateSchema = z.iso.datetime().nullable();

/**
 * Body di creazione. `repositoryId` è OPZIONALE: la milestone appartiene al
 * progetto, e la web app non lo manda. Quando c'è, deve appartenere a quel
 * progetto (400 altrimenti).
 */
export const milestoneDraftSchema = z.object({
  projectId: z.uuid(),
  repositoryId: z.uuid().optional(),
  name: nameSchema,
  description: descriptionSchema.optional(),
  dueDate: dueDateSchema.optional(),
  status: milestoneStatusSchema.optional(),
});
export type MilestoneDraft = z.infer<typeof milestoneDraftSchema>;

/**
 * Body di modifica: tutti i campi opzionali, gli assenti restano invariati.
 * `closedAt` NON è modificabile a mano — lo governa il passaggio di `status`,
 * così non può esistere una milestone chiusa senza data di chiusura.
 */
export const milestonePatchSchema = z.object({
  name: nameSchema.optional(),
  description: descriptionSchema.optional(),
  dueDate: dueDateSchema.optional(),
  status: milestoneStatusSchema.optional(),
});
export type MilestonePatch = z.infer<typeof milestonePatchSchema>;

/**
 * Una voce della storia di un traguardo (Sviluppo prodotti, fetta 1d, D5 decisa da 46,
 * `GET /api/milestones/:id/activity`). Per ora solo i cambi del CONFERMATO dei
 * campi personalizzati (`field = customField`), resi a lettura come quelli
 * della task: le opzioni per etichetta, le persone dalla maschera.
 */
export const milestoneActivityEntryViewSchema = z.object({
  id: z.string(),
  milestoneId: z.uuid(),
  kind: z.enum(["field_change"]),
  authorId: personRefSchema.nullable(),
  at: z.iso.datetime(),
  field: z.string(),
  /** L'etichetta del campo al momento del cambio. */
  fieldLabel: z.string().optional(),
  /** Il tipo del campo (per dire sì/no solo sui `boolean`). */
  fieldType: z.string().optional(),
  /** Il cambio è la conferma di una bozza. */
  confirmedDraft: z.boolean().optional(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** «via Claude Code» (0237). */
  viaClaudeCode: z.boolean().default(false),
  /** «via <app>» (sviluppo prodotti, fetta 6): l'app esterna da cui l'ha fatto la persona; il nome derivato a lettura. */
  viaApp: z.object({ id: z.uuid(), name: z.string() }).nullable().default(null),
});
export type MilestoneActivityEntryView = z.infer<typeof milestoneActivityEntryViewSchema>;

export const milestoneActivityViewSchema = z.object({ entries: z.array(milestoneActivityEntryViewSchema) });
export type MilestoneActivityView = z.infer<typeof milestoneActivityViewSchema>;
