// What a library uses beside its contracts: the check that only the photos layer changes an album
// through it. photos::albums::add and ::remove ask the person, and the library's own functions
// behind them ask nobody again (`approvedBy`), so a caller that came another way would act without
// that approval. Such a handler starts with `yield* fromLayer()`.
//
//   import { fromLayer } from "photos/layer-only";
import { Effect } from "effect";
import { CurrentInvocation } from "iii-effect";

import { LibraryRefused } from "./shapes.ts";

const LAYER = "photos";

/** Refuses unless the worker calling is the photos layer, as the engine names it. */
export const fromLayer = () =>
  Effect.gen(function* onlyTheLayer() {
    const invocation = yield* CurrentInvocation;
    return yield* invocation?.caller?.worker === LAYER
      ? Effect.void
      : Effect.fail(
          new LibraryRefused({
            reason: `only the ${LAYER} layer changes an album through a library; call photos::albums::add or ::remove instead`,
          })
        );
  });
