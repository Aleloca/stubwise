// Le date relative di «crea task» e «aggiorna task» (Sviluppo prodotti, fetta 4.1, D5): un'ancora
// più giorni di CALENDARIO (P2, decisione del maintainer). Le date delle task
// sono giorni (`date`), quella di un traguardo è un istante (`timestamp`): un
// istante vale il suo giorno a Europe/Rome, la stessa regola della settimana
// pianificata (`WEEK_TIME_ZONE`). Puro: lo usano il prototipo, la prova e il
// worker, e sbagliano tutti allo stesso modo o nessuno.

/**
 * Il fuso dei giorni: quello della settimana pianificata (`WEEK_TIME_ZONE` di
 * `tasks/weeks.ts`; il motore non importa da fuori dal suo modulo, e un test
 * tiene uguali i due).
 */
export const AUTOMATION_DAY_TIME_ZONE = "Europe/Rome";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;

const romeDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: AUTOMATION_DAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Il giorno (`YYYY-MM-DD`) di un valore: un giorno com'è, un istante a Roma; altrimenti null. */
export function dayOf(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const v = value.trim();
  if (DAY_RE.test(v)) return Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? null : v;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : romeDay.format(new Date(ms));
}

/** Il giorno dell'ancora più `days` giorni di calendario; null se l'ancora non è una data. */
export function ruleDate(anchor: unknown, days: number): string | null {
  const day = dayOf(anchor);
  if (day === null || !Number.isInteger(days)) return null;
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}
