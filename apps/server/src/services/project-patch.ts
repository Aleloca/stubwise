import { aiProviders, automations, closures, lockProjectCodes, projectCodeAliases, projects, releases, type Db } from "@stubwise/db";
import { MODULE_ORDER, type ProjectModule, type UpdateProjectInput } from "@stubwise/shared";
import { and, eq, like, sql } from "drizzle-orm";
import { isUniqueViolation } from "../routes/shared.js";
import type { ChangeInput } from "./change-log.js";
import { recordProjectChanges } from "./project-settings-log.js";

type ProjectRow = typeof projects.$inferSelect;

/** I moduli una volta sola, nell'ordine in cui un progetto li elenca (`MODULE_ORDER`). */
export function orderedModules(modules: readonly ProjectModule[]): ProjectModule[] {
  return MODULE_ORDER.filter((m) => modules.includes(m));
}

export type PatchProjectResult =
  | { ok: true; row: ProjectRow }
  | { ok: false; error: "not_found" | "pulse_needs_backlog" | "code_taken" | "ai_provider_not_found" };

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Dopo WIL2 → NEW (10 dic 2026): WIL2 resta come alias, così i link e i
 * riferimenti già scritti aprono ancora il progetto e nessun altro progetto
 * può riprenderlo (le sue sequenze di automazioni e rilasci ripartirebbero da
 * 1 e collidrebbero coi codici vecchi). I codici salvati col prefisso
 * (automazioni `WIL2-A3`, rilasci `WIL2-V12`, il codice del rilascio nel
 * motivo di una chiusura) passano al codice nuovo; quelli di task, richieste,
 * pagine e file si derivano già a lettura.
 */
async function keepOldCode(tx: Tx, projectId: string, oldCode: string, newCode: string): Promise<void> {
  await tx.insert(projectCodeAliases).values({ code: oldCode, projectId });
  // I codici sono `[A-Z0-9]`: nel LIKE non c'è nulla da proteggere.
  const prefixed = (column: typeof automations.code | typeof releases.code) =>
    sql`${newCode} || substr(${column}, ${oldCode.length + 1})`;
  await tx.update(automations).set({ code: prefixed(automations.code) }).where(and(eq(automations.projectId, projectId), like(automations.code, `${oldCode}-%`)));
  await tx.update(releases).set({ code: prefixed(releases.code) }).where(and(eq(releases.projectId, projectId), like(releases.code, `${oldCode}-%`)));
  await tx
    .update(closures)
    .set({ sourceCode: sql`${newCode} || substr(${closures.sourceCode}, ${oldCode.length + 1})` })
    .where(and(eq(closures.projectId, projectId), like(closures.sourceCode, `${oldCode}-V%`)));
}

/**
 * Il `PATCH /api/projects/:projectId` (area 9, F7: estratto dalla rotta perché
 * lo chiamano anche le azioni di Claude, `updateProjectGeneral`,
 * `setProjectAi`, `saveProjectAutomations`). Lettura, regola del pulse,
 * scrittura e voci del registro nella STESSA transazione, con la riga
 * bloccata (area 9, F5): due salvataggi si mettono in fila.
 */
