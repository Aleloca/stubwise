import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";

/**
 * Le DEPRECAZIONI dell'API pubblica (fetta 2 di «API pubbliche», 7 dic 2026;
 * invariante `docs/invariants/public-api.md`). Si rompe solo ciò che era
 * deprecato con un `x-sunset` passato, e un sunset si fissa almeno 3 mesi dopo
 * `since`. Una rotta deprecata (o con un campo deprecato) risponde con gli
 * header `Deprecation` (RFC 9745) e `Sunset` (RFC 8594).
 */

export interface DeprecationDates {
  /** `YYYY-MM-DD`. */
  since: string;
  /** `YYYY-MM-DD`: dopo, la cosa può sparire. */
  sunset: string;
}

export interface RouteDeprecation extends DeprecationDates {
  /** `route`: l'operazione intera; `fields`: un campo o un valore che la rotta porta. */
  scope: "route" | "fields";
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** La rotta (o un campo che porta) è deprecata: gli header e, con `route`, il marcatore della spec. */
    deprecation?: RouteDeprecation;
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(date: string): Date {
  if (!DATE.test(date)) throw new Error(`deprecation: ${date} is not a YYYY-MM-DD date`);
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`deprecation: ${date} is not a YYYY-MM-DD date`);
  return d;
}

/** `date` più `months` mesi, in UTC; un giorno che non esiste si ferma all'ultimo del mese (30 nov + 3 → 28 feb). */
export function addMonthsUtc(date: string, months: number): string {
  const d = parseDate(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10);
}

/** Una deprecazione di rotta valida: date `YYYY-MM-DD` e sunset almeno 3 mesi dopo `since`. */
export function routeDeprecation(d: RouteDeprecation): RouteDeprecation {
  parseDate(d.since);
  parseDate(d.sunset);
  if (d.sunset < addMonthsUtc(d.since, 3)) throw new Error(`deprecation: sunset ${d.sunset} is less than 3 months after ${d.since}`);
  return d;
}

const markers = (d: DeprecationDates) => ({ "x-deprecated-since": d.since, "x-sunset": d.sunset });

/** Un campo deprecato: `deprecated`, `x-deprecated-since`, `x-sunset`. */
export function deprecatedField<T extends z.ZodType>(schema: T, d: DeprecationDates): T {
  return schema.meta({ deprecated: true, ...markers(d) }) as T;
}

/** Valori di un enum deprecati: `x-deprecated-values: { "<valore>": { since, sunset } }`. */
export function deprecatedEnumValues<T extends z.ZodType>(schema: T, values: Record<string, DeprecationDates>): T {
  return schema.meta({ "x-deprecated-values": values }) as T;
}

/** Un campo di richiesta che diventerà obbligatorio: `x-becomes-required`, `x-deprecated-since`, `x-sunset`. */
export function becomesRequired<T extends z.ZodType>(schema: T, d: DeprecationDates): T {
  return schema.meta({ "x-becomes-required": true, ...markers(d) }) as T;
}

/**
 * Hook `onSend`: `Deprecation: @<epoch di since>` e `Sunset: <HTTP-date di sunset>` sulle rotte deprecate.
 *
 * SINCRONO (stile callback), non `async`: un hook `onSend` asincrono su OGNI
 * rotta rimanda la scrittura di ogni risposta a un tick dopo. Un handler async
 * che chiama `reply.send()` senza restituire `reply` (le chat dei Docs in
 * modalità json) finiva prima che la risposta risultasse inviata: Fastify
 * rispondeva una seconda volta, `ERR_HTTP_HEADERS_SENT`.
 */
export function deprecationHeaders(request: FastifyRequest, reply: FastifyReply, payload: unknown, done: (err: Error | null, payload?: unknown) => void): void {
  const d = request.routeOptions.config?.deprecation;
  if (d) {
    reply.header("Deprecation", `@${Math.floor(parseDate(d.since).getTime() / 1000)}`);
    reply.header("Sunset", parseDate(d.sunset).toUTCString());
  }
  done(null, payload);
}
