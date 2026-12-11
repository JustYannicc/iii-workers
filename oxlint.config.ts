import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

export default defineConfig({
  env: core.env,
  extends: [core],
  // The examples install on their own (pnpm-workspace.yaml leaves them out), so their types are
  // not here to lint against; each lints itself with its own config in CI.
  ignorePatterns: [...core.ignorePatterns, "examples/**"],
  options: { typeAware: true },
  rules: {
    // Effect's error classes come from factories (`Schema.TaggedError<E>()("E", …)`), which this rule takes for a throw.
    "unicorn/throw-new-error": "off",
  },
});
