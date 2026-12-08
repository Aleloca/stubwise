import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { buildPublicOpenApi, canonicalJson, type OpenApiDoc } from "./public-openapi.js";

// La spec pubblica (fetta 2 di «API pubbliche», Task 9).

describe("buildPublicOpenApi", () => {
  it("tiene solo le operazioni marcate, senza il marcatore, e aggiunge la sicurezza `bearer`", () => {
    const full: OpenApiDoc = {
      openapi: "3.1.0",
      info: { title: "Stubwise API", version: "9.9.9" },
      paths: {
        "/api/a": { get: { "x-stubwise-public": true, responses: {} }, post: { responses: {} } },
        "/api/b": { get: { responses: {} } },
      },
    };
    const pub = buildPublicOpenApi(full);
    expect(Object.keys(pub.paths)).toEqual(["/api/a"]);
    expect(Object.keys(pub.paths["/api/a"]!)).toEqual(["get"]);
    expect(pub.paths["/api/a"]!.get).toEqual({ responses: {} });
    expect(pub.info).toEqual({ title: "Stubwise public API", version: "1" });
    expect(pub.components).toMatchObject({ securitySchemes: { bearer: { type: "http", scheme: "bearer" } } });
    expect(pub.security).toEqual([{ bearer: [] }]);
  });

  it("sull'app vera: le task ci sono col loro tag, le rotte della persona no, nessun marcatore resta", async () => {
    const app = buildApp({});
    await app.ready();
    const pub = buildPublicOpenApi(app.swagger() as unknown as OpenApiDoc);
    await app.close();
    expect(pub.paths["/api/tasks"]?.get).toMatchObject({ tags: ["tasks"] });
    expect(pub.paths["/api/me/follows"]).toBeUndefined();
    expect(pub.paths["/api/inbox"]).toBeUndefined();
    expect(JSON.stringify(pub)).not.toContain("x-stubwise-public");
  });
});

describe("i riferimenti della spec", () => {
  it("ogni $ref della spec intera e di quella pubblica ha la sua definizione (uno schema ricorsivo compreso)", async () => {
    const app = buildApp({});
    await app.ready();
    const full = app.swagger() as unknown as OpenApiDoc;
    await app.close();
    const dangling = (doc: OpenApiDoc) => {
      const schemas = ((doc.components ?? {}) as { schemas?: Record<string, unknown> }).schemas ?? {};
      const out = new Set<string>();
      (function walk(node: unknown) {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node !== null && typeof node === "object") {
          for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
            if (k === "$ref" && typeof v === "string") {
              const name = v.replace(/^#\/components\/schemas\//, "");
              if (!(name in schemas)) out.add(v);
            } else walk(v);
          }
        }
      })(doc.paths);
      return [...out];
    };
    expect(dangling(full)).toEqual([]);
    const pub = buildPublicOpenApi(full);
    expect(dangling(pub)).toEqual([]);
    expect(JSON.stringify(pub.paths)).toContain("#/components/schemas/DataField");
  });
});

describe("canonicalJson", () => {
  it("chiavi ordinate, array in ordine, rientro 2 e a capo finale", () => {
    expect(canonicalJson({ b: 1, a: [2, 1] })).toBe('{\n  "a": [\n    2,\n    1\n  ],\n  "b": 1\n}\n');
  });
});
