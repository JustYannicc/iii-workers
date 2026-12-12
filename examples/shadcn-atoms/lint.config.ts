import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import shadcn from "ultracite/oxlint/shadcn";

// The repository's lint configuration (../../oxlint.config.ts), here because this example
// installs on its own and the repository's lint leaves it out. Not named oxlint.config.ts, which
// the repository's lint would read as a nested config; `pnpm lint` names it.
export default defineConfig({
  env: core.env,
  extends: [core],
  ignorePatterns: core.ignorePatterns,
  jsPlugins: [...(shadcn.jsPlugins ?? [])],
  options: { typeAware: true },
  // Ultracite's design-system rules (its shadcn preset) on this package's own components and
  // tests: they read shadcn's components and theme where the `ui` alias points
  // (`src/generated/ui`, which ultracite's `generated` ignore leaves as shadcn's CLI wrote it).
  overrides: [
    {
      files: ["src/components/**", "tests/**"],
      rules: shadcn.rules,
    },
  ],
  rules: {
    // Effect's error classes come from factories (`Schema.TaggedError<E>()("E", …)`), which this rule takes for a throw.
    "unicorn/throw-new-error": "off",
  },
});
