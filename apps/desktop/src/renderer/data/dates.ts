// L'«oggi» fisso del prototipo per le superfici, che non leggono il seed.
export { TODAY, daysFromToday, displayToday, isoWeek, subscribeClock, today } from "@backend/clock";

/** Il fuso in cui si mostra un istante: UTC nel prototipo, locale nell'app vera. */
export { DISPLAY_TIME_ZONE } from "@backend/clock";

/** L'orologio fisso del prototipo (`now()` del livello dati): «Aggiornato N min fa». */
export { now } from "@backend/runtime";
