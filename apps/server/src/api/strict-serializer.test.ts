import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "../app.js";
import { createStrictSerializerCompiler, droppedPaths } from "./strict-serializer.js";

// API pubbliche, fetta 2, Task 2: la guardia contro i campi che uno schema di
// risposta nuovo toglierebbe in silenzio (il serializzatore Zod filtra ciò che
// non è dichiarato). Gira solo nei test (`STUBWISE_STRICT_RESPONSES=1`).

describe("droppedPaths", () => {
  it("un campo annidato tolto", () => {
    expect(droppedPaths({ a: 1, b: { c: 2, d: 3 } }, { a: 1, b: { c: 2 } })).toEqual(["b.d"]);
  });
  it("un campo tolto negli elementi di un array, una volta sola", () => {
    expect(droppedPaths({ items: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, { items: [{ x: 1 }, { x: 3 }] })).toEqual(["items[].y"]);
  });
  it("undefined e una data serializzata non contano", () => {
    expect(droppedPaths({ a: undefined, d: new Date(0) }, { d: "1970-01-01T00:00:00.000Z" })).toEqual([]);
  });
});

function appWith(strict: boolean) {
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(strict ? createStrictSerializerCompiler() : serializerCompiler);
  app.get("/x", { schema: { response: { 200: z.object({ a: z.string() }) } } }, async () => ({ a: "x", b: 1 }) as never);
  return app;
}

describe("createStrictSerializerCompiler", () => {
  it("una risposta che perderebbe un campo: 500 con la guardia, filtrata senza", async () => {
    const strict = await appWith(true).inject({ method: "GET", url: "/x" });
    expect(strict.statusCode).toBe(500);
    expect(strict.body).toContain("response drops fields: b");
    const loose = await appWith(false).inject({ method: "GET", url: "/x" });
    expect([loose.statusCode, loose.json()]).toEqual([200, { a: "x" }]);
  });
});

describe("buildApp({ strictResponses })", () => {
  const withRoute = (app: ReturnType<typeof buildApp>) => {
    app.withTypeProvider<ZodTypeProvider>().get(
      "/extra",
      { config: { access: { kind: "public" } }, schema: { response: { 200: z.object({ a: z.string() }) } } },
      async () => ({ a: "x", b: 1 }) as never,
    );
    return app;
  };
  it("con la guardia una risposta che perderebbe un campo è un 500; senza, viene filtrata", async () => {
    const strict = await withRoute(buildApp({ strictResponses: true })).inject({ method: "GET", url: "/extra" });
    expect(strict.statusCode).toBe(500);
    const loose = await withRoute(buildApp({ strictResponses: false })).inject({ method: "GET", url: "/extra" });
    expect([loose.statusCode, loose.json()]).toEqual([200, { a: "x" }]);
  });
});
