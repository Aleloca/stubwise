import { serializerCompiler } from "fastify-type-provider-zod";

/**
 * La guardia contro i campi tolti (API pubbliche, fetta 2, Task 2). Uno
 * schema di risposta Zod FILTRA ciò che non dichiara: uno schema nuovo che
 * dimentica un campo lo toglie in silenzio a chi lo leggeva (l'app, una
 * dashboard). Con la guardia (`buildApp({ strictResponses: true })`, di
 * default da `STUBWISE_STRICT_RESPONSES=1`) una risposta che perderebbe un
 * campo diventa un errore: i test delle rotte lo trovano. Mai in produzione.
 */

/** JSON come lo vede il client: `undefined` sparisce, una data diventa stringa. */
const asJson = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * I percorsi presenti in `original` e assenti in `serialized`, come
 * `b.d` o `items[].client.id` (gli elementi di un array con `[]`), senza
 * ripetizioni e in ordine.
 */
export function droppedPaths(original: unknown, serialized: unknown): string[] {
  const out = new Set<string>();
  const walk = (a: unknown, b: unknown, path: string) => {
    if (Array.isArray(a)) {
      if (!Array.isArray(b)) return;
      a.forEach((x, i) => walk(x, b[i], `${path}[]`));
      return;
    }
    if (a === null || typeof a !== "object") return;
    if (b === null || typeof b !== "object" || Array.isArray(b)) return;
    for (const [key, value] of Object.entries(a)) {
      const at = path ? `${path}.${key}` : key;
      if (!(key in b)) out.add(at);
      else walk(value, (b as Record<string, unknown>)[key], at);
    }
  };
  walk(asJson(original), asJson(serialized), "");
  return [...out];
}

type Compiler = typeof serializerCompiler;

/** Il `serializerCompiler` di `fastify-type-provider-zod`, che rifiuta una risposta che perderebbe campi. */
export function createStrictSerializerCompiler(): Compiler {
  return ((routeSchema: Parameters<Compiler>[0]) => {
    const serialize = serializerCompiler(routeSchema);
    return (data: unknown) => {
      const text = serialize(data);
      const dropped = droppedPaths(data, JSON.parse(text));
      if (dropped.length > 0) throw new Error(`response drops fields: ${dropped.join(", ")}`);
      return text;
    };
  }) as Compiler;
}
