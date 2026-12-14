import assert from "node:assert/strict";

import { test } from "vitest";

import { swallowedSites } from "./swallowed-loops-scan.ts";
import type { Site } from "./swallowed-loops-scan.ts";
import { growth, siteProblems } from "./swallowed-loops.ts";

const HEADER = `import { Effect, Schedule, Stream } from "effect";
import {
  call,
  implement,
  reconnects,
  saidOnce,
  sayingChanges,
} from "iii-effect";
import { changes } from "iii-effect-adapters/changes";
import { schedule } from "iii-effect-adapters/schedule";
import { look } from "./contracts.ts";
`;

/** The swallows found in a worker whose `src/index.ts` is the header and `body`. */
const swallows = (body: string, more: { path: string; text: string }[] = []) =>
  swallowedSites([
    { path: "src/index.ts", text: `${HEADER}${body}\n` },
    { path: "src/contracts.ts", text: CONTRACTS },
    ...more,
  ]).sites.map((site) => site.swallow);

/** The line of `Effect.ignore` in the opt-out test's pipe: after the header, the pipe and the comment. */
const IGNORE_LINE = HEADER.split("\n").length + 2;

const CONTRACTS = `import { defineFunction } from "iii-effect/contract";
export const look = defineFunction({ id: "w::look" });
export const other = defineFunction({ id: "w::other" });
`;

const IGNORED = "call(look, {}).pipe(Effect.ignore)";

test("each repeating form holds what runs on every turn", () => {
  const forms = [
    `export const a = ${IGNORED}.pipe(Effect.forever);`,
    `export const a = call(look, {}).pipe(Effect.ignore, Effect.repeat(Schedule.spaced("1 minute")));`,
    `export const a = ${IGNORED}.pipe(Effect.schedule(Schedule.spaced("1 minute")));`,
    `export const a = Effect.forever(${IGNORED});`,
    `export const a = Effect.repeat(${IGNORED}, Schedule.spaced("1 minute"));`,
    `export const a = Effect.schedule(${IGNORED}, Schedule.spaced("1 minute"));`,
    `export const a = schedule({ cron: "* * * * *", id: "w::tick" }, () => ${IGNORED});`,
    `export const a = reconnects.pipe(Stream.runForEach(() => ${IGNORED}));`,
    `const back = reconnects.pipe(Stream.map(() => 1));\nexport const a = Stream.runForEach(back, () => ${IGNORED});`,
    `export const a = Stream.runForEach(Stream.tick("1 minute"), () => ${IGNORED});`,
    `export const a = Effect.gen(function* run() {\n  for (;;) {\n    yield* ${IGNORED};\n  }\n});`,
    `export const a = Effect.gen(function* run() {\n  while (true) {\n    yield* ${IGNORED};\n  }\n});`,
    `export const a = changes({ event: look, poll: () => ${IGNORED} });`,
  ];
  for (const form of forms) {
    assert.deepEqual(swallows(form), ["Effect.ignore"], form);
  }
});

test("what does not repeat holds nothing: a retry, a plain run, a stream of something else, a loop outside Effect.gen", () => {
  const forms = [
    `export const a = ${IGNORED}.pipe(Effect.retry(Schedule.spaced("1 minute")));`,
    `export const a = ${IGNORED};`,
    `export const a = Stream.runForEach(Stream.make(1, 2), () => ${IGNORED});`,
    `export const a = async () => {\n  for (;;) {\n    await Effect.runPromise(${IGNORED});\n  }\n};`,
    // The loop's own failure, swallowed once after it ends, is no failure of a turn.
    `export const a = call(look, {}).pipe(Effect.forever, Effect.ignore);`,
  ];
  for (const form of forms) {
    assert.deepEqual(swallows(form), [], form);
  }
});

