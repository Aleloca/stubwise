import { addDaysIso } from "../clockMath";

export { isoWeek } from "../clockMath";

/** "Oggi" fisso del prototipo: i dati e i test non dipendono dall'orologio. */
export const TODAY = "2026-10-23";

/**
 * L'«adesso» da cui parte l'orologio del prototipo: mezzogiorno di `TODAY`.
 * È l'unico (orologio unico): `now()` dello store parte da qui, e i tempi
 * del seme che dicono un'età si scrivono all'indietro da qui, mai dopo.
 */
export const CLOCK_START = `${TODAY}T12:00:00Z`;

/** Data ISO (YYYY-MM-DD) a `days` giorni da `TODAY` (negativi = passato). */
export function daysFromToday(days: number): string {
  return addDaysIso(TODAY, days);
}

/**
 * Il fuso in cui il renderer MOSTRA un istante (data e ora): nel prototipo
 * UTC, come il seme, così le superfici e i test restano deterministici.
 * Nella build «app» è `undefined`, cioè il fuso locale di chi guarda
 * (`backend/real/clock.ts`). Le date «tutto il giorno» e i giorni senza ora
 * (YYYY-MM-DD) restano in UTC dappertutto: sono date, non istanti.
 */
export const DISPLAY_TIME_ZONE: string | undefined = "UTC";

/** «Oggi» di chi guarda: nel prototipo, UTC, è `TODAY`. */
export function displayToday(): string {
  return TODAY;
}

/** «Oggi» come funzione, con la firma dell'orologio della build app. */
export function today(): string {
  return TODAY;
}

/** Nel prototipo «oggi» non cambia mai: nessuno da avvisare. */
export function subscribeClock(listener: () => void): () => void {
  void listener;
  return () => {};
}
