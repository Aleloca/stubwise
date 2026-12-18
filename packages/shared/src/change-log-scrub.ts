/**
 * La maschera dei dati del registro delle modifiche, in UN posto (revisione del
 * lotto 5 della parità MCP, I1; spostata qui dalla fetta 5 dello sviluppo
 * prodotti perché la usano DUE scrittori: `recordChange` del server e
 * `recordFolderCreatedByAutomation` del worker). Il valore di una chiave
 * dall'aria segreta diventa «[nascosto]», e le credenziali dentro un URL
 * (`user:pass@`) diventano `user:***@`. Si MASCHERA, non si lancia.
 */

const CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]*):([^\s/@]+)@/gi;

/** La maschera della password. Un target che la contiene è una lettura rimandata indietro, mai una password vera. */
export const MASKED_PASSWORD = "***";

/** `https://user:pass@host/…` → `https://user:***@host/…`; il resto invariato. */
export function maskUrlCredentials(text: string): string {
  return text.replace(CREDENTIALS, (_m, scheme: string, user: string) => `${scheme}${user}:${MASKED_PASSWORD}@`);
}

/** Il valore di un campo dall'aria segreta, come entra nel registro. */
export const HIDDEN_IN_LOG = "[nascosto]";

/**
 * Le eccezioni DICHIARATE, che non sono segreti: le ultime 4 cifre di una
 * chiave, e l'id della chiave d'accesso S3. Una nuova eccezione si aggiunge
 * qui, mai aggirando il test.
 */
export const CHANGE_LOG_ALLOWED_KEY_NAMES: ReadonlySet<string> = new Set(["keyLast4", "accessKeyId"]);

const isSecretLogKey = (key: string) => !CHANGE_LOG_ALLOWED_KEY_NAMES.has(key) && /secret|token|password|key|dsn/i.test(key);

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return maskUrlCredentials(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, isSecretLogKey(k) && v !== null && v !== "" ? HIDDEN_IN_LOG : scrubValue(v)]));
  }
  return value;
}

/** Il `data` di una voce, con prima, dopo e `params` mascherati. */
export function scrubChangeLogData<T extends { before?: string | null; after?: string | null; params?: unknown }>(data: T): T {
  const json = (text: string | null | undefined): string | null | undefined => {
    if (typeof text !== "string") return text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return maskUrlCredentials(text);
    }
    return JSON.stringify(scrubValue(parsed));
  };
  return {
    ...data,
    ...(data.before !== undefined ? { before: json(data.before) } : {}),
    ...(data.after !== undefined ? { after: json(data.after) } : {}),
    ...(data.params !== undefined ? { params: scrubValue(data.params) } : {}),
  };
}
