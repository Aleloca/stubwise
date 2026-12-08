import { z } from "zod";

/**
 * Una parte della risposta che l'API pubblica NON descrive (fetta 2 di «API
 * pubbliche», Scelta 4): il flusso di un'automazione e le altre strutture del
 * motore. Nella spec compare `x-stubwise-opaque: "<Nome>"`, e la guida dice
 * che la sua forma interna non è coperta dalla regola di compatibilità. Il
 * tipo TS resta `T`: la parità dei tipi degli schemi regge.
 */
export function opaque<T>(name: string): z.ZodType<T> {
  return z.custom<T>(() => true).meta({ "x-stubwise-opaque": name });
}
