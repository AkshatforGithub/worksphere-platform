/**
 * Writes the API docs that ship with the repository:
 *   docs/api/worksphere-api.openapi.json   OpenAPI 3.1 (same document the API serves at /api/v1/openapi.json)
 *   docs/api/worksphere.postman_collection.json   Postman v2.1 collection generated from it
 * `npm run docs:api -w api`
 */
import { writeFileSync } from "node:fs";
import { buildOpenApi } from "../src/docs/openapi.js";

const spec = buildOpenApi("http://localhost:4000");
const out = (name: string) => new URL(`../../../docs/api/${name}`, import.meta.url);
writeFileSync(out("worksphere-api.openapi.json"), `${JSON.stringify(spec, null, 2)}\n`);

type Op = { tags: string[]; summary: string; description: string; requestBody?: { content: { "application/json": { example?: unknown; schema: { properties?: Record<string, unknown> } } } }; security?: unknown[]; parameters: { name: string; in: string; required?: boolean }[] };
const folders = new Map<string, unknown[]>();
for (const [path, ops] of Object.entries(spec.paths)) {
  for (const [method, raw] of Object.entries(ops)) {
    const op = raw as Op;
    const url = `{{baseUrl}}${path.replace(/\{(\w+)\}/g, ":$1")}`;
    const body = op.requestBody?.content["application/json"];
    const example = body?.example ?? (body ? Object.fromEntries(Object.keys(body.schema.properties ?? {}).map((k) => [k, ""])) : undefined);
    const item: Record<string, unknown> = {
      name: op.summary.split(/[.;(]/)[0]!.slice(0, 80),
      request: {
        method: method.toUpperCase(),
        description: `${op.summary}\n\n${op.description}`,
        ...(op.security && op.security.length === 0 ? { auth: { type: "noauth" } } : {}),
        header: body ? [{ key: "Content-Type", value: "application/json" }] : [],
        url: {
          raw: url,
          host: ["{{baseUrl}}"],
          path: path.replace(/^\//, "").split("/").map((s) => s.replace(/\{(\w+)\}/, ":$1")),
          variable: op.parameters.filter((p) => p.in === "path").map((p) => ({ key: p.name, value: "" })),
          query: op.parameters.filter((p) => p.in === "query").map((p) => ({ key: p.name, value: "", disabled: true })),
        },
        ...(example ? { body: { mode: "raw", raw: JSON.stringify(example, null, 2), options: { raw: { language: "json" } } } } : {}),
      },
    };
    if (path === "/auth/login") {
      item.event = [{ listen: "test", script: { type: "text/javascript", exec: ["const body = pm.response.json();", "const t = body.data && (body.data.accessToken || (body.data.tokens && body.data.tokens.accessToken));", "if (t) pm.collectionVariables.set('token', t);", "pm.test('signed in', () => pm.expect(pm.response.code).to.eql(200));"] } }];
    }
    const tag = op.tags[0]!;
    folders.set(tag, [...(folders.get(tag) ?? []), item]);
  }
}

const collection = {
  info: {
    name: "WorkSphere API",
    description: `${spec.info.description}\n\nRun **Auth → Sign in** first: it stores the access token in the {{token}} variable used by every other request.`,
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] },
  variable: [
    { key: "baseUrl", value: "http://localhost:4000/api/v1" },
    { key: "token", value: "" },
  ],
  item: [...folders.entries()].map(([name, item]) => ({ name, item })),
};
writeFileSync(out("worksphere.postman_collection.json"), `${JSON.stringify(collection, null, 2)}\n`);
console.log(`wrote ${Object.keys(spec.paths).length} paths and a Postman collection with ${folders.size} folders`);
