import assert from "node:assert/strict";
import { test } from "node:test";

import { tracePayloadProblems } from "./trace-payloads.ts";

const entry = (text: string) => ({ path: "src/index.ts", text });

await test("a worker that imports the helper at its entry passes", () => {
  assert.deepEqual(
    tracePayloadProblems([
      entry('import "iii-effect/private";\nimport { Layer } from "effect";'),
      {
        path: "src/check.ts",
        text: 'import { payloadsOffTraces } from "iii-effect/private";',
      },
    ]),
    []
  );
});

await test("an entry that imports the helper for its reader passes too", () => {
  assert.deepEqual(
    tracePayloadProblems([
      entry(
        'import {\n  payloadsOffTraces,\n} from "iii-effect/private";\nrunMain(worker);'
      ),
    ]),
    []
  );
});

await test("a worker that never mentions the switch passes", () => {
  assert.deepEqual(tracePayloadProblems([entry("runMain(worker);")]), []);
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
    const [problem, ...rest] = tracePayloadProblems([
      entry(`import { Layer } from "effect";\n${form}`),
    ]);
    assert.deepEqual(rest, [], form);
    assert.match(problem ?? "", /^src\/index\.ts:2 sets or reads/u, form);
    assert.match(problem ?? "", /import "iii-effect\/private";/u, form);
  }
});

await test("a form a formatter wraps over lines is named at its first line", () => {
  const wrapped = [
    "const {\n  III_DISABLE_TRACE_PAYLOADS,\n  III_URL,\n} = process.env;",
    'const off = yield* Config.boolean(\n  "III_DISABLE_TRACE_PAYLOADS"\n);',
  ];
  for (const form of wrapped) {
    const problems = tracePayloadProblems([
      entry(`import { Layer } from "effect";\n${form}`),
    ]);
    assert.equal(problems.length, 1, form);
    assert.match(problems[0] ?? "", /^src\/index\.ts:2 sets or reads/u, form);
  }
});

await test("prose that names the switch is left alone", () => {
  assert.deepEqual(
    tracePayloadProblems([
      entry(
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

await test("the helper imported away from the entry is named", () => {
  const problems = tracePayloadProblems([
    entry("runMain(worker);"),
    { path: "src/private.ts", text: 'import "iii-effect/private";' },
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /not by src\/index\.ts/u);
});
