import { oauthApps } from "@stubwise/db";
import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * «via <app>» (sviluppo prodotti, fetta 6, D1): la scrittura l'ha fatta una
 * persona DA un'app esterna. La colonna `via_oauth_app_id` porta l'id; il
 * NOME si deriva A LETTURA (una sottoquery correlata, nessun join da
 * ricordare), così una rinomina vale anche per le righe vecchie e le app non
 * si eliminano mai.
 */
export function viaAppNameSql(column: AnyColumn | SQL): SQL<string | null> {
  return sql<string | null>`(select oa_via.name from ${oauthApps} oa_via where oa_via.id = ${column})`;
}

/** `viaApp` di una riga: solo se l'ha scritta una PERSONA (una riga di sistema nella stessa transazione no). */
export function viaAppOf(id: string | null, name: string | null, byPerson: boolean): { id: string; name: string } | null {
  return byPerson && id !== null && name !== null ? { id, name } : null;
}
