import { describe, expect, it } from "vitest";
import { breakingViolations, changelogEntry, deprecationViolations, diffContracts, uncoveredChanges } from "./contract-diff.js";
import { buildApp } from "../app.js";
import { buildPublicOpenApi, type OpenApiDoc } from "./public-openapi.js";

// Il diff del contratto dell'API pubblica (fetta 2 di «API pubbliche», Task 10).

type Json = Record<string, unknown>;
const doc = (paths: Record<string, Record<string, Json>>): OpenApiDoc => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths });
const ok = (schema: Json) => ({ responses: { "200": { content: { "application/json": { schema } } } } });
const obj = (properties: Record<string, Json>, required: string[] = Object.keys(properties), extra: Json = {}) => ({ type: "object", properties, required, ...extra });
const str = (extra: Json = {}) => ({ type: "string", ...extra });
const body = (schema: Json) => ({ requestBody: { content: { "application/json": { schema } } }, responses: {} });

describe("diffContracts e le violazioni", () => {
  it("un campo di risposta tolto senza marcatore: breaking, violazione", () => {
    const changes = diffContracts(doc({ "/x": { get: ok(obj({ a: str(), b: str() })) } }), doc({ "/x": { get: ok(obj({ a: str() })) } }));
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:b" }]);
    expect(breakingViolations(changes, "2026-12-07")).toHaveLength(1);
  });

  it("un campo tolto con x-sunset 2027-03-07 nella base: violazione il 2027-03-06, nessuna il 2027-03-07", () => {
    const changes = diffContracts(doc({ "/x": { get: ok(obj({ a: str(), b: str({ "x-sunset": "2027-03-07" }) })) } }), doc({ "/x": { get: ok(obj({ a: str() })) } }));
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:b", sunset: "2027-03-07" }]);
    expect(breakingViolations(changes, "2027-03-06")).toHaveLength(1);
    expect(breakingViolations(changes, "2027-03-07")).toEqual([]);
  });

  it("un'operazione deprecata: togliere un suo campo prima del sunset è violazione, dopo no (marcatore sull'antenato)", () => {
    const before = doc({ "/x": { get: { ...ok(obj({ a: str(), b: obj({ c: str() }) })), deprecated: true, "x-sunset": "2027-03-07" } } });
    const after = doc({ "/x": { get: { ...ok(obj({ a: str(), b: obj({}) })), deprecated: true, "x-sunset": "2027-03-07" } } });
    const changes = diffContracts(before, after);
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:b.c", sunset: "2027-03-07" }]);
    expect(breakingViolations(changes, "2027-01-01")).toHaveLength(1);
    expect(breakingViolations(changes, "2027-03-08")).toEqual([]);
  });

  it("un'operazione tolta: una voce sola, non i suoi campi", () => {
    const changes = diffContracts(doc({ "/x": { get: ok(obj({ a: str() })) }, "/y": { get: ok(obj({})) } }), doc({ "/y": { get: ok(obj({})) } }));
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: "GET /x" }]);
  });

  it("un valore di enum tolto in una risposta: removed breaking; aggiunto: added non breaking", () => {
    const e = (values: string[]) => doc({ "/x": { get: ok(obj({ s: { type: "string", enum: values } })) } });
    expect(diffContracts(e(["a", "b"]), e(["a"]))).toEqual([{ kind: "removed", breaking: true, where: 'GET /x 200:s=enum:"b"' }]);
    expect(diffContracts(e(["a"]), e(["a", "c"]))).toEqual([{ kind: "added", breaking: false, where: 'GET /x 200:s=enum:"c"' }]);
  });

  it("un valore deprecato con x-deprecated-values scaduto: nessuna violazione", () => {
    const before = doc({ "/x": { get: ok(obj({ s: { type: "string", enum: ["a", "b"], "x-deprecated-values": { b: { since: "2026-01-01", sunset: "2026-04-01" } } } })) } });
    const after = doc({ "/x": { get: ok(obj({ s: { type: "string", enum: ["a"] } })) } });
    const changes = diffContracts(before, after);
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: 'GET /x 200:s=enum:"b"', sunset: "2026-04-01" }]);
    expect(breakingViolations(changes, "2026-12-07")).toEqual([]);
  });

  it("un campo di richiesta nuovo obbligatorio: now_required breaking; uno opzionale: added", () => {
    const before = doc({ "/x": { post: body(obj({ a: str() })) } });
    expect(diffContracts(before, doc({ "/x": { post: body(obj({ a: str(), b: str() })) } }))).toEqual([{ kind: "now_required", breaking: true, where: "POST /x request:b" }]);
    expect(diffContracts(before, doc({ "/x": { post: body(obj({ a: str(), b: str() }, ["a"])) } }))).toEqual([{ kind: "added", breaking: false, where: "POST /x request:b" }]);
  });

  it("un parametro query che diventa obbligatorio: now_required", () => {
    const p = (required: boolean) => doc({ "/x": { get: { parameters: [{ name: "q", in: "query", required, schema: str() }], responses: {} } } });
    expect(diffContracts(p(false), p(true))).toEqual([{ kind: "now_required", breaking: true, where: "GET /x param:query:q" }]);
  });

  it("rinominare un parametro di percorso (/x/{id} → /x/{ticketId}): nessun cambio", () => {
    const p = (name: string) => doc({ [`/x/{${name}}`]: { get: { parameters: [{ name, in: "path", required: true, schema: str() }], ...ok(obj({})) } } });
    expect(diffContracts(p("id"), p("ticketId"))).toEqual([]);
  });

  it("tipo di risposta da string a [string,null]: type_changed breaking; in richiesta: nessuna violazione", () => {
    const r = (t: unknown) => doc({ "/x": { get: ok(obj({ a: { type: t } })) } });
    const response = diffContracts(r("string"), r(["string", "null"]));
    expect(response).toEqual([{ kind: "type_changed", breaking: true, where: "GET /x 200:a" }]);
    const q = (t: unknown) => doc({ "/x": { post: body(obj({ a: { type: t } })) } });
    const request = diffContracts(q("string"), q(["string", "null"]));
    expect(request).toEqual([{ kind: "type_changed", breaking: false, where: "POST /x request:a" }]);
    expect(breakingViolations(request, "2026-12-07")).toEqual([]);
  });

  it("un campo dentro un nodo opaco non produce cambi", () => {
    const o = (inner: Json) => doc({ "/x": { get: ok(obj({ flow: { "x-stubwise-opaque": "Flow", ...inner } })) } });
    expect(diffContracts(o({ type: "object", properties: { a: str() } }), o({ type: "object", properties: { b: str() } }))).toEqual([]);
  });

  it("un'unione si confronta sui rami insieme", () => {
    const u = (branches: Json[]) => doc({ "/x": { get: ok(obj({ v: { anyOf: branches } })) } });
    expect(diffContracts(u([obj({ a: str() }), obj({ b: str() })]), u([obj({ b: str() }), obj({ a: str() })]))).toEqual([]);
  });

  it("una deprecazione nuova con sunset a oggi + 2 mesi: deprecationViolations ne riporta una; a oggi + 3 mesi nessuna", () => {
    const before = doc({ "/x": { get: ok(obj({ a: str() })) } });
    const dep = (sunset: string) => diffContracts(before, doc({ "/x": { get: ok(obj({ a: str({ deprecated: true, "x-sunset": sunset }) })) } }));
    expect(dep("2027-02-07")).toEqual([{ kind: "deprecated", breaking: false, where: "GET /x 200:a", sunset: "2027-02-07" }]);
    expect(deprecationViolations(dep("2027-02-07"), "2026-12-07")).toHaveLength(1);
    expect(deprecationViolations(dep("2027-03-07"), "2026-12-07")).toEqual([]);
  });

  it("descrizioni, sommari, tag ed esempi non contano", () => {
    const d = (text: string) => doc({ "/x": { get: { summary: text, description: text, tags: [text], ...ok(obj({ a: str({ description: text, examples: [text] }) })) } } });
    expect(diffContracts(d("uno"), d("due"))).toEqual([]);
  });

  it("changelogEntry su nessun cambio: null; uncoveredChanges trova il where mancante", () => {
    expect(changelogEntry([], "2026-12-07")).toBeNull();
    const changes = diffContracts(doc({}), doc({ "/x": { get: ok(obj({})) }, "/y": { get: ok(obj({})) } }));
    const entry = changelogEntry(changes.slice(0, 1), "2026-12-07")!;
    expect(entry).toEqual({ date: "2026-12-07", changes: [{ kind: "added", where: "GET /x" }] });
    expect(uncoveredChanges([entry], changes)).toEqual(["GET /y"]);
  });

  it("un $ref a un componente: togliere una proprietà obbligatoria del componente è removed", () => {
    const withComponent = (c: Json): OpenApiDoc => ({ ...doc({ "/x": { get: ok({ $ref: "#/components/schemas/C" }) } }), components: { schemas: { C: c } } });
    const changes = diffContracts(withComponent(obj({ a: str(), b: str() })), withComponent(obj({ a: str() })));
    expect(changes).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:b" }]);
  });

  it("un componente ricorsivo: il diff termina, e un cambio al primo livello si vede", () => {
    const rec = (props: Record<string, Json>): OpenApiDoc => ({
      ...doc({ "/x": { get: ok(obj({ fields: { type: "array", items: { $ref: "#/components/schemas/F" } } })) } }),
      components: { schemas: { F: obj({ ...props, of: { type: "array", items: { $ref: "#/components/schemas/F" } } }, Object.keys(props)) } },
    });
    expect(diffContracts(rec({ key: str() }), rec({ key: str() }))).toEqual([]);
    expect(diffContracts(rec({ key: str(), label: str() }), rec({ key: str() }))).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:fields[].label" }]);
  });

  it("richiesta: string → enum restringe (breaking); in risposta no", () => {
    const q = (s: Json) => doc({ "/x": { post: body(obj({ a: s })) } });
    expect(diffContracts(q(str()), q({ type: "string", enum: ["x", "y"] }))).toEqual([{ kind: "constrained", breaking: true, where: "POST /x request:a@enum" }]);
    const r = (s: Json) => doc({ "/x": { get: ok(obj({ a: s })) } });
    expect(breakingViolations(diffContracts(r(str()), r({ type: "string", enum: ["x"] })), "2026-12-07")).toEqual([]);
  });

  it("richiesta: format, pattern, lunghezze e limiti più stretti rompono; più larghi no", () => {
    const q = (s: Json) => doc({ "/x": { post: body(obj({ a: s })) } });
    const kinds = (before: Json, after: Json) => diffContracts(q(before), q(after)).map((c) => `${c.kind}:${c.breaking}:${c.where}`);
    expect(kinds(str(), str({ format: "uuid" }))).toEqual(["constrained:true:POST /x request:a@format"]);
    expect(kinds(str(), str({ pattern: "^a" }))).toEqual(["constrained:true:POST /x request:a@pattern"]);
    expect(kinds(str({ maxLength: 10 }), str({ maxLength: 5 }))).toEqual(["constrained:true:POST /x request:a@maxLength"]);
    expect(kinds(str({ maxLength: 5 }), str({ maxLength: 10 }))).toEqual(["constrained:false:POST /x request:a@maxLength"]);
    expect(kinds({ type: "integer", minimum: 0 }, { type: "integer", minimum: 1 })).toEqual(["constrained:true:POST /x request:a@minimum"]);
    expect(kinds(str({ format: "uuid" }), str())).toEqual(["constrained:false:POST /x request:a@format"]);
  });

  it("additionalProperties (un record): un campo tolto dai valori è removed", () => {
    const rec = (props: Record<string, Json>) => doc({ "/x": { get: ok(obj({ m: { type: "object", additionalProperties: obj(props) } })) } });
    expect(diffContracts(rec({ a: str(), b: str() }), rec({ a: str() }))).toEqual([{ kind: "removed", breaking: true, where: "GET /x 200:m{}.b" }]);
  });

  it("prefixItems (una tupla): un elemento che cambia tipo è type_changed", () => {
    const tuple = (t: string) => doc({ "/x": { get: ok(obj({ t: { type: "array", prefixItems: [str(), { type: t }] } })) } });
    expect(diffContracts(tuple("number"), tuple("string"))).toEqual([{ kind: "type_changed", breaking: true, where: "GET /x 200:t[1]" }]);
  });

  it("deprecationViolations con la data della voce: una deprecazione accettata il 7/12 con sunset 7/3 resta buona il giorno dopo", () => {
    const before = doc({ "/x": { get: ok(obj({ a: str() })) } });
    const changes = diffContracts(before, doc({ "/x": { get: ok(obj({ a: str({ deprecated: true, "x-sunset": "2027-03-07" }) })) } }));
    expect(deprecationViolations(changes, "2026-12-08")).toHaveLength(1);
    expect(deprecationViolations(changes, () => "2026-12-07")).toEqual([]);
  });

  it("la spec pubblica vera contro sé stessa: nessun cambio (e il diff regge la spec intera)", async () => {
    const app = buildApp({});
    await app.ready();
    const pub = buildPublicOpenApi(app.swagger() as unknown as OpenApiDoc);
    await app.close();
    expect(diffContracts(pub, structuredClone(pub))).toEqual([]);
    const without = structuredClone(pub);
    delete without.paths["/api/tasks"];
    expect(diffContracts(pub, without).map((c) => c.where)).toContain("GET /api/tasks");
  });
});
