import { Config, Effect } from "effect";
import { appCaller, callerIs, CurrentInvocation } from "iii-effect";

import manifest from "../package.json" with { type: "json" };

// Match serve's engine name: the connection name overrides the package name.
const self = Config.String("III_WORKER_NAME").pipe(
  Config.withDefault(""),
  Effect.map((name) => name.trim() || manifest.name),
  Effect.orElseSucceed(() => manifest.name)
);

export const canSeeAccountEmails = Effect.gen(function* checkAccountEmails() {
  // callerIs passes outside an invocation. Require one before it can grant access.
  if ((yield* CurrentInvocation) === undefined) {
    return false;
  }
  return yield* callerIs(appCaller(yield* self));
});
