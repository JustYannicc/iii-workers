import assert from "node:assert/strict";
import { test } from "node:test";

import { rewrite } from "./schema-number.ts";

await test("Schema.Number and NumberFromString become Finite, once", () => {
  const before = [
    "const A = Schema.Struct({ n: Schema.Number, s: Schema.NumberFromString });",
    "const B = Schema.Array(Schema.Number).pipe(Schema.check(Schema.isMinLength(1)));",
    "const C = Schema.optionalKey(Schema.Number.check(Schema.isGreaterThan(0)));",
  ].join("\n");
  const first = rewrite(before);
  assert.equal(first.changed, 4);
  assert.equal(
    first.text,
    [
      "const A = Schema.Struct({ n: Schema.Finite, s: Schema.FiniteFromString });",
      "const B = Schema.Array(Schema.Finite).pipe(Schema.check(Schema.isMinLength(1)));",
      "const C = Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0)));",
    ].join("\n")
  );
  assert.deepEqual(rewrite(first.text), { changed: 0, text: first.text });
});

// A template's `${`, kept out of plain strings for the linter.
const open = ["$", "{"].join("");

await test("code inside a template's placeholder is code", () => {
  assert.deepEqual(
    rewrite(`const t = \`${open}f(Schema.Number)} Schema.Number\`;`),
    {
      changed: 1,
      text: `const t = \`${open}f(Schema.Finite)} Schema.Number\`;`,
    }
  );
});

await test("what the diagnostic accepts and what is kept on purpose stay", () => {
  // Split, so the type check does not read the fixture as a directive of this file.
  const directive = ["@effect", "diagnostics-next-line"].join("-");
  const kept = [
    "const I = Schema.Number.check(Schema.isInt());",
    "const F = Schema.Number.pipe(Schema.check(Schema.isFinite()));",
    `// ${directive} schemaNumber:off -- the refusal is the test`,
    "const Bad = Schema.Struct({ amount: Schema.Number });",
    "const NumberLike = Schema.Numbers;",
    "// Schema.Number in a comment, /* Schema.Number */ and 'Schema.Number' stay.",
    "/**\n * Schema.Number in a doc comment\n */",
    `const m = \`a ${open}'b'} Schema.Number\`;`,
    "const D = Schema.NumberFromString.check(Schema.isInt());",
    "const E = Schema.Number.pipe(\n  Schema.check(Schema.isInt())\n);",
  ].join("\n");
  assert.deepEqual(rewrite(kept), { changed: 0, text: kept });
});
