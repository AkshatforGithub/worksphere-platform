import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { makeApp, pool } from "../test/helpers.js";
import { buildOpenApi } from "./openapi.js";

afterAll(() => pool.end());

type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
function expressRoutes(app: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (stack: Layer[]) => {
    for (const l of stack) {
      if (l.route) for (const m of Object.keys(l.route.methods)) out.add(`${m} ${l.route.path}`);
      else if (l.handle?.stack) walk(l.handle.stack);
    }
  };
  walk((app as { router: { stack: Layer[] } }).router.stack);
  return out;
}

describe("OpenAPI description", () => {
  const spec = buildOpenApi();
  const documented = new Set(Object.entries(spec.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path.replace(/\{(\w+)\}/g, ":$1")}`)));

  it("documents every API route, and only real ones", () => {
    const app = makeApp();
    // Outside the versioned API: health checks, local storage links, MCP's 405 answers.
    const ignored = /^(get \/health|get \/ready|put \/\*key|get \/\*key|_all \/mcp|get \/mcp|delete \/mcp|get \/api\/v1\/openapi\.json|get \/api\/docs)$/;
    const actual = new Set([...expressRoutes(app)].filter((r) => !ignored.test(r)));
    expect([...actual].filter((r) => !documented.has(r)).sort(), "routes missing from the spec").toEqual([]);
    expect([...documented].filter((r) => !actual.has(r)).sort(), "spec entries without a route").toEqual([]);
  });

  it("describes auth, errors, pagination and rate limits", () => {
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    const list = spec.paths["/projects/{projectId}/tasks"]!.get as { parameters: { name: string }[]; responses: Record<string, unknown> };
    expect(list.parameters.map((p) => p.name)).toEqual(expect.arrayContaining(["projectId", "page", "pageSize", "status"]));
    expect(Object.keys(list.responses)).toEqual(expect.arrayContaining(["200", "400", "401", "404"]));
    const patch = spec.paths["/tasks/{id}"]!.patch as { responses: Record<string, unknown>; requestBody: unknown };
    expect(patch.responses["409"]).toBeDefined();
    expect(JSON.stringify(patch.requestBody)).toContain("version");
    const ask = spec.paths["/projects/{projectId}/assistant/answers"]!.post as { responses: Record<string, { headers?: unknown }> };
    expect(ask.responses["429"]?.headers).toBeDefined();
  });

  it("is served by the API with a Swagger UI page", async () => {
    const app = makeApp();
    const res = await request(app).get("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.info.title).toBe("WorkSphere API");
    const ui = await request(app).get("/api/docs");
    expect(ui.status).toBe(200);
    expect(ui.text).toContain("SwaggerUIBundle");
  });
});
