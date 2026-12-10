import type { TFunction } from "i18next";
import { DISPLAY_TIME_ZONE, now } from "../data/dates";
import type { AppNotification } from "../data/types";

export type SnoozeOption = "hour" | "tomorrow" | "days3";

export const SNOOZE_OPTIONS: SnoozeOption[] = ["hour", "tomorrow", "days3"];

/**
 * Fino a quando rimandare: 1 h da adesso (`now()`), domani alle 09:00, fra tre
 * giorni alle 09:00. Le 9 sono quelle di chi guarda (`DISPLAY_TIME_ZONE`: UTC
 * nel prototipo, locale nell'app vera), e «domani» è il suo domani. L'app vera
 * manda questo istante al server (`snoozeTargetSchema`); «un'ora» viaggia come
 * durata, misurata dall'orologio del server.
 */
export function snoozeTarget(option: SnoozeOption): string {
  if (option === "hour") {
    return new Date(Date.parse(now()) + 3_600_000).toISOString().replace(".000Z", "Z");
  }
  return wallClockInstant(shiftDay(displayToday(), option === "tomorrow" ? 1 : 3), 9);
}

/** I minuti fra l'ora del muro in `DISPLAY_TIME_ZONE` e UTC, all'istante `ms`. */
function zoneOffsetMinutes(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DISPLAY_TIME_ZONE,
  }).formatToParts(new Date(ms));
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"));
  return Math.round((wall - Math.floor(ms / 60_000) * 60_000) / 60_000);
}

/**
 * L'istante (ISO, UTC) in cui il muro di chi guarda segna `hour`:00 del giorno
 * `day`. Lo scarto del fuso è quello di quell'istante, non di oggi (il 25
 * ottobre Roma passa da +2 a +1). Due passi: il primo legge lo scarto all'ora
 * del muro presa come UTC, che a ovest di UTC cade nella notte locale, PRIMA
 * del cambio d'ora (le 09:00Z dell'8 marzo sono l'01:00 di Los Angeles, ancora
 * PST); il secondo lo rilegge all'istante così stimato, che sta già dalla
 * parte giusta del cambio (review della #206).
 */
function wallClockInstant(day: string, hour: number): string {
  const wall = Date.parse(`${day}T00:00:00Z`) + hour * 3_600_000;
  const guess = wall - zoneOffsetMinutes(wall) * 60_000;
  return new Date(wall - zoneOffsetMinutes(guess) * 60_000).toISOString().replace(".000Z", "Z");
}

export type Tab = "new" | "snoozed" | "archived";

export function isSnoozed(n: AppNotification): boolean {
  return n.snoozedUntil !== null && n.snoozedUntil > now();
}

export function tabOf(n: AppNotification): Tab {
  if (n.archived) return "archived";
  return isSnoozed(n) ? "snoozed" : "new";
}

/** Le non lette che stanno davvero «in arrivo»: né archiviate né rimandate. */
export function unreadCount(list: AppNotification[]): number {
  return list.filter((n) => !n.read && tabOf(n) === "new").length;
}

/**
 * Il giorno (YYYY-MM-DD) di un istante nel fuso di chi guarda
 * (`DISPLAY_TIME_ZONE`: UTC nel prototipo, locale nell'app vera). Un giorno
 * senza ora è già una data: torna com'è. È la chiave dei gruppi per giorno,
 * di «oggi»/«ieri» accanto a un'ora, e di «stesso giorno»: se l'ora si legge
 * nel fuso di chi guarda, anche il giorno.
 */
export function displayDay(iso: string): string {
  if (iso.length === 10) return iso;
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}

/** «Oggi» per chi guarda: il giorno di `now()` nel suo fuso (nel prototipo è `TODAY`). */
export function displayToday(): string {
  return displayDay(now());
}

/** I giorni fra due date (YYYY-MM-DD): `to − from`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** La data (YYYY-MM-DD) a `n` giorni da `day`. */
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** «16:02»: l'ora di un istante nel fuso di chi guarda. */
export function displayClock(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}

/**
 * «2h ago», «Yesterday», «3d ago», poi la data: tutto relativo a `now()`,
 * l'unico «adesso» del prototipo, lo stesso con cui il livello dati scrive i
 * tempi (orologio unico: `data/architecture.clock.test.ts`).
 */
export function relativeTime(iso: string, t: TFunction, language: string): string {
  const reference = now();
  const minutes = Math.floor((Date.parse(reference) - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t("notifications.time.now");
  if (minutes < 60) return t("notifications.time.minutes", { n: minutes });
  // «Yesterday» è il giorno prima PER CHI GUARDA, non in UTC.
  const days = daysBetween(displayDay(iso), displayDay(reference));
  if (days < 1) return t("notifications.time.hours", { n: Math.floor(minutes / 60) });
  if (days === 1) return t("notifications.time.yesterday");
  if (days < 7) return t("notifications.time.days", { n: days });
  return formatDate(iso, language);
}

/**
 * «Oct 22». Un istante si mostra nel fuso di chi guarda (`DISPLAY_TIME_ZONE`:
 * UTC nel prototipo, locale nell'app vera); un giorno senza ora (YYYY-MM-DD)
 * è una data, e si legge in UTC: altrove scivolerebbe al giorno prima.
 * ⚠️ La data si riconosce dalla LUNGHEZZA (10 caratteri): una mezzanotte
 * scritta come istante (`2026-10-20T00:00:00Z`) è un istante, e in un fuso
 * negativo si legge «Oct 19». Per un giorno passate il giorno, non
 * `${day}T00:00:00Z` (`time.test.ts` lo fissa).
 */
export function formatDate(iso: string, language: string): string {
  const dateOnly = iso.length === 10;
  return new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    timeZone: dateOnly ? "UTC" : DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}

/** «Oct 22, 17:04»: un istante, nel fuso di chi guarda (`DISPLAY_TIME_ZONE`). */
export function formatDateTime(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(iso));
}
