// pnpm runs preResolution before an install fetches or writes anything. A plain `pnpm install` with
// nothing to do ends before it; one with --frozen-lockfile does not. It needs a Node on PATH that
// reads TypeScript, as package.json's engines do. A lifecycle script would not do:
// pnpm-workspace.yaml's silent reporter hides what one prints. pnpm-lock.yaml holds this file's
// checksum, so the check itself is in scripts/.
import { requireInstallSpace } from "./scripts/free-space.ts";

export const hooks = {
  preResolution: () => {
    requireInstallSpace("pnpm install");
  },
};
