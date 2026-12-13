// Vitest, for every package whose `test` script is `vitest run --config ../../vitest.config.ts`.
// Vitest 5 reads a config only from the folder it starts in, so each package names this one and
// runs in its own folder: that folder is Vitest's root and the tests' working directory, as it
// was under `node --test`. Each test file runs in a process of its own (`forks`, `isolate`), so
// what one file sets at load (the environment, iii-effect/private, signal handlers, child
// processes) stays in it.
import path from "node:path";

import { defineConfig } from "vitest/config";

import { slowTests } from "./scripts/slow-tests.ts";

export default defineConfig({
  test: {
    // A package's tests; at the root, the tests of scripts/.
    include: ["tests/**/*.test.ts", "scripts/*.test.ts"],
    isolate: true,
    pool: "forks",
    // Every run prints the tests over 5 s (scripts/slow-tests.ts), so the ones that sit near the
    // ceiling below stay in view and get faster one by one.
    reporters: ["default", slowTests],
    slowTestThreshold: 5000,
    // One ceiling for every test, the counted allowance of landmines' no-flake-masking: node:test
    // had none, and waitFor gives up at 30 s. A test of its own gets no timeout above it.
    testTimeout: 30_000,
  },
  // What Vite's transform reads from a tsconfig, read from the root's for every file. The nearest
  // tsconfig of a file reached through a package's symlink (a page's ui/tsconfig.json, extending
  // iii-effect-ui/tsconfig.page.json) would resolve its own `extends` from the link, not the
  // package, and miss. The root's keeps imports as written, as Node's type stripping does.
  tsconfig: path.join(import.meta.dirname, "tsconfig.base.json"),
});
