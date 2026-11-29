/**
 * Validità di un link di reset della password: 24 ore. Più corta dei 7 giorni
 * di un invito perché il link vale un account GIÀ esistente, con i suoi dati.
 * Sta qui perché la usano il server (la scadenza del token) e l'app (la frase
 * della pagina del link scaduto): due numeri scritti in due posti divergono.
 */
export const PASSWORD_RESET_TTL_MS = 24 * 60 * 60 * 1000;

/** La stessa validità in ore, per le frasi. */
export const PASSWORD_RESET_TTL_HOURS = PASSWORD_RESET_TTL_MS / (60 * 60 * 1000);
