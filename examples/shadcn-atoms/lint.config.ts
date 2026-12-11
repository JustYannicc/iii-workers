import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

// The repository's lint configuration (../../oxlint.config.ts), here because this example
// installs on its own and the repository's lint leaves it out. Not named oxlint.config.ts, which
// the repository's lint would read as a nested config; `pnpm lint` names it.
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