test("each swallow form counts", () => {
  const forms = new Map([
    ["Effect.ignore", "Effect.ignore"],
    ["Effect.ignore()", "Effect.ignore"],
    ["Effect.option", "Effect.option"],
    ["Effect.orElseSucceed(() => 0)", "Effect.orElseSucceed"],
    ["Effect.orElse(() => Effect.void)", "Effect.orElse"],
    ["Effect.orElse(() => Effect.succeed(1))", "Effect.orElse"],
    ["Effect.catch(() => Effect.void)", "Effect.catch"],
    [
      'Effect.catchTag("CallFailed", () => Effect.succeed(null))',
      "Effect.catchTag",
    ],
    ["Effect.catchTags({ CallFailed: () => Effect.void })", "Effect.catchTags"],
    ["Effect.catchCause(() => Effect.void)", "Effect.catchCause"],
    ["Effect.catchAll(() => 0)", "Effect.catchAll"],
    ["Effect.catch(() => {})", "Effect.catch"],
  ]);
  for (const [step, name] of forms) {
    assert.deepEqual(
      swallows(
        `export const a = call(look, {}).pipe(${step}).pipe(Effect.forever);`
      ),
      [name],
      step
    );
  }
  assert.deepEqual(
    swallows(
      "export const a = Effect.ignore(call(look, {})).pipe(Effect.forever);"
    ),
    ["Effect.ignore"]
  );
  assert.deepEqual(
    swallows(
      "export const a = Effect.option(call(look, {})).pipe(Effect.forever);"
    ),
    ["Effect.option"]
  );
  assert.deepEqual(
    swallows(
      "export const a = Effect.catch(call(look, {}), () => Effect.void).pipe(Effect.forever);"
    ),
    ["Effect.catch"]
  );
});

test("a swallow in a pipe around the call counts, and one of nothing that calls does not", () => {
  assert.deepEqual(
    swallows(
      "export const a = Effect.gen(function* one() {\n  yield* call(look, {});\n}).pipe(Effect.ignore, Effect.forever);"
    ),
    ["Effect.ignore"]
  );
  assert.deepEqual(
    swallows(
      'export const a = Effect.fail("x").pipe(Effect.ignore, Effect.forever);'
    ),
    []
  );
});

test("a call is followed through the worker's own names, files and contracts", () => {
  assert.deepEqual(
    swallows(
      `const keep = () => ${IGNORED};\nexport const a = Effect.forever(keep());`
    ),
    ["Effect.ignore"]
  );
  assert.deepEqual(
    swallows(
      "import { keep } from './keep.ts';\nexport const a = Effect.forever(keep);",
      [
        {
          path: "src/keep.ts",
          text: `import { Effect } from "effect";\nimport { call } from "iii-effect";\nimport { look } from "./contracts.ts";\nexport const keep = ${IGNORED};\n`,
        },
      ]
    ),
    ["Effect.ignore"]
  );
  // The loop calls the worker's own function; its handler swallows a call.
  assert.deepEqual(
    swallows(
      `import { other } from "./contracts.ts";\nexport const live = implement(look, () => call(other, {}).pipe(Effect.ignore));\nexport const a = Effect.forever(call(look, {}));`
    ),
    ["Effect.ignore"]
  );
});

test("a failure said before the swallow passes: a tap, or a handler that logs", () => {
  assert.deepEqual(
    swallows(
      "export const a = call(look, {}).pipe(Effect.tapError((e) => Effect.logWarning(e.message)), Effect.ignore, Effect.forever);"
    ),
    []
  );
  assert.deepEqual(
    swallows(
      "export const a = call(look, {}).pipe(Effect.tapCause(Effect.logWarning), Effect.option, Effect.forever);"
    ),
    []
  );
  assert.deepEqual(
    swallows(
      "export const a = call(look, {}).pipe(Effect.catch((e) => Effect.logWarning(e.message)), Effect.forever);"
    ),
    []
  );
  assert.deepEqual(
    swallows(
      'export const a = call(look, {}).pipe(Effect.ignore({ log: "Warn" }), Effect.forever);'
    ),
    []
  );
});

test("iii-effect's sayingChanges says the failure, before the swallow or around what it swallows", () => {
  assert.deepEqual(
    swallows(
      'export const a = call(look, {}).pipe(sayingChanges("look"), Effect.ignore, Effect.forever);'
    ),
    []
  );
  assert.deepEqual(
    swallows(
      'export const a = Effect.forever(Effect.ignore(sayingChanges("look")(call(look, {}))));'
    ),
    []
  );
  // Only iii-effect's: a function of the worker's by that name that says nothing is no tap.
  const own = swallowedSites([
    {
      path: "src/index.ts",
      text: `import { Effect } from "effect";
import { call } from "iii-effect";
import { look } from "./contracts.ts";
const sayingChanges = (what: string) => <A>(effect: A) => effect;
export const a = call(look, {}).pipe(sayingChanges("look"), Effect.ignore, Effect.forever);
`,
    },
    { path: "src/contracts.ts", text: CONTRACTS },
  ]).sites.map((site) => site.swallow);
  assert.deepEqual(own, ["Effect.ignore"]);
});

