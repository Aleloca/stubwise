import { DISPLAY_TIME_ZONE, now, TODAY } from "../../data/dates";
import { displayDay, displayToday, formatDate, shiftDay } from "../../notifications/time";

// Date e ore della Posta: «10:42» oggi, «Oct 22» quest'anno, «Oct 22, 2025»
// prima. Un istante si legge nel fuso di chi guarda (`DISPLAY_TIME_ZONE`: UTC
// nel prototipo, come il seme; locale nell'app vera), e «oggi» è il suo giorno
// (`displayToday`). Le date senza ora (scadenze) restano in UTC.

const fmt = (language: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(language, { timeZone: DISPLAY_TIME_ZONE, ...options });

/** L'ora o la data di una conversazione o di un messaggio. */
export function whenLabel(iso: string, language: string): string {
  const today = displayToday();
  const day = displayDay(iso);
  if (day === today) {
    return fmt(language, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
  }
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return fmt(language, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(new Date(iso));
}

/** Un giorno vicino in parole: «Today», «Yesterday», altrimenti come `whenLabel`. */
export function relativeDay(iso: string, language: string, words: { today: string; yesterday: string }): string {
  const day = displayDay(iso);
  const today = displayToday();
  if (day === today) return words.today;
  if (day === shiftDay(today, -1)) return words.yesterday;
  return whenLabel(iso, language);
}

/** «10:42» (un esito di oggi) o «Oct 22, 10:42». */
export function whenWithTime(iso: string, language: string): string {
  const time = fmt(language, { hour: "2-digit", minute: "2-digit", hour12: false }).format(
    new Date(iso),
  );
  return displayDay(iso) === displayToday() ? time : `${whenLabel(iso, language)}, ${time}`;
}

/** «Oct 29»: un giorno (YYYY-MM-DD, in UTC) o il giorno di un istante per chi guarda. */
export const dayLabel = (date: string, language: string): string => formatDate(date, language);

/** Una scadenza rispetto a oggi: futura, oggi o passata. */
export function dueState(date: string): "future" | "today" | "overdue" {
  const day = date.slice(0, 10);
  return day === TODAY ? "today" : day < TODAY ? "overdue" : "future";
}

/** Da quanti minuti interi è stata allineata una casella. */
export const minutesSince = (iso: string): number =>
  Math.max(0, Math.floor((Date.parse(now()) - Date.parse(iso)) / 60_000));
