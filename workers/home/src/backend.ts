// What a backend uses beside its contracts: the check that only the layer drives it. A backend's
// `act` runs whatever it is given, a lock's unlock included, and `reach` is what the layer judges
// that by; both start with `yield* fromLayer()`, so a call cannot go around the layer's rules by
// calling the backend directly. `act` is approvedBy home::actions::call-sensitive: the layer asked
// the person (or judged the call everyday), so `fromLayer()` is what keeps anyone else out, and
// check-worker holds `act`'s handler to start with it.
//
//   import { fromLayer } from "home/backend";
//   export const actLive = implement(home.act, (input) =>
//     Effect.gen(function* () { yield* fromLayer(); … }));
import { Effect } from "effect";
import { CurrentInvocation } from "iii-effect";

import { Refused } from "./contracts/errors.ts";
import { LAYER } from "./contracts/provider.ts";

/** Refuses unless the worker calling is the layer, as the engine names it. */
export const fromLayer = () =>
  Effect.gen(function* onlyTheLayer() {
    const invocation = yield* CurrentInvocation;
    return yield* invocation?.caller?.worker === LAYER
      ? Effect.void
      : Effect.fail(
          new Refused({
            reason: `only the ${LAYER} layer calls a backend's operations; call ${LAYER}::… instead`,
          })
        );
  });
