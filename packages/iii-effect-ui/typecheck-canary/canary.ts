// The canary of `pnpm typecheck` (scripts/typecheck.ts) for pages, configured as a worker's
// ui/tsconfig.json is: on this package's tsconfig.page.json, iii's console config with
// tsconfig.effect.json beside it. An Effect made and never run, which Effect's diagnostics must
// report as floatingEffect; when tsrs stops reporting it, pages lost Effect's diagnostics and the
// check fails. Not part of the package's own project.
import * as Effect from "effect/Effect";

export const canary = () => {
  Effect.log("never run");
};
