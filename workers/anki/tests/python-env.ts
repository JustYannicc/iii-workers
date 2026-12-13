// Whether the tests can run Anki's Python, and uv. They need python/.venv (or ANKI_PYTHON): the
// package's test script makes it first when uv is on the PATH. Without it, the tests that need it
// are skipped with one line saying how to make it; in CI, which always makes it, a missing
// environment fails the run instead of skipping.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { test } from "vitest";

import { machine, pythonCommand } from "../src/machine.ts";

const found = (command: string) => {
  if (command.includes("/")) {
    return existsSync(command);
  }
  try {
    execFileSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const HOW =
  "make it with `pnpm --filter anki python` (needs uv), or name one in ANKI_PYTHON";

/**
 * Why Anki's Python cannot run here, or undefined when it can: the interpreter must be there and
 * import Anki's library, so a half-made environment is named, not met halfway through a suite.
 */
export const pythonMissing = (): string | undefined => {
  const { python } = machine();
  const [command = ""] = python;
  if (!found(command)) {
    return `no Python with Anki's library at ${command}: ${HOW}`;
  }
  const [program, args] = pythonCommand(python, [
    "-c",
    "import anki.collection",
  ]);
  try {
    execFileSync(program, args, { stdio: "ignore" });
    return undefined;
  } catch {
    return `${command} cannot import Anki's library (anki.collection): ${HOW}`;
  }
};

/** Why uv cannot run here, or undefined when it can. */
export const uvMissing = (): string | undefined =>
  found("uv") ? undefined : "uv is not on the PATH: https://docs.astral.sh/uv/";

/**
 * Runs `suite` when nothing is missing; otherwise one skipped test saying what, or, in CI, a
 * failed one.
 */
export const needs = async (
  name: string,
  missing: string | undefined,
  suite: () => void | Promise<void>
) => {
  if (missing === undefined) {
    await suite();
  } else if (process.env.CI === undefined) {
    test(name, (context) => {
      context.skip(missing);
    });
  } else {
    test(name, () => {
      throw new Error(
        `${missing} (CI builds it before the tests; it must be there)`
      );
    });
  }
};
