import assert from "node:assert/strict";

import { test } from "vitest";

import {
  assertsSentPath,
  hasTemplatedPath,
  pathTemplateProblems,
  sideBySide,
} from "./path-templates.ts";

const src = (text: string, path = "src/tasks.ts") => [{ path, text }];
/** A placeholder of a template literal in the source under test, around `name`. */
const at = (name: string) => `\${${name}}`;

test("two placeholders side by side in a path template are found, in every form", () => {
  for (const template of [
    "/api/v1/tasks/{task}{suffix}",
    "/files/{name}{rest*}",
    "/api/{id}{+raw}",
  ]) {
    const found = sideBySide(src(`const path = "${template}";`));
    assert.equal(found.length, 1, template);
    assert.match(
      found[0] ?? "",
      /^src\/tasks\.ts:1: .*Fix: put the literal part in the template/u
    );
  }
});

test("a template is read through the worker's constants, its imports and a choice between them", () => {
  const files = [
    {
      path: "src/paths.ts",
      text: 'export const TASK = "/api/v1/tasks/{task}";',
    },
    {
      path: "src/tasks.ts",
      text: [
        'import { TASK } from "./paths.ts";',
        `const LOCAL = \`${at("TASK")}\`;`,
        "const pick = (closing: boolean) => (closing ? LOCAL : TASK);",
        `export const a = \`${at("LOCAL")}{suffix}\`;`,
        'export const b = TASK + "{verb}";',
      ].join("\n"),
    },
  ];
  assert.deepEqual(
    sideBySide(files).map((line) => line.split(":").slice(0, 2).join(":")),
    ["src/tasks.ts:4", "src/tasks.ts:5"]
  );
});

test("a placeholder right after a path made elsewhere is side by side", () => {
  const found = sideBySide(
    src(
      `const send = (id: string) => ({ path: \`${at("task(id).path")}{suffix}\` });`
    )
  );
  assert.equal(found.length, 1);
  assert.match(found[0] ?? "", /<a path made elsewhere>\{suffix\}/u);
});

test("literal parts between placeholders, a fixed prefix, and text that is no path pass", () => {
  assert.deepEqual(
    sideBySide(
      src(
        [
          'const API = "/api/";',
          'const APIS = "/apis/";',
          "const at = (path: string) => (path.startsWith(APIS) ? APIS : API);",
          `const a = \`${at("at('x')")}{+raw}\`;`,
          'const b = "/keypairs/{keyPairId}:{verb}";',
          'const c = "/schedules/{scheduleId}.ics";',
          'const d = "As typed, such as \\\\frac{a}{b}.";',
          `const e = \`${at("DIRECTORY")}/users/{key}\`;`,
          `const f = (rootPath: string) => \`${at("rootPath")}{+raw}\`;`,
          `const g = (folderPath: string) => \`${at("folderPath")}/{name}\`;`,
          `const h = (at: { path: string }) => \`${at("at.path")}{+raw}\`;`,
        ].join("\n")
      )
    ),
    []
  );
});

test("a template only web-sessions is handed needs no test of connect's stand-in", () => {
  const site = [
    'import { defineSite } from "web-sessions/site";',
    'const shop = defineSite({ id: "shop" });',
    'export const a = (id: string) => shop.json({ method: "GET", params: { id }, path: "/orders/{id}" });',
    'export const b = (id: string) => shop.run({ steps: [{ do: "json", method: "GET", params: { id }, path: "/carts/{id}" }] });',
  ].join("\n");
  assert.ok(!hasTemplatedPath(src(site)));
  assert.ok(
    hasTemplatedPath(
      src(`${site}\nexport const c = { path: "/v1/items/{id}" };`)
    )
  );
});

test("a worker with a templated path needs a test asserting a path connect's stand-in recorded", () => {
  const sources = src('const path = "/v1/items/{id}";');
  assert.ok(hasTemplatedPath(sources));
  assert.ok(!hasTemplatedPath(src('const path = "/v1/items";')));
  const stand = 'import { wentTo, withConnect } from "connect/testing";\n';
  const passing = [
    `${stand}assert.deepEqual(sent.map(wentTo), ["GET /v1/items/a"]);`,
    `${stand}assert.deepEqual(\n  sent.map((one) => [one.method, one.path]),\n  [["GET", "/v1/items/a"]]\n);`,
    `${stand}assert.equal(sent[0]?.path, "/v1/items/a");`,
  ];
  for (const text of passing) {
    assert.ok(assertsSentPath([{ path: "tests/a.test.ts", text }]), text);
  }
  const failing = [
    `${stand}assert.deepEqual(sent, []);`,
    `${stand}assert.equal(result.path, "/v1/items/a");`,
    'import { other } from "elsewhere";\nassert.deepEqual(sent.map(wentTo), []);',
  ];
  for (const text of failing) {
    assert.ok(!assertsSentPath([{ path: "tests/a.test.ts", text }]), text);
  }
  // The stand-in may come through a helper of the tests' own.
  assert.ok(
    assertsSentPath([
      { path: "tests/support.ts", text: stand },
      {
        path: "tests/a.test.ts",
        text: 'import { site } from "./support.ts";\nassert.equal(sent[0]?.path, "/v1/items/a");',
      },
    ])
  );
  assert.equal(pathTemplateProblems(sources, [], true).length, 1);
  assert.deepEqual(pathTemplateProblems(sources, [], false), []);
  assert.deepEqual(
    pathTemplateProblems(
      sources,
      [{ path: "tests/a.test.ts", text: passing[0] ?? "" }],
      true
    ),
    []
  );
});
