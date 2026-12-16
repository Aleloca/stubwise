/**
 * I ruoli di un'azienda del progetto (Sviluppo prodotti, fetta 3, 15 dic 2026; piano
 * `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`, D1): cliente, fornitore,
 * partner. Un'azienda ne ha almeno uno, senza doppioni, salvati in ORDINE
 * CANONICO (questo): due scritture con lo stesso insieme danno la stessa riga,
 * e il «primo ruolo» che decide la cartella nel Drive è il primo di
 * quest'ordine (D3). Modulo foglia: lo leggono schemi, server e finto.
 */
export const PROJECT_COMPANY_ROLES = ["client", "supplier", "partner"] as const;
export type ProjectCompanyRole = (typeof PROJECT_COMPANY_ROLES)[number];

/** I ruoli in ordine canonico e senza doppioni; null se l'insieme è vuoto o ha un ruolo ignoto. */
export function canonicalCompanyRoles(roles: readonly string[]): ProjectCompanyRole[] | null {
  if (roles.some((r) => !(PROJECT_COMPANY_ROLES as readonly string[]).includes(r))) return null;
  const out = PROJECT_COMPANY_ROLES.filter((r) => roles.includes(r));
  return out.length > 0 ? out : null;
}

/** La cartella radice del Drive per ogni ruolo (D3): l'azienda nasce sotto quella del suo primo ruolo. */
export const COMPANY_ROLE_FOLDER_NAMES: Record<ProjectCompanyRole, string> = {
  client: "Clienti",
  supplier: "Fornitori",
  partner: "Partner",
};
