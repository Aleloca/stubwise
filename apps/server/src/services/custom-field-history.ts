import { customFields, type Db } from "@stubwise/db";
import { inArray } from "drizzle-orm";
import { z } from "zod";

/**
 * La resa A LETTURA di un `custom_field_changed` (Wilco 1c, D8), condivisa
 * dalla storia della task e da quella del traguardo (1d, D5): le opzioni per
 * etichetta dalla config di oggi (gli id non si riusano e le opzioni non si
 * eliminano), il resto com'è; etichetta, tipo e conferma della bozza dal
 * payload, cioè come erano al momento del cambio.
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
export async function customFieldChangeReader(db: Db, payloads: readonly Payload[]) {
  const ids = [
    ...new Set(payloads.map((p) => p.fieldId).filter((id): id is string => typeof id === "string" && z.uuid().safeParse(id).success)),
  ];
  const optionLabel = new Map<string, string>();
  if (ids.length) {
    for (const f of await db.select({ config: customFields.config }).from(customFields).where(inArray(customFields.id, ids))) {
      for (const o of (f.config as { options?: { id: string; label: string }[] }).options ?? []) optionLabel.set(o.id, o.label);
    }
  }
  return {
    value(payload: Payload, side: "from" | "to"): string | null {
      const raw = payload[side];
      if (payload.type === "choice" && typeof raw === "string") return optionLabel.get(raw) ?? raw;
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
