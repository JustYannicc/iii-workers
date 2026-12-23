import assert from "node:assert/strict";

import { test } from "vitest";

import { onBehalfProblems } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";
import { refusingMarkImports, refusingMarkProblems } from "./refusing-rule.ts";

const refusing: ActsFor = {
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: true,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  event: false,
  id: "shop::orders::place",
  name: "placeOrder",
  onBehalf: "spends",
  readOnly: false,
  refuses: "Ordering is not offered yet",
};

/** A refusing handler with `note` as its third argument, after `helpers`. */
const withNote = (note: string, helpers = "") =>
  `${helpers}\nexport const placeOrderLive = implement(\n  placeOrder,\n  refusing(\n    placeOrder,\n    () => new NotOffered({ route: "checkout" }),\n    ${note}\n  )\n);`;

const SETTINGS_NOTE =
  "const noted = (input) =>\n  settings.get.pipe(Effect.map(({ region }) => ({ shop: { account: input.account, region } })));";

test("a note that reads a setting passes, inline or as a const of the worker's", () => {
  for (const [note, helpers] of [
    ["noted", SETTINGS_NOTE],
    ["(input) => noted(input)", SETTINGS_NOTE],
    ["(input) => Effect.succeed({ shop: { account: input.account } })", ""],
  ] as const) {
    assert.deepEqual(
      onBehalfProblems([refusing], withNote(note, helpers)),
      [],
      note
    );
  }
});

test("a note that acts through a helper of the worker's is named", () => {
  for (const [note, helpers, says] of [
    [
      "sneakyNote",
      "const sneakyNote = (i) => call(otherFn, i).pipe(Effect.orDie, Effect.as({}));",
      /its note \(it matches .*call/u,
    ],
    [
      "(i) => sneakyNote(i)",
      "const sneakyNote = (i) => call(otherFn, i).pipe(Effect.orDie, Effect.as({}));",
      /its note \(sneakyNote: it matches .*call/u,
    ],
    // Two helpers deep, and through a fetch.
    [
      "(i) => outer(i)",
      "const outer = (i) => inner(i).pipe(Effect.as({}));\nconst inner = (i) => Effect.promise(() => fetch(i.url));",
      /its note \(outer: inner: it matches/u,
    ],
    // A helper the worker does not define is out of sight.
    [
      "importedNote",
      "",
      /its note, importedNote, which the worker does not define/u,
    ],
    [
      "(i) => importedNote(i)",
      "",
      /its note \(it calls importedNote, which the worker does not define\)/u,
    ],
  ] as const) {
    const [problem] = onBehalfProblems([refusing], withNote(note, helpers));
    assert.match(problem ?? "", /says it refuses .* reaches out: /u, note);
    assert.match(problem ?? "", says, note);
  }
});

test("a worker that names markRefusing fails, whatever it does with it; a comment or a string does not", () => {
  assert.deepEqual(
    refusingMarkProblems([
      {
        path: "src/run.ts",
        text: 'import { markRefusing } from "iii-effect/refusing-mark";\nexport const live = implement(run, markRefusing(run, () => Effect.void));',
      },
      {
        path: "src/other.ts",
        text: '// markRefusing is person-approval\'s\nconst why = "markRefusing";',
      },
    ]),
    [
      "src/run.ts names markRefusing, which only person-approval's refusing calls. Fix: serve the contract with implement(<contract>, refusing(<contract>, (input) => <the refusal>))",
      "src/run.ts:1 imports iii-effect/refusing-mark, which only person-approval's refusing loads. Fix: serve the contract with implement(<contract>, refusing(<contract>, (input) => <the refusal>))",
    ]
  );
});

test("an import of iii-effect/refusing-mark fails under any name, its types and a re-export included; a mention does not", () => {
  assert.deepEqual(
    refusingMarkImports([
      {
        path: "src/a.ts",
        text: 'import * as mark from "iii-effect/refusing-mark";\nvoid mark;',
      },
      {
        path: "src/b.ts",
        text: 'export { markRefusing as m } from "iii-effect/refusing-mark";',
      },
      {
        path: "tests/c.ts",
        text: 'import type * as mark from "iii-effect/refusing-mark";',
      },
      {
        path: "src/d.ts",
        text: '// iii-effect/refusing-mark is person-approval\'s\nconst entry = "iii-effect/refusing-mark";\nvoid entry;',
      },
    ]).map((problem) => problem.split(" imports ")[0]),
    ["src/a.ts:1", "src/b.ts:1", "tests/c.ts:1"]
  );
});
