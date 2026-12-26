// A handler that reads who called it needs its contract to say whether that binds it to its caller.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import type { CallerBound } from "../packages/iii-effect/src/contract.ts";
import {
  callerBoundProblems,
  callerReaders,
  GUARDS,
  malformedUnbound,
  unboundProblems,
} from "./caller-bound.ts";

const file = (text: string, path = "src/functions.ts") => ({ path, text });

const EFFECT =
  'import { call, callerConnection, callerIs, callerName, CurrentInvocation, implement, knownCaller } from "iii-effect";\nimport { keep, other } from "./contracts.ts";\n';

/** A handler of `keep` whose generator holds `body`, with `around` at the file's top level. */
const handler = (body: string, around = "") =>
  file(
    `${EFFECT}${around}\nexport const keepLive = implement(keep, (input) => Effect.gen(function* () { ${body} }));`
  );

const contract = (
  fields: {
    readonly callerBound?: CallerBound;
    readonly callers?: "app";
    readonly private?: boolean;
  } = {}
) => [
  {
    exported: "keep",
    spec: defineFunction({
      description: "Keeps a record.",
      id: "shop::keep",
      input: Schema.Struct({}),
      output: Schema.Struct({}),
      ...fields,
    }),
  },
];

const reads = (source: ReturnType<typeof file>) =>
  callerReaders([source]).readers.map((reader) => reader.reads);

const READ = "const who = (yield* CurrentInvocation)?.caller?.worker;";

test("every form of reading the caller is found, in the handler or in what it names", () => {
  assert.deepEqual(reads(handler(READ)), [".caller of the invocation"]);
  assert.deepEqual(
    reads(handler("const { caller } = yield* CurrentInvocation;")),
    [".caller of the invocation"]
  );
  assert.deepEqual(
    reads(handler("if ((yield* CurrentInvocation)?.observer === ID) {}")),
    [".observer of the invocation"]
  );
  assert.deepEqual(
    reads(handler('if (!(yield* callerIs((w) => w === "a"))) {}')),
    ["callerIs"]
  );
  assert.deepEqual(reads(handler("const who = yield* callerName;")), [
    "callerName",
  ]);
  assert.deepEqual(reads(handler("const id = yield* callerConnection;")), [
    "callerConnection",
  ]);
  assert.deepEqual(reads(handler("const who = yield* knownCaller;")), [
    "knownCaller",
  ]);
  assert.deepEqual(reads(handler("yield* check(input._caller_worker_id);")), [
    "_caller_worker_id",
  ]);
  assert.deepEqual(
    reads(
      handler(
        "yield* onlyFriends;",
        `const named = Effect.gen(function* () { ${READ} return who; });\nconst onlyFriends = Effect.gen(function* () { const who = yield* named; });`
      )
    ),
    [".caller of the invocation"]
  );
});

test("a helper in another of the worker's files is followed, and so is a handler named elsewhere", () => {
  const { readers } = callerReaders([
    file(
      `import { CurrentInvocation } from "iii-effect";\nexport const named = Effect.gen(function* () { ${READ} return who; });`,
      "src/who.ts"
    ),
    file(
      'import { named } from "./who.ts";\nexport const keeping = () => Effect.gen(function* () { yield* named; });',
      "src/keeping.ts"
    ),
    file(
      `${EFFECT}import { keeping } from "./keeping.ts";\nexport const keepLive = implement(keep, keeping);`
    ),
  ]);
  assert.deepEqual(
    readers.map(({ exported, file: at }) => [exported, at]),
    [["keep", "src/functions.ts"]]
  );
});

const Manifest = Schema.Struct({
  exports: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  name: Schema.String,
});

/** A source that exports `guard`: its own, or passed on from another file. */
const offers = (guard: string) =>
  new RegExp(
    `export (?:const ${guard}\\b|\\{[^}]*\\b${guard}\\b[^}]*\\})`,
    "u"
  );

/** A handler that starts with `fromHub`, imported from `from`. */
const guarded = (from: string) =>
  handler('yield* fromHub("mail");', `import { fromHub } from "${from}";`);

test("another worker's guard is a read of the caller, only from the entry that exports it", () => {
  assert.deepEqual(reads(guarded("messages/hub-only")), ["fromHub"]);
  assert.deepEqual(reads(guarded("elsewhere")), []);
});

test("every entry a worker offers a guard from is listed", () => {
  const offered = globSync("workers/*/package.json").flatMap((manifest) => {
    const { exports = {}, name } = Schema.decodeUnknownSync(Manifest)(
      JSON.parse(readFileSync(manifest, "utf-8"))
    );
    return Object.entries(exports).flatMap(([entry, source]) => {
      const text = readFileSync(
        nodePath.join(nodePath.dirname(manifest), source),
        "utf-8"
      );
      return [...GUARDS.keys()].flatMap((guard) =>
        offers(guard).test(text)
          ? [`${guard} ${nodePath.posix.join(name, entry)}`]
          : []
      );
    });
  });
  const listed = [...GUARDS].flatMap(([guard, entries]) =>
    entries.map((entry) => `${guard} ${entry}`)
  );
  assert.deepEqual(offered.toSorted(), listed.toSorted());
});

