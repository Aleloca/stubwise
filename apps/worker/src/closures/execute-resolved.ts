import { pathToFileURL } from "node:url";
import { createDb, executeResolvedProposal, type Db } from "@stubwise/db";
import { mailProposalCloseExecutor } from "@stubwise/notifications";
import { loadWorkerConfig } from "../config.js";
import { getContentLanguage } from "../settings.js";

/**
 * RECUPERO delle proposte della posta chiuse da sole PRIMA del 3 dic 2026
 * (`ignored` + `resolved_by_message`): fa loro lo stesso trattamento di una
 * chiusura di oggi — le azioni girano come «Già fatta», senza persona, e ciò
 * che nasce chiuso ha la sua riga `closures` con «Riapri» (decisione del
 * maintainer, `executeResolvedProposal` di `@stubwise/db`).
 *
 * A mano, una proposta per volta (o più `--proposal`), ognuna nella SUA
 * transazione:
 *   docker compose exec worker node dist/closures/execute-resolved.js --proposal <id> [--dry]
 * Idempotente: una proposta già eseguita stampa «già eseguita» e non scrive.
 * `--dry` fa tutto in una transazione che poi annulla: dice cosa nascerebbe e
 * quali patch e commenti applicherebbe.
 * Un `update_ticket` su una task che qualcuno ha toccato DOPO la proposta si
 * salta (lo stampa fra le «saltate»): una patch vecchia di giorni non
 * sovrascrive una modifica fatta a mano (revisione della #186).
 * L'uscita porta solo id, codici e codici di motivo.
 */

export interface ExecuteResolvedArgs {
  proposalIds: string[];
  dry: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseExecuteResolvedArgs(argv: readonly string[]): ExecuteResolvedArgs {
  const out: ExecuteResolvedArgs = { proposalIds: [], dry: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "--dry") out.dry = true;
    else if (raw === "--proposal" || raw.startsWith("--proposal=")) {
      const value = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : argv[++i];
      if (!value || !UUID.test(value)) throw new Error("--proposal vuole l'id (uuid) di una proposta");
      out.proposalIds.push(value);
    } else throw new Error(`argomento sconosciuto: ${raw}`);
  }
  if (out.proposalIds.length === 0) throw new Error("uso: execute-resolved.js --proposal <id> [--proposal <id>…] [--dry]");
  return out;
}

class DryRollback extends Error {}

/** Esegue il recupero; ritorna quante proposte sono andate male (0 = tutto bene, anche se già eseguite). */
export async function runExecuteResolved(db: Db, args: ExecuteResolvedArgs, out: (line: string) => void): Promise<number> {
  const executeProposal = mailProposalCloseExecutor(await getContentLanguage(db), { skipUpdatesTouchedSinceProposal: true });
  let failures = 0;
  for (const proposalId of args.proposalIds) {
    let line = "";
    try {
      await db.transaction(async (tx) => {
        const res = await executeResolvedProposal(tx, { proposalId, executeProposal });
        if (!res.ok) line = `${proposalId}: NON eseguita (${res.error})`;
        else if (res.already) line = `${proposalId}: già eseguita, niente da fare`;
        else {
          const list = (rows: readonly { kind: string; id: string; code: string | null }[]) => rows.map((r) => `${r.kind}${r.code ? ` ${r.code}` : ""} ${r.id}`).join(", ");
          const skipped = res.skipped.length > 0 ? `; saltate (task toccata dopo la proposta): ${list(res.skipped)}` : "";
          line = `${proposalId}: ${args.dry ? "(dry) eseguirebbe" : "eseguita"}: ${list(res.results)}; voci nate chiuse: ${res.bornClosed}${skipped}`;
        }
        if (args.dry || !res.ok) throw new DryRollback();
      });
    } catch (err) {
      if (!(err instanceof DryRollback)) {
        line = `${proposalId}: errore (${err instanceof Error ? err.name : "errore"})`;
      }
    }
    if (!line.includes(": eseguita") && !line.includes("già eseguita") && !line.includes("(dry)")) failures += 1;
    out(line);
  }
  return failures;
}

async function main(): Promise<void> {
  const args = parseExecuteResolvedArgs(process.argv.slice(2));
  const config = loadWorkerConfig();
  const { db, client } = createDb(config.databaseUrl, { poolMax: 2 });
  try {
    const failures = await runExecuteResolved(db, args, (line) => console.log(line));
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
