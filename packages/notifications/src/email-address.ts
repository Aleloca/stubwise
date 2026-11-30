/**
 * GLI INDIRIZZI DELLA POSTA — logica PURA, condivisa fra server e worker.
 *
 * Era il modulo del routing della posta verso un progetto (Fase 6): regole
 * `project_email_routes`, cancello d'ammissione `admit`. Dal 29 nov 2026 la
 * classificazione nuova è l'unica (scelte B e D del maintainer): niente più
 * regole né cancello, il progetto lo sceglie il modello fra i candidati dei
 * destinatari. Restano i due helper sugli indirizzi, che usano tutti.
 *
 * Nessuna dipendenza da DB o rete: si testa con oggetti in memoria.
 */

/**
 * Un indirizzo email normalizzato: estratto dalle parentesi angolari se
 * l'header porta anche il nome visualizzato, senza spazi ai bordi, minuscolo.
 * Stringa vuota se non c'è nulla di utile.
 */
export function normalizeAddress(raw: string | null | undefined): string {
  if (!raw) return "";
  const angled = /<([^<>]*)>/.exec(raw);
  const address = (angled?.[1] ?? raw).trim().toLowerCase();
  return address;
}

/**
 * Spezza un header `To`/`Cc` nei suoi indirizzi normalizzati, senza doppioni.
 *
 * Le virgole dentro un nome fra virgolette (`"Rossi, Mario" <m@acme.com>`) NON
 * sono separatori: è il caso che rompe lo `split(",")` ingenuo, ed è il motivo
 * per cui questa funzione esiste invece di stare inline nel poller.
 */
export function parseAddressList(header: string | null | undefined): string[] {
  if (!header) return [];
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let inAngles = false;
  for (const char of header) {
    if (char === '"' && !inAngles) {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === "<" && !inQuotes) inAngles = true;
    else if (char === ">" && !inQuotes) inAngles = false;
    if (char === "," && !inQuotes && !inAngles) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);

  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const part of parts) {
    const address = normalizeAddress(part);
    if (!address || seen.has(address)) continue;
    seen.add(address);
    addresses.push(address);
  }
  return addresses;
}
