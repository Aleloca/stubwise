import type { Db } from "./client.js";
import { backlogItemRequesters, backlogItems, backlogJobs } from "./schema.js";

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface CreateRequestItemInput {
  projectId: string;
  title: string;
  /** Il testo della richiesta (il design, la descrizione). */
  document: string;
  /** Chi la chiede: diventa un richiedente della voce. */
  requesterId: string;
  /** Area 7: l'esecuzione che la crea. */
  automationRunId?: string | null;
  /** Area 8, F3: la conversazione di Support da cui nasce («Apri la richiesta»). */
  supportConversationId?: string | null;
  /**
   * Il job di stima (una sessione di Claude). Di default sì, come per una
   * persona; `false` SOLO dall'esecutore delle automazioni: P3 = a, nessun
   * passo della F1 avvia lavoro AI senza nessuno davanti.
   */
  estimate?: boolean;
  /**
   * «Già fatta» (1 dic 2026): la richiesta nasce già chiusa (`archived`).
   * Va con `estimate: false`: una stima di una richiesta chiusa è lavoro
   * dell'AI senza scopo. Assente = `new`, come sempre.
   */
  status?: "archived";
  /** Nata da fuori (un'email, un invito): la voce lo ricorda, come l'intake. */
  externalOrigin?: "email";
}

/**
 * Una richiesta di backlog NUOVA, come la crea una persona da `POST
 * /api/backlog/from-design`: la voce, il job di stima, il richiedente. Sta in
 * `@stubwise/db` perché la usa anche l'esecutore delle automazioni (area 7):
 * uno scrittore solo, così le due strade non divergono. Il trigger della 0169
 * pubblica `request_created` nella stessa transazione.
 */
export async function createRequestItem(db: DbOrTx, input: CreateRequestItemInput): Promise<string> {
  return (db as Db).transaction(async (tx) => {
    const [item] = await tx
      .insert(backlogItems)
      .values({
        projectId: input.projectId,
        title: input.title,
        document: input.document,
        source: "manual",
        ...(input.status ? { status: input.status } : {}),
        ...(input.externalOrigin ? { externalOrigin: input.externalOrigin } : {}),
        ...(input.automationRunId ? { automationRunId: input.automationRunId } : {}),
        ...(input.supportConversationId ? { supportConversationId: input.supportConversationId } : {}),
      })
      .returning({ id: backlogItems.id });
    if (input.estimate !== false) await tx.insert(backlogJobs).values({ projectId: input.projectId, kind: "estimate", payload: { itemId: item!.id } });
    await tx.insert(backlogItemRequesters).values({ itemId: item!.id, userId: input.requesterId }).onConflictDoNothing();
    return item!.id;
  });
}
