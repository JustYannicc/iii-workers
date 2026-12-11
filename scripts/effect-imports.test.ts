import assert from "node:assert/strict";
import { test } from "node:test";

import { moveEffectImports } from "./effect-imports.ts";

await test("a barrel import becomes one namespace import per module, types kept as types", () => {
  const { moved, text } = moveEffectImports(
    'import { Effect, Schema, pipe } from "effect";\nimport type { Scope } from "effect";\nimport { Atom } from "effect/reactivity";\n'
  );
  assert.equal(moved, 3);
  assert.equal(
    text,
    'import * as Effect from "effect/Effect";\nimport * as Schema from "effect/Schema";\nimport { pipe } from "effect/Function";\nimport type * as Scope from "effect/Scope";\nimport * as Atom from "effect/reactivity/Atom";\n'
  );
});

await test("module imports are left alone, so running it again changes nothing", () => {
  const source =
    'import * as Effect from "effect/Effect";\nimport { constVoid } from "effect/Function";\n';
  assert.deepEqual(moveEffectImports(source), { moved: 0, text: source });
});

await test("an alias keeps its name as the namespace's", () => {
  assert.equal(
    moveEffectImports('import type { Scope as ScopeType } from "effect";').text,
    'import type * as ScopeType from "effect/Scope";'
  );
});