test("what is no read of this call's caller passes", () => {
  // A field of that name, with no invocation in the file.
  assert.deepEqual(
    callerReaders([
      file(
        'import { implement } from "iii-effect";\nimport { keep } from "./contracts.ts";\nexport const keepLive = implement(keep, (input) => save(input.caller));'
      ),
    ]).readers,
    []
  );
  // Whether there is an invocation at all is not who called.
  assert.deepEqual(
    reads(handler("if ((yield* CurrentInvocation) === undefined) {}")),
    []
  );
  // A called function of its own sees this worker as its caller, whoever called this one.
  const { readers } = callerReaders([
    file(
      `${EFFECT}export const otherLive = implement(other, () => Effect.gen(function* () { ${READ} }));\nexport const keepLive = implement(keep, () => call(other, {}));`
    ),
    file(
      'import { defineFunction } from "iii-effect/contract";\nexport const other = defineFunction({});\nexport const keep = defineFunction({});',
      "src/contracts.ts"
    ),
  ]);
  assert.deepEqual(
    readers.map(({ exported }) => exported),
    ["other"]
  );
  // A stand-in for tests serves another worker's contracts.
  assert.deepEqual(
    callerReaders([file(handler(READ).text, "src/testing.ts")]).readers,
    []
  );
});

test("a reading handler whose contract says nothing fails, naming the function and the fix", () => {
  const [problem, ...more] = callerBoundProblems([handler(READ)], contract());
  assert.deepEqual(more, []);
  assert.match(problem ?? "", /^shop::keep reads its caller/u);
  assert.match(problem ?? "", /src\/functions\.ts:\d+/u);
  assert.match(problem ?? "", /callerBound: true/u);
});

test("it passes once the contract says it, either way, or lets no other caller in", () => {
  for (const fields of [
    { callerBound: true },
    { callerBound: { no: "it only logs who asked" } },
    { callers: "app" },
    { private: true },
  ] as const) {
    assert.deepEqual(
      callerBoundProblems([handler(READ)], contract(fields)),
      [],
      JSON.stringify(fields)
    );
  }
});

test("a reading handler of a contract the worker does not export, and a file that does not parse, fail", () => {
  assert.match(
    callerBoundProblems([handler(READ)], [])[0] ?? "",
    /src\/contracts\.ts exports no contract keep/u
  );
  assert.match(
    callerBoundProblems([file(`${EFFECT}const = ;`)], contract())[0] ?? "",
    /does not parse/u
  );
});

test("an import under another name, and one through a namespace, is the same read", () => {
  const { readers } = callerReaders([
    file(
      'import { callerIs as only, implement } from "iii-effect";\nimport { keep } from "./contracts.ts";\nexport const a = implement(keep, () => Effect.gen(function* () { yield* only(isGate); }));'
    ),
    file(
      'import { implement } from "iii-effect";\nimport * as iii from "iii-effect";\nimport { keep } from "./contracts.ts";\nexport const b = implement(keep, () => Effect.gen(function* () { yield* iii.callerIs(isGate); }));\nexport const c = implement(keep, () => Effect.gen(function* () { return (yield* iii.CurrentInvocation)?.caller?.worker; }));',
      "src/namespace.ts"
    ),
    file(
      'import { CurrentInvocation as Now, implement } from "iii-effect";\nimport { fromHub as hubOnly } from "messages/hub-only";\nimport { keep } from "./contracts.ts";\nexport const d = implement(keep, () => Effect.gen(function* () { return (yield* Now)?.caller?.worker; }));\nexport const e = implement(keep, () => Effect.gen(function* () { yield* hubOnly("mail"); }));',
      "src/renamed.ts"
    ),
  ]);
  assert.deepEqual(
    readers.map((reader) => reader.reads),
    [
      "callerIs",
      "callerIs",
      ".caller of the invocation",
      ".caller of the invocation",
      "fromHub",
    ]
  );
});

const NO = { id: "shop::keep", why: "it only logs who asked", worker: "shop" };

test("a reason why the caller does not matter is listed, with the same words, and nothing is left over", () => {
  const said = contract({ callerBound: { no: NO.why } });
  assert.deepEqual(unboundProblems("shop", said, [NO]), []);
  assert.match(
    unboundProblems("shop", said, [])[0] ?? "",
    /^shop::keep says callerBound: \{ no: … \}, and scripts\/caller-bound-no\.json does not list it/u
  );
  // Another reason than the one a person read.
  const changed = unboundProblems("shop", said, [{ ...NO, why: "harmless" }]);
  assert.equal(changed.length, 2);
  for (const now of [contract(), contract({ callerBound: true })]) {
    assert.match(
      unboundProblems("shop", now, [NO])[0] ?? "",
      /lists shop::keep with a reason its contract does not give/u
    );
  }
  // Another worker's entry is that worker's to answer for.
  assert.deepEqual(unboundProblems("mail", [], [NO]), []);
});

test("a listed entry needs a worker that is there, an id and a reason", () => {
  assert.deepEqual(malformedUnbound([NO], ["shop"]), []);
  assert.equal(malformedUnbound([NO], ["mail"]).length, 1);
  assert.equal(malformedUnbound([{ ...NO, why: "" }], ["shop"]).length, 1);
  assert.equal(malformedUnbound([{ id: "x" }], ["shop"]).length, 1);
});
