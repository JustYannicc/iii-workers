// A sign-in for agents covers only the products connect names itself (workers/connect/src/apart.ts).
// A worker whose tools it does not name is never covered, and every call of its tools is refused.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { test } from "vitest";

import { OWN } from "../workers/connect/src/apart.ts";

const WORKERS = path.resolve(import.meta.dirname, "../workers");
const readTools = Schema.decodeUnknownSync(
  Schema.Struct({
    service: Schema.Struct({
      service: Schema.Struct({
        api: Schema.Struct({
          tools: Schema.Struct({
            scopes: Schema.Array(Schema.String),
            url: Schema.String,
          }),
        }),
        id: Schema.String,
      }),
    }),
  })
);

/** The workers that describe Google's own tools. */
const withTools = readdirSync(WORKERS).filter((name) => {
  const file = path.join(WORKERS, name, "src/service.ts");
  return (
    existsSync(file) && readFileSync(file, "utf-8").includes("googleTools(")
  );
});

test.each(withTools)(
  "connect covers the tools of %s, with the very address and permissions it describes",
  async (name) => {
    const { service } = readTools(
      await import(path.join(WORKERS, name, "src/service.ts"))
    );
    const { api, id } = service.service;
    const line = OWN.flatMap((own) => own.tools).find(
      (tools) => tools.service === id
    );
    assert.ok(line, `${id} has no line in apart.ts`);
    assert.equal(line.service, name);
    assert.equal(line.url, api.tools.url);
    assert.deepEqual(line.scopes.toSorted(), [...api.tools.scopes].toSorted());
  }
);

test("Google's workers with tools are among them", () => {
  assert.ok(withTools.includes("gmail"));
  assert.ok(withTools.length > 1);
});
