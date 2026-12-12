// The canary of `pnpm typecheck` (scripts/typecheck.ts): an Effect made and never run, which Effect's
// diagnostics must report as floatingEffect. When tsrs stops reporting it, the plugin did not load
// and the check fails, rather than saying Effect's diagnostics are clean. Not part of any package's
// own project; tsc and the package's tests never see it. It lives here because `effect` resolves here.
import { Effect } from "effect";

export const canary = () => {
  Effect.log("never run");
};
