/**
 * I contatti di un cliente di progetto (fetta 2 di clienti e cartelle del
 * Drive, 4 dic 2026; invariante `docs/invariants/project-clients.md`):
 * normalizzati in UN posto, letto dal server e dal livello finto del desktop.
 * Sono anagrafica: oggi nessun codice li usa; in futuro potranno servire a
 * riconoscere la posta, ed è per questo che un dominio PUBBLICO si rifiuta:
 * attribuirebbe a quel cliente la posta di chiunque. Un'email su un dominio
 * pubblico invece è ammessa: è una persona sola.
 */

export const CLIENT_CONTACT_KINDS = ["email", "domain"] as const;
export type ClientContactKind = (typeof CLIENT_CONTACT_KINDS)[number];

/** I provider di posta pubblici (elenco CHIUSO, deciso nel piano). */
export const PUBLIC_EMAIL_DOMAINS: readonly string[] = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.it",
  "live.com",
  "live.it",
  "msn.com",
  "yahoo.com",
  "yahoo.it",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "libero.it",
  "virgilio.it",
  "alice.it",
  "tin.it",
  "tiscali.it",
  "fastwebnet.it",
  "email.it",
  "inwind.it",
  "aruba.it",
  "pec.it",
];
const PUBLIC = new Set(PUBLIC_EMAIL_DOMAINS);

/** Un nome di dominio: etichette di lettere, cifre e trattini, almeno due, separate da un punto. */
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** La parte locale di un'email: niente spazi né «@». */
const LOCAL_RE = /^[^\s@]{1,64}$/;

export type NormalizedClientContact = { ok: true; value: string } | { ok: false; error: "invalid" | "public_domain" };

export function normalizeClientContact(kind: ClientContactKind, raw: string): NormalizedClientContact {
  const value = raw.trim().toLowerCase();
  if (kind === "domain") {
    const domain = value.startsWith("@") ? value.slice(1) : value;
    if (!DOMAIN_RE.test(domain)) return { ok: false, error: "invalid" };
    if (PUBLIC.has(domain)) return { ok: false, error: "public_domain" };
    return { ok: true, value: domain };
  }
  const at = value.indexOf("@");
  if (at < 0 || at !== value.lastIndexOf("@")) return { ok: false, error: "invalid" };
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!LOCAL_RE.test(local) || !DOMAIN_RE.test(domain)) return { ok: false, error: "invalid" };
  return { ok: true, value };
}
