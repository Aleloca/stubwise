/**
 * Il tetto di chiamate per chiave API (fetta 1 di «API pubbliche», 7 dic
 * 2026): una finestra FISSA di 60 secondi per chiave, in memoria. Il server è
 * un processo solo, la stessa premessa di `@fastify/rate-limit` in `app.ts`;
 * con più repliche il tetto varrebbe per replica (limite accettato, registro
 * dei rimandi). Il conteggio è sincrono: due richieste in parallelo sul
 * confine non passano entrambe.
 */
const WINDOW_MS = 60_000;

const windows = new Map<string, { start: number; count: number }>();

export function takeApiKeyRequest(
  keyId: string,
  limitPerMinute: number,
  now: number = Date.now(),
): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const current = windows.get(keyId);
  if (!current || now - current.start >= WINDOW_MS) {
    windows.set(keyId, { start: now, count: 1 });
    return { ok: true };
  }
  if (current.count < limitPerMinute) {
    current.count += 1;
    return { ok: true };
  }
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((current.start + WINDOW_MS - now) / 1000)) };
}

/** Solo test: azzera tutte le finestre. */
export function resetApiKeyRateLimits(): void {
  windows.clear();
}
