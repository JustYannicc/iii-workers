import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

export default defineConfig({
  env: core.env,
  extends: [core],
  ignorePatterns: core.ignorePatterns,
  options: { typeAware: true },
  rules: {
    // Effect's error classes come from factories (`Schema.TaggedError<E>()("E", …)`), which this rule takes for a throw.
    "unicorn/throw-new-error": "off",
  },
});
