import { AsyncLocalStorage } from "node:async_hooks";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6; piano
 * `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`, «Il meccanismo
 * dell'intersezione»; `docs/invariants/oauth.md`).
 *
 * Una richiesta col token di un'app esterna agisce come la persona, ma SOLO
 * nei progetti ammessi dall'app e consentiti dalla persona. Il limite si
 * applica alla FONTE: i quattro helper di `member-permissions.ts`
 * (`projectAccessSql`, `projectAccessPermissionsSql`, `projectAccessRowCounts`,
 * `userIsFullAdmin`), da cui risale ogni lettura di visibilità e permessi,
 * leggono lo scope di questa richiesta e restringono le righe della SOLA
 * persona che agisce (i calcoli su altre persone restano invariati).
 *
 * - Lo store si apre con `run` (l'hook `onRequest` del server), MAI con
 *   `enterWith`: dentro un hook di Fastify il contesto di `enterWith` può non
 *   arrivare all'handler. L'autenticazione RIEMPIE lo store già aperto.
 * - Lo scope si legge PIGRAMENTE, quando Drizzle costruisce la query (un
 *   `SQLWrapper`: `getSQL()` gira all'esecuzione), quindi vale anche per un
 *   pezzo di SQL costruito fuori dalla richiesta, come la costante
 *   `projectAccessRowCounts`. Nessuna query preparata (`.prepare()`) usa gli
 *   helper: fisserebbe lo scope una volta sola.
 * - Il worker non apre mai lo store, ed è voluto: lavora per persone e
 *   automazioni, non per il token di un'app.
 * - Fail-closed: se il contesto si perde, gli helper non sanno di dover
 *   restringere; lo controlla `assertOAuthScope` di `apps/server/src/auth/access.ts`.
 */
export interface OAuthScope {
  /** La persona che agisce col token. */
  readonly actorId: string;
  readonly appId: string;
  /** `progetti dell'app ∩ progetti consentiti`, già calcolato all'autenticazione. */
  readonly projectIds: readonly string[];
}

interface OAuthScopeStore {
  scope: OAuthScope | null;
}

const storage = new AsyncLocalStorage<OAuthScopeStore>();

/** Apre lo store di una richiesta (vuoto). Solo `run`: vedi il docblock del modulo. */
export function runWithOAuthScopeStore<T>(fn: () => T): T {
  return storage.run({ scope: null }, fn);
}

/** `fn` dentro uno store con questo scope: per i test, e per chi lavora fuori da Fastify. */
export function runWithOAuthScope<T>(scope: OAuthScope | null, fn: () => T): T {
  return storage.run({ scope }, fn);
}

/**
 * Riempie lo store GIÀ APERTO della richiesta (dopo l'autenticazione). Senza
 * uno store aperto non fa nulla e restituisce `false`: chi chiama lo tratta
 * come un contesto perso (fail-closed).
 */
export function setOAuthScope(scope: OAuthScope): boolean {
  const store = storage.getStore();
  if (!store) return false;
  store.scope = scope;
  return true;
}

/** Lo scope della richiesta in corso, se c'è. */
export function currentOAuthScope(): OAuthScope | null {
  return storage.getStore()?.scope ?? null;
}

/**
 * Esegue `fn` FUORI dallo store della richiesta: un singleton pigro nato
 * dentro una richiesta col token (un hub, una coda) non deve portare lo scope
 * di quella richiesta nelle query future.
 */
export function runOutsideOAuthScope<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** Un pezzo di SQL che si decide QUANDO la query si costruisce, non quando si scrive. */
export function lazySql(build: (scope: OAuthScope | null) => SQL): SQLWrapper {
  // Drizzle lo mette fra parentesi da sé: il pezzo resta un'espressione chiusa.
  return { getSQL: () => build(currentOAuthScope()) };
}

/** `column` (un uuid) è fra i progetti dello scope: `false` se lo scope è vuoto. */
export function inScopeProjects(column: SQL, scope: OAuthScope): SQL {
  if (scope.projectIds.length === 0) return sql`false`;
  return sql`${column} in (${sql.join(
    scope.projectIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}
