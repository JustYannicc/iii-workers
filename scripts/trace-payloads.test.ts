import assert from "node:assert/strict";
import { test } from "node:test";

import { tracePayloadProblems, withoutOptOut } from "./trace-payloads.ts";

const entry = (text: string) => ({ path: "src/index.ts", text });
/** An entry that keeps payloads out, then `rest`: what each rule below is judged on. */
const privateEntry = (rest: string) =>
  entry(
    `import "iii-effect/private";\nimport { Layer } from "effect";\n${rest}`
  );
const OPT_OUT =
  "// Trace payloads stay on: a greeting and a name are all its functions take and return.";

await test("a worker that imports the helper first passes", () => {
  assert.deepEqual(
    tracePayloadProblems([
      privateEntry("runMain(worker);"),
      {
        path: "src/check.ts",
        text: 'import { payloadsOffTraces } from "iii-effect/private";',
      },
    ]),
    []
  );
});

await test("an entry whose first import is the helper's reader passes too", () => {
  assert.deepEqual(
    tracePayloadProblems([
      entry(
        '// Why.\nimport {\n  payloadsOffTraces,\n} from "iii-effect/private";\nimport { Layer } from "effect";\nrunMain(worker);'
      ),
    ]),
    []
  );
});

await test("a worker that leaves the helper out is named: payloads are off by default", () => {
  const problems = tracePayloadProblems([
    entry('import { Layer } from "effect";\nrunMain(worker);'),
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /does not import iii-effect\/private first/u);
  assert.match(problems[0] ?? "", /Trace payloads stay on: <why>/u);
});

await test("the helper imported after another import, or only elsewhere, is named", () => {
  for (const files of [
    [entry('import { Layer } from "effect";\nimport "iii-effect/private";')],
    [entry('import type { X } from "iii-effect/private";\nrunMain(worker);')],
    [
      entry('import { Layer } from "effect";'),
      { path: "src/private.ts", text: 'import "iii-effect/private";' },
    ],
  ]) {
    const problems = tracePayloadProblems(files);
    assert.equal(problems.length, 1);
    assert.match(
      problems[0] ?? "",
      /does not import iii-effect\/private first/u
    );
  }
});

await test("a worker that says why it leaves payloads on passes", () => {
  assert.deepEqual(
    tracePayloadProblems([
      entry(`${OPT_OUT}\nimport { Layer } from "effect";\nrunMain(worker);`),
    ]),
    []
  );
});

await test("leaving payloads on without a reason, or while importing the helper, is named", () => {
  const bare = tracePayloadProblems([
    entry('// Trace payloads stay on: none.\nimport { Layer } from "effect";'),
  ]);
  assert.equal(bare.length, 1);
  assert.match(bare[0] ?? "", /without saying why/u);
  const both = tracePayloadProblems([
    entry(`${OPT_OUT}\nimport "iii-effect/private";`),
  ]);
  assert.equal(both.length, 1);
  assert.match(both[0] ?? "", /keep one/u);
});

await test("every way of setting or reading the switch by hand is named, with its line", () => {
  const forms = [
    'process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";',
    'process.env.III_DISABLE_TRACE_PAYLOADS ||= "1";',
    'process.env.III_DISABLE_TRACE_PAYLOADS = "1";',
    'process.env["III_DISABLE_TRACE_PAYLOADS"] = "1";',
    'if (process.env.III_DISABLE_TRACE_PAYLOADS !== "1") {',
    "const { III_DISABLE_TRACE_PAYLOADS } = process.env;",
    'const off = yield* Config.string("III_DISABLE_TRACE_PAYLOADS");',
    'env.III_DISABLE_TRACE_PAYLOADS ??= "1";',
    "delete process.env.III_DISABLE_TRACE_PAYLOADS;",
    'Object.assign(process.env, { III_DISABLE_TRACE_PAYLOADS: "1" });',
    'Reflect.set(process.env, "III_DISABLE_TRACE_PAYLOADS", "1");',
    'const { III_DISABLE_TRACE_PAYLOADS = "1" } = process.env;',
    'const KEY = "III_DISABLE_TRACE_PAYLOADS";',
  ];
  for (const form of forms) {
    const [problem, ...rest] = tracePayloadProblems([privateEntry(form)]);
    assert.deepEqual(rest, [], form);
    assert.match(problem ?? "", /^src\/index\.ts:3 sets or reads/u, form);
    assert.match(problem ?? "", /import "iii-effect\/private";/u, form);
  }
});

await test("a form a formatter wraps over lines is named at its first line", () => {
  const wrapped = [
    "const {\n  III_DISABLE_TRACE_PAYLOADS,\n  III_URL,\n} = process.env;",
    'const off = yield* Config.boolean(\n  "III_DISABLE_TRACE_PAYLOADS"\n);',
    'Object.assign(process.env, {\n  III_DISABLE_TRACE_PAYLOADS: "1",\n});',
  ];
  for (const form of wrapped) {
    const problems = tracePayloadProblems([privateEntry(form)]);
    assert.equal(problems.length, 1, form);
    assert.match(problems[0] ?? "", /^src\/index\.ts:3 sets or reads/u, form);
  }
});

await test("prose that names the switch is left alone", () => {
  assert.deepEqual(
    tracePayloadProblems([
      privateEntry(
        [
          '// process.env.III_DISABLE_TRACE_PAYLOADS ??= "1" lets the environment decide.',
          " * set process.env.III_DISABLE_TRACE_PAYLOADS in the database worker",
          'const names = ["III_DISABLE_TRACE_PAYLOADS"];',
          'const hint = "start it with III_DISABLE_TRACE_PAYLOADS=1";',
          'const isSwitch = name === "III_DISABLE_TRACE_PAYLOADS";',
          // A child process's own switch, and a comment after code.
          'spawn(cmd, { env: { ...process.env, III_DISABLE_TRACE_PAYLOADS: "1" } });',
          "run(); // process.env.III_DISABLE_TRACE_PAYLOADS stays as the helper set it",
        ].join("\n")
      ),
    ]),
    []
  );
});

await test("a template's opt-out becomes the helper's import in a copy", () => {
  const copy = withoutOptOut(
    `${OPT_OUT}\n// pnpm new-worker turns this line into the import.\nimport { Layer } from "effect";\nrunMain(worker);`
  );
  assert.equal(
    copy,
    `// Keeps every function's input and output out of the engine's traces, whatever the environment says.\nimport "iii-effect/private";\nimport { Layer } from "effect";\nrunMain(worker);`
  );
  assert.deepEqual(tracePayloadProblems([entry(copy)]), []);
});
