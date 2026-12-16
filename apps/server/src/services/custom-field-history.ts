import { customFields, projectClients, type Db } from "@stubwise/db";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "../auth/session.js";
import { hiddenFor } from "./people-known.js";

/**
 * La resa A LETTURA di un `custom_field_changed` (Sviluppo prodotti, fetta 1c, D8), condivisa
 * dalla storia della task e da quella del traguardo (1d, D5): le opzioni per
 * etichetta dalla config di oggi (gli id non si riusano e le opzioni non si
 * eliminano), il resto com'è; etichetta, tipo e conferma della bozza dal
 * payload, cioè come erano al momento del cambio.
 *
 * Sviluppo prodotti, fetta 1e (D6): una persona è il suo id, col segnaposto di chi guarda se non
 * la conosce (la pagina la risolve coi nomi che ha); una tabella è il numero
 * delle righe (`fromRows`/`toRows`: il payload non porta le righe).
 *
 * Sviluppo prodotti, fetta 3 (review della #221, B3): un'azienda col suo NOME, letto a lettura in
 * UNA query come le opzioni (D9: le aziende non si mascherano; un'azienda
 * archiviata ha il suo nome di oggi, una che non c'è più resta il suo id).
 */

/** Un valore di un evento della storia come testo (null = vuoto). */
export function eventValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ");
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

type Payload = Record<string, unknown>;

/** Il lettore dei cambi dei campi di UNA storia: UNA query per le etichette delle opzioni. */
export async function customFieldChangeReader(db: Db, payloads: readonly Payload[], viewer: Pick<SessionUser, "id" | "instancePermissions">) {
  const ids = [
    ...new Set(payloads.map((p) => p.fieldId).filter((id): id is string => typeof id === "string" && z.uuid().safeParse(id).success)),
  ];
  const optionLabel = new Map<string, string>();
  if (ids.length) {
    for (const f of await db.select({ config: customFields.config }).from(customFields).where(inArray(customFields.id, ids))) {
      for (const o of (f.config as { options?: { id: string; label: string }[] }).options ?? []) optionLabel.set(o.id, o.label);
    }
  }
  const companyIds = [
    ...new Set(
      payloads
        .filter((p) => p.type === "company")
        .flatMap((p) => [p.from, p.to])
        .filter((v): v is string => typeof v === "string" && z.uuid().safeParse(v).success),
    ),
  ];
  const companyName = new Map(
    companyIds.length
      ? (await db.select({ id: projectClients.id, name: projectClients.name }).from(projectClients).where(inArray(projectClients.id, companyIds))).map((r) => [r.id, r.name] as const)
      : [],
  );
  const people = payloads.filter((p) => p.type === "person").flatMap((p) => [p.from, p.to]).filter((v): v is string => typeof v === "string");
  // Chi guarda è obbligatorio (review della #219, S6): nessun lettore esce senza maschera.
  const hidden = people.length ? await hiddenFor(db, viewer, people) : null;
  return {
    value(payload: Payload, side: "from" | "to"): string | null {
      if (payload.type === "table") {
        const rows = payload[side === "from" ? "fromRows" : "toRows"];
        return typeof rows === "number" ? String(rows) : null;
      }
      const raw = payload[side];
      if (payload.type === "person" && typeof raw === "string") return hidden ? hidden.person(raw) : raw;
      if (payload.type === "choice" && typeof raw === "string") return optionLabel.get(raw) ?? raw;
      if (payload.type === "company" && typeof raw === "string") return companyName.get(raw) ?? raw;
      if (payload.type === "multi_choice" && Array.isArray(raw)) return raw.map((id) => (typeof id === "string" ? (optionLabel.get(id) ?? id) : String(id))).join(", ");
      return eventValue(raw);
    },
    extras(payload: Payload): { fieldLabel?: string; fieldType?: string; confirmedDraft?: true } {
      return {
        ...(typeof payload.label === "string" ? { fieldLabel: payload.label } : {}),
        ...(typeof payload.type === "string" ? { fieldType: payload.type } : {}),
        ...(payload.confirmedDraft === true ? { confirmedDraft: true as const } : {}),
      };
    },
  };
}
