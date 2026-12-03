/**
 * (3 dic 2026: spostato qui da `apps/server/src/services/backlog-intake.ts`,
 * che lo ri-esporta: l'esecutore condiviso delle azioni di una proposta della
 * posta, `mail-proposal-actions.ts`, sta in questo package.)
 *
 * Accodamento di un job `intake` del backlog a partire da TESTO GREZZO (titolo
 * + corpo), cioè la creazione "manuale" di una voce di discovery.
 *
 * PERCHÉ UN SERVIZIO E NON CODICE INLINE NELLA ROTTA: la stessa mutazione serve
 * a più superfici. Oggi la chiama `POST /api/projects/.../backlog` (rotta
 * `backlog.ts`); dalla fase 6 la chiamerà anche l'esecuzione di una proposta
 * Google, che ha in mano una transazione già aperta e un attore che non è
 * l'utente della richiesta HTTP. Per questo la funzione riceve il `tx` dal
 * chiamante e non ne apre uno proprio: chi accoda l'intake dentro una
 * transazione più grande (la stessa che marca la proposta come gestita) non
 * deve poter finire con un job accodato e la proposta ancora aperta.
 *
 * NB — la voce di backlog NON nasce qui: nasce nel worker, che processa il job
 * `intake` facendo dedup ed estrazione dei metadati. Questo modulo accoda e
 * basta, esattamente come faceva la rotta.
 *
 * ⚠️ `backlogIntakePayloadSchema` (`@stubwise/shared`) è una union di oggetti
 * **strict**: `{ ticketId }` oppure `{ title, body, requestedByUserId? }`.
 * Aggiungere un campo al payload farebbe fallire il parse nel worker con
 * `MalformedBacklogPayloadError`, cioè un job `failed` in silenzio: chi vuole
 * portare altro fino al worker deve prima allargare quello schema.
 */

import { eq } from "drizzle-orm";
import { backlogJobs, projects, type Db } from "@stubwise/db";

/** `Db` o una transazione drizzle già aperta dal chiamante. */
type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface EnqueueBacklogIntakeInput {
  projectId: string;
  title: string;
  body: string;
  /** Chi ha chiesto la voce (utente autenticato): il worker lo aggiunge ai richiedenti. */
  requestedByUserId?: string;
  /** «Create request» da un messaggio della Chat: il worker lo lega a fine intake. */
  chatMessageId?: string;
  /** Nata da fuori (un'email in entrata): la voce lo ricorda (review della F3). */
  externalOrigin?: "email";
}

export type EnqueueBacklogIntakeResult =
  | { ok: true; jobId: string }
  | { ok: false; error: "project_not_found" };

/**
 * Verifica che il progetto esista e accoda il job `intake` col payload manuale.
 * L'ordine (SELECT del progetto, poi INSERT) è quello della rotta: un progetto
 * inesistente non lascia job orfani in coda.
 */
export async function enqueueBacklogIntake(
  tx: DbOrTx,
  input: EnqueueBacklogIntakeInput,
): Promise<EnqueueBacklogIntakeResult> {
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!project) return { ok: false, error: "project_not_found" };

  const [job] = await tx
    .insert(backlogJobs)
    .values({
      projectId: input.projectId,
      kind: "intake",
      payload: {
        title: input.title,
        body: input.body,
        ...(input.requestedByUserId ? { requestedByUserId: input.requestedByUserId } : {}),
        ...(input.chatMessageId ? { chatMessageId: input.chatMessageId } : {}),
        ...(input.externalOrigin ? { externalOrigin: input.externalOrigin } : {}),
      },
    })
    .returning({ id: backlogJobs.id });
  if (!job) throw new Error("L'insert del job intake non ha restituito la riga creata");
  return { ok: true, jobId: job.id };
}