export async function patchProject(db: Db, actor: ChangeInput["actor"], projectId: string, body: UpdateProjectInput): Promise<PatchProjectResult> {
  const {
    name,
    description,
    aiProviderId,
    aiProviderExclusive,
    docAutoUpdate,
    dailyReportEnabled,
    backlogEnabled,
    pulseEnabled,
    pulseEveryDays,
    weeklyBriefEnabled,
    prCorrectionMaxRounds,
    code,
    clientName,
    modules,
  } = body;
  const updates: Partial<ProjectRow> = {};
  // Fetta 4: null toglie il cliente (torna interno); i moduli sono l'insieme intero.
  if (clientName !== undefined) updates.clientName = clientName;
  if (modules !== undefined) updates.modules = orderedModules(modules);
  if (name !== undefined) updates.name = name;
  // Codice di progetto (integrazione area 2): unico fra i codici attuali e
  // gli alias (10 dic 2026), 409 se è di un altro. Il cambio lo fa
  // `keepOldCode`, nella transazione sotto.
  if (code !== undefined) updates.code = code;
  // null azzera la descrizione, una stringa la imposta; omesso lascia.
  if (description !== undefined) updates.description = description;
  // I toggle e la cadenza: omessi restano invariati. I range li ha già
  // applicati lo schema del corpo (400), e il CHECK del DB resta l'arbitro
  // per chi scrive senza passare da qui.
  if (docAutoUpdate !== undefined) updates.docAutoUpdate = docAutoUpdate;
  if (dailyReportEnabled !== undefined) updates.dailyReportEnabled = dailyReportEnabled;
  if (backlogEnabled !== undefined) updates.backlogEnabled = backlogEnabled;
  if (pulseEnabled !== undefined) updates.pulseEnabled = pulseEnabled;
  if (pulseEveryDays !== undefined) updates.pulseEveryDays = pulseEveryDays;
  if (weeklyBriefEnabled !== undefined) updates.weeklyBriefEnabled = weeklyBriefEnabled;
  if (prCorrectionMaxRounds !== undefined) updates.prCorrectionMaxRounds = prCorrectionMaxRounds;
  // Provider AI del progetto (Docs e fix). null lo azzera (automatico); un
  // uuid deve riferire una riga ai_providers esistente; omesso lo lascia.
  if (aiProviderId !== undefined) {
    if (aiProviderId !== null) {
      const [aiProvider] = await db.select({ id: aiProviders.id }).from(aiProviders).where(eq(aiProviders.id, aiProviderId));
      if (!aiProvider) return { ok: false, error: "ai_provider_not_found" };
    }
    updates.aiProviderId = aiProviderId;
    // Provider tolto: «solo questo» non sopravvive, qualunque cosa dica il body.
    if (aiProviderId === null) updates.aiProviderExclusive = false;
  }
  // «Solo questo» vale solo con un provider (nel body o già in colonna).
  if (aiProviderExclusive !== undefined && aiProviderId === undefined) {
    if (aiProviderExclusive) {
      const [current] = await db.select({ aiProviderId: projects.aiProviderId }).from(projects).where(eq(projects.id, projectId));
      updates.aiProviderExclusive = current?.aiProviderId != null;
    } else {
      updates.aiProviderExclusive = false;
    }
  } else if (aiProviderExclusive !== undefined && aiProviderId !== null) {
    updates.aiProviderExclusive = aiProviderExclusive;
  }

  try {
    return await db.transaction(async (tx): Promise<PatchProjectResult> => {
      // Un cambio di codice prende il lock dei codici, ESCLUSIVO, PRIMA di
      // bloccare il progetto (l'ordine dei lock è nella migrazione 0264); solo
      // se il codice cambia davvero, letto senza lock: un salvataggio che
      // rimanda lo stesso codice non ferma i rilasci e le automazioni.
      if (updates.code !== undefined) {
        const [now] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
        if (now && now.code !== updates.code) await lockProjectCodes(tx);
      }
      // NO KEY UPDATE: mette in fila i salvataggi senza fermare chi inserisce righe che referenziano il progetto.
      const [current] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("no key update");
      if (!current) return { ok: false, error: "not_found" };
      // K-2, la regola del prototipo: il pulse propone dal backlog, quindi
      // acceso senza la discovery è rifiutato; spegnere la discovery lo
      // spegne nello stesso salvataggio.
      const backlogAfter = updates.backlogEnabled ?? current.backlogEnabled;
      if (pulseEnabled === true && !backlogAfter) return { ok: false, error: "pulse_needs_backlog" };
      if (updates.backlogEnabled === false && current.pulseEnabled) updates.pulseEnabled = false;
      // Lo stesso codice non si riscrive: aggiornare la colonna unica, anche
      // allo stesso valore, aspetterebbe chi sta inserendo righe che puntano
      // al progetto (un rilascio, una task).
      if (updates.code === current.code) delete updates.code;
      // Drizzle rifiuta un update senza colonne: un PATCH vuoto è una lettura.
      if (Object.keys(updates).length === 0) return { ok: true, row: current };
      const changesCode = updates.code !== undefined && updates.code !== current.code;
      // Si torna al proprio codice vecchio: prima via l'alias, o il trigger lo
      // vedrebbe preso.
      if (changesCode) await tx.delete(projectCodeAliases).where(and(eq(projectCodeAliases.code, updates.code!), eq(projectCodeAliases.projectId, current.id)));
      const [updated] = await tx.update(projects).set(updates).where(eq(projects.id, current.id)).returning();
      if (changesCode) await keepOldCode(tx, current.id, current.code, updates.code!);
      await recordProjectChanges(tx, actor, current, updated!);
      return { ok: true, row: updated! };
    });
  } catch (error) {
    if (code !== undefined && isUniqueViolation(error)) return { ok: false, error: "code_taken" };
    throw error;
  }
}
