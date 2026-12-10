import { pathToFileURL } from "node:url";
import { closeProposalCards, createDb, emailMessages, emailProposals, settleProposalSuggestion, type Db } from "@stubwise/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { loadWorkerConfig } from "../config.js";

/**
 * PULIZIA delle «Quale progetto?» SENZA lavoro già aperte (0263, Task 15).
 * Dal rilascio delle chiusure fra thread la classificazione non crea più una
 * «Quale progetto?» per una mail informativa (`uncertainWork` falso): la mail
 * resta ignorata con l'esito `no_work`. Quelle nate prima restano aperte, e
 * si chiudono a mano, con gli id ESPLICITI (al deploy: c02a7701…, bf3af0e1…):
 *   docker compose exec worker node dist/google/close-choose-without-work.js --proposal <id> [--proposal <id>…] [--dry]
 *
 * Gli id espliciti, non «tutte le aperte senza azioni»: OGNI «Quale progetto?»
 * nasce senza azioni (arrivano dopo la scelta), quindi una regola generale
 * chiuderebbe anche quelle con lavoro vero.
 *
 * Per ogni proposta, nella SUA transazione: deve essere aperta
 * (`classified`/`proposed`), una «Quale progetto?» (`classification.choose`) e
 * senza azioni; diventa `ignored` con l'esito `{ type: "no_work", by: "cleanup" }`,
 * le sue card si chiudono, una riga «Sembra fatta» si cancella (un'uscita che
 * nessuna persona ha deciso) e la sua mail, se non ha già un esito, porta lo
 * stesso segno (ritrovabile dalla posta). `--dry` annulla la transazione.
 * Idempotente: una proposta già chiusa risponde `not_open`. Solo id nell'uscita.
 */

export interface CloseChooseArgs {
  proposalIds: string[];
  dry: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseCloseChooseArgs(argv: readonly string[]): CloseChooseArgs {
  const out: CloseChooseArgs = { proposalIds: [], dry: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "--dry") out.dry = true;
    else if (raw === "--proposal" || raw.startsWith("--proposal=")) {
      const value = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : argv[++i];
      if (!value || !UUID.test(value)) throw new Error("--proposal vuole l'id (uuid) di una proposta");
      out.proposalIds.push(value);
    } else throw new Error(`argomento sconosciuto: ${raw}`);
  }
  if (out.proposalIds.length === 0) throw new Error("uso: close-choose-without-work.js --proposal <id> [--proposal <id>…] [--dry]");
  return out;
}

/** L'esito che segna una «Quale progetto?» senza lavoro chiusa dalla pulizia, sulla proposta e sulla sua mail. */
export const NO_WORK_CLEANUP = { type: "no_work", by: "cleanup" } as const;

class DryRollback extends Error {}

/** Ritorna quante proposte NON si sono potute chiudere (0 = tutto bene). */
export async function runCloseChooseWithoutWork(db: Db, args: CloseChooseArgs, out: (line: string) => void): Promise<number> {
  let failures = 0;
  for (const proposalId of args.proposalIds) {
    let line = "";
    try {
      await db.transaction(async (tx) => {
        const [p] = await tx
          .select({ id: emailProposals.id, status: emailProposals.status, classification: emailProposals.classification, proposalNotificationId: emailProposals.proposalNotificationId, emailMessageId: emailProposals.emailMessageId })
          .from(emailProposals)
          .where(eq(emailProposals.id, proposalId))
          .for("update");
        const stored = (p?.classification ?? {}) as { choose?: unknown; actions?: unknown[] };
        const refused = !p ? "not_found" : !["classified", "proposed"].includes(p.status) ? "not_open" : !stored.choose ? "not_choose" : (stored.actions ?? []).length > 0 ? "has_actions" : null;
        if (refused) {
          line = `${proposalId}: NON chiusa (${refused})`;
          throw new DryRollback();
        }
        await tx.update(emailProposals).set({ status: "ignored", outcome: { ...NO_WORK_CLEANUP }, updatedAt: sql`now()` }).where(eq(emailProposals.id, proposalId));
        const cards = await closeProposalCards(tx, { id: p!.id, proposalNotificationId: p!.proposalNotificationId }, sql`now()`);
        await settleProposalSuggestion(tx, { proposalId, state: "removed", actorId: null });
        await tx
          .update(emailMessages)
          .set({ status: "ignored", outcome: { ...NO_WORK_CLEANUP } })
          .where(and(eq(emailMessages.id, p!.emailMessageId), isNull(emailMessages.outcome), inArray(emailMessages.status, ["classified", "proposed"])));
        line = `${proposalId}: ${args.dry ? "(dry) chiuderebbe" : "chiusa"} come senza lavoro; card chiuse: ${cards.length}`;
        if (args.dry) throw new DryRollback();
      });
    } catch (err) {
      if (!(err instanceof DryRollback)) line = `${proposalId}: errore (${err instanceof Error ? err.name : "errore"})`;
    }
    if (!line.includes(": chiusa") && !line.includes("(dry)")) failures += 1;
    out(line);
  }
  return failures;
}

async function main(): Promise<void> {
  const args = parseCloseChooseArgs(process.argv.slice(2));
  const config = loadWorkerConfig();
  const { db, client } = createDb(config.databaseUrl, { poolMax: 2 });
  try {
    const failures = await runCloseChooseWithoutWork(db, args, (line) => console.log(line));
    if (failures > 0) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

// Solo da linea di comando: importato (nei test) non parte.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
