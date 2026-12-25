// Test code cleans up in `afterAll` or `afterEach`, never on the process's `exit` or `beforeExit`:
// Vitest ends its test processes with SIGTERM, which skips both, so such a clean-up never runs and
// every run leaves its files behind. A program under `tests/` that a test starts as a process of
// its own does get its `exit`, unless it is killed; it is held to the same and uses `finally`.
import { readFileSync } from "node:fs";
import path from "node:path";

import { trackedTypeScript } from "./lint-directives.ts";
import { codeMask } from "./schema-number.ts";

/** Test code: `tests/`, `*.test.ts`, `testing.ts` and `testing/`. */
const TEST_CODE =
  /(?:^|\/)tests\/|\.test\.tsx?$|(?:^|\/)testing(?:\/|\.tsx?$)/u;

const ON_EXIT =
  /\bprocess\s*\.\s*(?:on|once|addListener|prependListener|prependOnceListener)\(\s*["'`](?:exit|beforeExit)["'`]/gu;

/** Each place in one file's text where test code waits for its own process to exit. */
export const onExit = (file: string, text: string): string[] => {
  if (!TEST_CODE.test(file)) {
    return [];
  }
  const found = [...text.matchAll(ON_EXIT)];
  if (found.length === 0) {
    return [];
  }
  const code = codeMask(text);
  return found.flatMap(({ index }) =>
    code[index] === true
      ? [
          `${file}:${text.slice(0, index).split("\n").length}: a clean-up on the process's exit does not run under Vitest, which ends its test processes with SIGTERM. Fix: afterAll or afterEach from vitest; in a program a test starts, finally`,
        ]
      : []
  );
};

/** The same in every tracked TypeScript file of the repository. */
export const exitCleanUpProblems = (root: string): string[] =>
  trackedTypeScript(root).flatMap((file) => {
    try {
      return onExit(file, readFileSync(path.join(root, file), "utf-8"));
    } catch {
      // Listed but deleted in the working tree.
      return [];
    }
  });
