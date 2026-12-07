import type { Db } from "@stubwise/db";
import { deliverDueOnce } from "./deliver.js";
import { fanOutDataEvents } from "./fanout.js";

/**
 * Il poller dei webhook delle chiavi API (fetta 3 di «API pubbliche»): un giro
 * è lo smistamento degli eventi, poi la consegna, ognuno nel suo try/catch.
 * Lo schema dei poller esistenti: `0` = spento, una guardia contro i giri
 * sovrapposti, timer `unref`, stop sull'abort. Non tiene lavoro lungo: un
 * riavvio rifà al più una POST già partita, e chi riceve deduplica su `id`.
 */
export interface StartKeyWebhooksPollerOptions {
  db: Db;
  encryptionKey: Buffer;
  /** Il server da cui si chiede la resa (`WEBHOOK_SERVER_URL`). */
  serverUrl: string;
  intervalSeconds: number;
  signal: AbortSignal;
  log?: (msg: string) => void;
}

export function startKeyWebhooksPoller(opts: StartKeyWebhooksPollerOptions): () => void {
  if (opts.intervalSeconds <= 0) return () => {};
  const log = opts.log ?? ((msg: string) => console.error(`[stubwise-worker] ${msg}`));
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      try {
        await fanOutDataEvents({ db: opts.db, log });
      } catch (err) {
        log(`[key-webhooks] smistamento fallito: ${(err as Error).message}`);
      }
      try {
        await deliverDueOnce({ db: opts.db, encryptionKey: opts.encryptionKey, serverUrl: opts.serverUrl, log });
      } catch (err) {
        log(`[key-webhooks] consegna fallita: ${(err as Error).message}`);
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalSeconds * 1000);
  if (typeof timer.unref === "function") timer.unref();
  const stop = (): void => clearInterval(timer);
  opts.signal.addEventListener("abort", stop, { once: true });
  return stop;
}
