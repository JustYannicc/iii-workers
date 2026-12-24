import assert from "node:assert/strict";

import { test } from "vitest";

import {
  UnparsedError,
  callsIn,
  callsWithin,
  treeOf,
  importsOf,
  nameOf,
  parseFile,
  stringOf,
} from "./source-tree.ts";

const callees = (text: string, path = "a.ts") =>
  callsIn(text, path).map((call) => call.callee);

const specifiers = (text: string) =>
  importsOf(text, "a.ts").map((entry) =>
    entry.dynamic ? "<dynamic>" : entry.specifier
  );

test("a regex holding a quote does not hide the code after it", () => {
  const text = 'const quote = /"/;\nrequirePersonApproval(placeOrder);\n';
  assert.deepEqual(callees(text), ["requirePersonApproval"]);
  const [call] = callsIn(text, "a.ts");
  assert.equal(call?.line, 2);
  assert.equal(nameOf(call?.args[0]), "placeOrder");
});

test("a call written in a regex is not a call", () => {
  assert.deepEqual(callees("const r = /requirePersonApproval(x)/u;"), []);
});

test("a call in a string, a template's text, a comment or JSX text is not a call; one in a placeholder is", () => {
  assert.deepEqual(callees('const s = "requirePersonApproval(x)";'), []);
  assert.deepEqual(callees("const s = `requirePersonApproval(x)`;"), []);
  assert.deepEqual(callees("// requirePersonApproval(x)\n/* spend(x) */"), []);
  assert.deepEqual(
    callees("const v = <p>requirePersonApproval(x)</p>;", "a.tsx"),
    []
  );
  assert.deepEqual(callees(`const s = \`a \${requirePersonApproval(x)} b\`;`), [
    "requirePersonApproval",
  ]);
});

test("an identifier written with unicode escapes is the name it spells", () => {
  assert.deepEqual(callees(String.raw`\u0072equirePersonApproval(x);`), [
    "requirePersonApproval",
  ]);
});

test("a call's callee is its last name and its path the static member chain", () => {
  const [plain, member, unnamed] = callsIn(
    "function* g() { foo(); (shop as Shop)!.approvedWrite(x); (yield* x).bar(); }",
    "a.ts"
  );
  assert.deepEqual([plain?.callee, plain?.path], ["foo", ["foo"]]);
  assert.deepEqual(
    [member?.callee, member?.path],
    ["approvedWrite", ["shop", "approvedWrite"]]
  );
  assert.deepEqual([unnamed?.callee, unnamed?.path], ["bar", []]);
});

test("require, import(), a side-effect import and export * are all imports", () => {
  assert.deepEqual(
    specifiers(
      [
        'const a = require("x/testing");',
        'const b = await import("x/testing");',
        'import "x/testing";',
        'export * from "x/testing";',
        'export { c } from "y";',
        'import type { D } from "z";',
        'type Q = typeof import("q");',
        'import r = require("r");',
        'import defer * as s from "s";',
        'import source t from "t";',
        'import.defer("u"); import.source("v");',
      ].join("\n")
    ),
    [
      "x/testing",
      "x/testing",
      "x/testing",
      "x/testing",
      "y",
      "z",
      "q",
      "r",
      "s",
      "t",
      "u",
      "v",
    ]
  );
  const [typed] = importsOf('import type { D } from "z";', "a.ts");
  assert.equal(typed?.dynamic === false && typed.typeOnly, true);
});

test("an import whose specifier is not a literal is marked dynamic", () => {
  assert.deepEqual(
    specifiers(
      `await import(\`x/\${y}\`); require("x/" + y); require(name); await import(\`x/testing\`);`
    ),
    ["<dynamic>", "<dynamic>", "<dynamic>", "x/testing"]
  );
});

test("a file that does not parse is a failure, never an empty result", () => {
  const result = parseFile("broken.ts", "export const = (;");
  assert.ok(result instanceof UnparsedError);
  assert.equal(result.path, "broken.ts");
  assert.equal(result.line, 1);
  assert.throws(() => callsIn("export const = (;", "broken.ts"), UnparsedError);
});

test("callsWithin reads a node's calls, each with its whole member chain and first argument's name", () => {
  const file = treeOf(
    "function h(order) { iii.call(x); client.trigger(y); this.post(z); a.b.c.invoke(1); }\nlater(w);",
    "a.ts"
  );
  const [handler] = file.program.body;
  assert.ok(handler);
  assert.deepEqual(
    callsWithin(handler).map((call) => [call.path.join("."), call.firstArg]),
    [
      ["iii.call", "x"],
      ["client.trigger", "y"],
      ["this.post", "z"],
      ["a.b.c.invoke", undefined],
    ]
  );
  // The text form is the same walk over the whole file.
  assert.equal(
    callsIn("function h(order) { iii.call(x); }\nlater(w);", "a.ts").length,
    2
  );
});

test("stringOf reads literals and nothing else", () => {
  const [call] = callsIn(`f('a', \`b\`, \`c\${d}\`, e);`, "a.ts");
  assert.deepEqual(call?.args.map(stringOf), ["a", "b", undefined, undefined]);
});
