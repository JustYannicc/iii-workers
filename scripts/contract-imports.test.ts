import assert from "node:assert/strict";
import { test } from "node:test";

import { moveImports } from "./contract-imports.ts";

await test("an import whose names are all on iii-effect/contract moves there", () => {
  const { moved, text } = moveImports(
    'import { CallFailed, defineFunction } from "iii-effect";\nimport type { FunctionSpec } from "iii-effect";\n'
  );
  assert.equal(moved, 2);
  assert.equal(
    text,
    'import { CallFailed, defineFunction } from "iii-effect/contract";\nimport type { FunctionSpec } from "iii-effect/contract";\n'
  );
});

await test("an import that needs a name only iii-effect has stays, and a moved one is left alone", () => {
  const source =
    'import { defineFunction, SecretRef } from "iii-effect";\nimport { defineFunction } from "iii-effect/contract";\n';
  assert.deepEqual(moveImports(source), { moved: 0, text: source });
});
