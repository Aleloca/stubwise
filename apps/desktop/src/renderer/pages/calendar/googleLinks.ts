// Dove la build app apre il Calendario fuori da Stubwise (1° dic 2026): nel
// prototipo «Join», «Open in Google Calendar» e il luogo restano in Stubwise
// con un avviso; nella build app si aprono davvero, sugli indirizzi che i dati
// hanno (il link di Meet, quello dell'evento) o su quelli pubblici di Google.

/** Google Calendar, senza un evento (i giorni fuori dalla finestra di Stubwise). */
export const CALENDAR_HOME = "https://calendar.google.com/calendar/";

/** Un luogo su Google Maps (la ricerca pubblica: l'indirizzo come lo scrive l'evento). */
export const mapsUrl = (location: string): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
