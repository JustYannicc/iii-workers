import assert from "node:assert/strict";
import { test } from "node:test";

import { runnersFor, runnersOf } from "./test-runners.ts";
import { toVitest } from "./to-vitest-transform.ts";
import { vitestCommand } from "./to-vitest.ts";

// Built, so neither this file's runner nor its check reads the fixtures as an import of its own.
const NODE_TEST = ["node", "test"].join(":");
const from = (names: string) => `import { ${names} } from "${NODE_TEST}";`;
const lines = (...each: string[]) => each.join("\n");

await test("the import moves, after and before take Vitest's names, and every test loses its await", () => {
  const before = lines(
    from("after, test"),
    "",
    'await test("one", async (t) => {',
    "  t.after(() => undefined);",
    "});",
    "after(() => undefined);"
  );
  const { text, manual } = toVitest(before, "a.test.ts");
  assert.deepEqual(manual, []);
  assert.equal(
    text,
    lines(
      'import { afterAll, test } from "vitest";',
      "",
      'test("one", async (t) => {',
      "  t.onTestFinished(() => undefined);",
      "});",
      "afterAll(() => undefined);"
    )
  );
  assert.deepEqual(toVitest(text, "a.test.ts"), { manual: [], text });
});

await test("a helper that awaited test is no longer async, and nor are the awaits of its calls", () => {
  const before = lines(
    from("test"),
    "const each = async (name: string): Promise<void> => {",
    "  await test(name, () => undefined);",
    "};",
    'await each("a");',
    "for (const name of names) {",
    "  // oxlint-disable-next-line no-await-in-loop -- node:test runs top-level tests one after another",
    "  await test(name, () => undefined);",
    "}"
  );
  const { text, manual } = toVitest(before, "a.test.ts");
  assert.deepEqual(manual, []);
  assert.equal(
    text,
    lines(
      'import { test } from "vitest";',
      "const each = (name: string): void => {",
      "  test(name, () => undefined);",
      "};",
      'each("a");',
      "for (const name of names) {",
      "  test(name, () => undefined);",
      "}"
    )
  );
});

await test("an awaited Promise.all over map that only registers tests becomes a loop", () => {
  const before = lines(
    from("test"),
    "await Promise.all(",
    "  cases.map(async (each) => {",
    "    await test(each.name, () => undefined);",
    "  })",
    ");"
  );
  assert.equal(
    toVitest(before, "a.test.ts").text,
    lines(
      'import { test } from "vitest";',
      "for (const each of cases) {",
      "    test(each.name, () => undefined);",
      "  }"
    )
  );
});

await test("a map callback with a return of its own stays a callback, and is left for a person", () => {
  const before = lines(
    from("test"),
    "await Promise.all(",
    "  cases.map(async (each) => {",
    "    if (each.skip) return;",
    "    await test(each.name, () => undefined);",
    "  })",
    ");"
  );
  const { text, manual } = toVitest(before, "a.test.ts");
  assert.ok(text.includes("cases.map((each) => {"), text);
  assert.deepEqual(manual, [
    "3: a callback that registers tests is no longer async; check its caller",
  ]);
});

await test("a value computed after a test is left for a person; a literal is not", () => {
  const before = lines(
    from("test"),
    'await test("bumps", () => undefined);',
    "const seen = count;",
    'const name = "fixed";',
    'await test("reads", () => undefined);'
  );
  assert.deepEqual(toVitest(before, "a.test.ts").manual, [
    "3: top-level code after a test: Vitest runs it before every test",
  ]);
});

await test("a header comment on the import keeps a blank line under it", () => {
  const before = lines("// What this file tests.", from("test"), "");
  assert.equal(
    toVitest(before, "a.test.ts").text,
    lines("// What this file tests.", "", 'import { test } from "vitest";', "")
  );
});

await test("what has no Vitest form of its own is left for a person, by line", () => {
  const before = lines(
    from("test"),
    'await test("a", (t) => {',
    '  t.diagnostic("costs");',
    "});",
    'await test("b", { skip: "no lsof" }, () => undefined);',
    "await server.close();"
  );
  assert.deepEqual(toVitest(before, "a.test.ts").manual, [
    "3: context.diagnostic(…) is `await context.annotate(…)`",
    "5: the option skip: Vitest's differs",
    "6: top-level code after a test: Vitest runs it before every test",
  ]);
});

await test("a file that does not import node:test comes back as it was", () => {
  const text = lines('import { test } from "vitest";', 'test("a", () => {});');
  assert.deepEqual(toVitest(text, "a.test.ts"), { manual: [], text });
});

await test("a package's test script runs Vitest on the root's config, from its folder", () => {
  assert.equal(
    vitestCommand("workers/greeter"),
    "vitest run --config ../../vitest.config.ts"
  );
});

await test("each test file has one runner, read from the package's test script", () => {
  const node = runnersOf('node --test "tests/*.test.ts"');
  const vitest = runnersOf("vitest run --config ../../vitest.config.ts");
  const both = runnersOf(
    'vitest run --config ../../vitest.config.ts && node --test "tests/*.test.ts"'
  );
  assert.deepEqual(runnersFor(node, "tests/a.test.ts"), ["node --test"]);
  assert.deepEqual(runnersFor(node, "tests/deeper/a.test.ts"), []);
  assert.deepEqual(runnersFor(vitest, "tests/deeper/a.test.ts"), ["vitest"]);
  assert.deepEqual(runnersFor(both, "tests/a.test.ts"), [
    "vitest",
    "node --test",
  ]);
  assert.deepEqual(runnersFor(runnersOf("vitest run"), "src/a.test.tsx"), [
    "vitest",
  ]);
});
