import { expect, test } from "vitest";

import { onExit } from "./exit-clean-up.ts";

const cleanUp = 'const made = [];\nprocess.once("exit", () => remove(made));\n';

test("test code may not clean up on its process's exit", () => {
  for (const file of [
    "workers/notes/tests/notes.test.ts",
    "workers/notes/tests/support/vault.ts",
    "workers/notes/src/testing.ts",
    "workers/notes/src/testing/server.ts",
    "scripts/pack.test.ts",
  ]) {
    expect(onExit(file, cleanUp)).toEqual([
      expect.stringContaining(
        `${file}:2: a clean-up on the process's exit does not run`
      ),
    ]);
  }
  expect(
    onExit("tests/a.test.ts", "process\n  .on('beforeExit', stop)")
  ).toHaveLength(1);
});

test("a worker, a script and another process's exit are left alone, and so are words about it", () => {
  expect(onExit("workers/notes/src/startup.ts", cleanUp)).toEqual([]);
  expect(onExit("workers/notes/live/events.ts", cleanUp)).toEqual([]);
  expect(onExit("tests/a.test.ts", 'child.once("exit", done);')).toEqual([]);
  expect(onExit("tests/a.test.ts", '// not process.once("exit", …)')).toEqual(
    []
  );
  expect(
    onExit("tests/a.test.ts", 'const text = `process.on("exit")`;')
  ).toEqual([]);
});
