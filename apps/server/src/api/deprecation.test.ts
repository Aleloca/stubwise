import Fastify from "fastify";
import swagger from "@fastify/swagger";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { addMonthsUtc, becomesRequired, deprecatedEnumValues, deprecatedField, deprecationHeaders, routeDeprecation } from "./deprecation.js";
import { publicSwaggerTransform } from "./public-openapi.js";

// Le deprecazioni dell'API pubblica (fetta 2 di «API pubbliche», Task 9).

describe("addMonthsUtc e routeDeprecation", () => {
  it("i mesi in UTC, fermandosi all'ultimo giorno", () => {
    expect(addMonthsUtc("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonthsUtc("2026-12-07", 3)).toBe("2027-03-07");
  });

  it("un sunset a meno di 3 mesi lancia; a 3 mesi no; una data malformata lancia", () => {
    expect(() => routeDeprecation({ since: "2026-12-07", sunset: "2027-03-06", scope: "route" })).toThrow(/less than 3 months/);
    expect(routeDeprecation({ since: "2026-12-07", sunset: "2027-03-07", scope: "route" })).toMatchObject({ sunset: "2027-03-07" });
    expect(() => routeDeprecation({ since: "2026-12-7", sunset: "2027-03-07", scope: "route" })).toThrow(/YYYY-MM-DD/);
    expect(() => routeDeprecation({ since: "2026-02-30", sunset: "2027-03-07", scope: "route" })).toThrow(/YYYY-MM-DD/);
  });
});

describe("una rotta deprecata", () => {
  async function app() {
    const a = Fastify().withTypeProvider<ZodTypeProvider>();
    a.setValidatorCompiler(validatorCompiler);
    a.setSerializerCompiler(serializerCompiler);
    await a.register(swagger, { openapi: { openapi: "3.1.0", info: { title: "t", version: "1" } }, transform: (input) => publicSwaggerTransform(input) });
    a.addHook("onSend", deprecationHeaders);
    a.get("/old", { config: { deprecation: { since: "2026-12-07", sunset: "2027-03-07", scope: "route" } }, schema: { response: { 200: z.object({ ok: z.boolean() }) } } }, async () => ({ ok: true }));
    a.get("/new", { schema: { response: { 200: z.object({ ok: z.boolean() }) } } }, async () => ({ ok: true }));
    await a.ready();
    return a;
  }

  it("risponde con `Deprecation` e `Sunset`; una rotta senza, nessuno dei due", async () => {
    const a = await app();
    const old = await a.inject({ method: "GET", url: "/old" });
    expect(old.headers.deprecation).toBe("@1796601600");
    expect(old.headers.sunset).toBe("Sun, 07 Mar 2027 00:00:00 GMT");
    const fresh = await a.inject({ method: "GET", url: "/new" });
    expect(fresh.headers.deprecation).toBeUndefined();
    expect(fresh.headers.sunset).toBeUndefined();
    await a.close();
  });

  it("la sua operazione nella spec ha `deprecated` e `x-sunset`", async () => {
    const a = await app();
    const spec = a.swagger() as unknown as { paths: Record<string, Record<string, Record<string, unknown>>> };
    expect(spec.paths["/old"]!.get).toMatchObject({ deprecated: true, "x-sunset": "2027-03-07", "x-deprecated-since": "2026-12-07" });
    expect(spec.paths["/new"]!.get!.deprecated).toBeUndefined();
    await a.close();
  });
});

describe("l'hook è sincrono", () => {
  it("deprecationHeaders è un hook a callback, non async: su ogni rotta un onSend async rimanda l'invio, e un handler che chiama reply.send() senza restituirlo risponderebbe due volte (ERR_HTTP_HEADERS_SENT nelle chat dei Docs)", () => {
    expect(deprecationHeaders.length).toBe(4);
    expect(deprecationHeaders.constructor.name).toBe("Function");
  });
});

describe("i marcatori dei campi", () => {
  it("`deprecatedField`, `deprecatedEnumValues`, `becomesRequired` arrivano nel JSON Schema", () => {
    const d = { since: "2026-12-07", sunset: "2027-03-07" };
    expect(z.toJSONSchema(deprecatedField(z.string(), d))).toMatchObject({ deprecated: true, "x-deprecated-since": "2026-12-07", "x-sunset": "2027-03-07" });
    expect(z.toJSONSchema(deprecatedEnumValues(z.enum(["a", "b"]), { a: d }))).toMatchObject({ "x-deprecated-values": { a: d } });
    expect(z.toJSONSchema(becomesRequired(z.string().optional(), d))).toMatchObject({ "x-becomes-required": true, "x-sunset": "2027-03-07" });
  });
});
