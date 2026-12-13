// A Vitest reporter, beside the default one (vitest.config.ts): after every run it prints each test
// that took longer than `slowTestThreshold`, one line each, so a test drifting towards the timeout
// is seen while it still passes. With SLOW_TESTS_FILE set (CI's test jobs), it also appends those
// lines to that file, which a later step prints for the whole shard.
import { appendFileSync } from "node:fs";
import path from "node:path";

import type { Reporter, TestModule } from "vitest/node";

const root = path.resolve(import.meta.dirname, "..");

/** `<package> > <file> > <test> <ms> ms`, for every test over the threshold. */
export const slowLines = (modules: readonly TestModule[]): string[] => {
  const where = path.relative(root, process.cwd()) || ".";
  return modules.flatMap((module) =>
    [...module.children.allTests()].flatMap((test) => {
      const { duration, slow } = test.diagnostic() ?? {
        duration: 0,
        slow: false,
      };
      return slow
        ? [
            `${where} > ${path.relative(process.cwd(), module.moduleId)} > ${test.fullName} ${Math.round(duration)} ms`,
          ]
        : [];
    })
  );
};

export const slowTests: Reporter = {
  onTestRunEnd: (modules) => {
    const lines = slowLines(modules);
    if (lines.length === 0) {
      return;
    }
    process.stdout.write(
      `\nSlow tests (over the slow threshold):\n${lines.map((line) => `  ${line}`).join("\n")}\n`
    );
    const file = process.env.SLOW_TESTS_FILE;
    if (file !== undefined && file !== "") {
      appendFileSync(file, `${lines.join("\n")}\n`);
    }
  },
};