test("iii-effect's saidOnce says the failure, and what is swallowed after it went through it", () => {
  assert.deepEqual(
    swallows(
      'export const a = call(look, {}).pipe(saidOnce("look"), Effect.forever);'
    ),
    []
  );
  assert.deepEqual(
    swallows(
      'const looked = call(look, {}).pipe(saidOnce("look"));\nexport const a = Effect.forever(looked.pipe(Effect.option));'
    ),
    []
  );
  assert.deepEqual(
    swallows(
      'export const a = Effect.forever(Effect.option(saidOnce("look")(call(look, {}))));'
    ),
    []
  );
});

test("a failure said by a helper of the worker's, or by the pipe of what is swallowed, passes", () => {
  const saying =
    "const saying = (what) => (effect) => effect.pipe(Effect.tapError((e) => Effect.logWarning(what + e.message)));\n";
  assert.deepEqual(
    swallows(
      `${saying}export const a = call(look, {}).pipe(saying("look"), Effect.ignore, Effect.forever);`
    ),
    []
  );
  assert.deepEqual(
    swallows(
      `${saying}const learn = call(look, {}).pipe(saying("look"));\nexport const a = reconnects.pipe(Stream.runForEach(() => Effect.ignore(learn)));`
    ),
    []
  );
  // A helper that says nothing is no tap.
  assert.deepEqual(
    swallows(
      "const quiet = (effect) => effect.pipe(Effect.map(() => 1));\nexport const a = call(look, {}).pipe(quiet, Effect.ignore, Effect.forever);"
    ),
    ["Effect.ignore"]
  );
});

test("the opt-out line lets a swallow be when it says why, and fails when it says nothing", () => {
  const optedOut = swallowedSites([
    {
      path: "src/index.ts",
      text: `${HEADER}export const a = call(look, {}).pipe(\n  // Swallowed on purpose: the next turn asks again and the status says it.\n  Effect.ignore,\n  Effect.forever\n);\n`,
    },
  ]).sites;
  assert.deepEqual(optedOut, []);
  const empty = swallowedSites([
    {
      path: "src/index.ts",
      text: `${HEADER}export const a = call(look, {}).pipe(\n  // Swallowed on purpose:\n  Effect.ignore,\n  Effect.forever\n);\n`,
    },
  ]).sites;
  assert.deepEqual(empty, [
    {
      emptyReason: true,
      file: "src/index.ts",
      line: IGNORE_LINE,
      swallow: "Effect.ignore",
    },
  ]);
  assert.match(
    siteProblems("workers/w", empty, new Map()).join("\n"),
    new RegExp(
      `src/index\\.ts:${IGNORE_LINE}: "// Swallowed on purpose:" above Effect\\.ignore gives no reason`,
      "u"
    )
  );
  // An empty reason is never counted by the list.
  assert.equal(
    siteProblems("workers/w", empty, new Map([["workers/w/src/index.ts", 1]]))
      .length,
    2
  );
});

const site = (line: number): Site => ({
  emptyReason: false,
  file: "src/poll.ts",
  line,
  swallow: "Effect.ignore",
});

test("the list holds each file's count exactly, and names the fix", () => {
  const listed = new Map([["workers/w/src/poll.ts", 1]]);
  assert.deepEqual(siteProblems("workers/w", [site(3)], listed), []);
  const over = siteProblems("workers/w", [site(3), site(9)], listed);
  assert.equal(over.length, 2);
  assert.match(
    over[0] ?? "",
    /src\/poll\.ts:3: .*sayingChanges\("<what it is>"\).*saidOnce/u
  );
  assert.match(
    siteProblems("workers/w", [], listed)[0] ?? "",
    /counts 1 for workers\/w\/src\/poll\.ts, which has 0\. Fix: lower it to 0 \(take the file off\)/u
  );
  // Another worker's entries are not this one's.
  assert.deepEqual(
    siteProblems("workers/v", [], new Map([["workers/vw/src/a.ts", 1]])),
    []
  );
});

test("the list only shrinks", () => {
  const before = new Map([["workers/w/src/poll.ts", 2]]);
  assert.deepEqual(growth(before, new Map([["workers/w/src/poll.ts", 1]])), []);
  assert.deepEqual(growth(before, new Map()), []);
  assert.match(
    growth(before, new Map([["workers/w/src/poll.ts", 3]]))[0] ?? "",
    /went from 2 to 3/u
  );
  assert.match(
    growth(before, new Map([["workers/v/src/a.ts", 1]]))[0] ?? "",
    /was added to scripts\/swallowed-loops\.json, which only shrinks/u
  );
});
