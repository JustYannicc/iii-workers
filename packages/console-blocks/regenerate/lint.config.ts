import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

// The repository's lint configuration (../../../oxlint.config.ts), here because this folder
// installs on its own and the repository's lint leaves it out. Not named oxlint.config.ts, which
// the repository's lint would read as a nested config; `pnpm lint` names it.
export default defineConfig({
  env: core.env,
  extends: [core],
  ignorePatterns: core.ignorePatterns,
  options: { typeAware: true },
});
