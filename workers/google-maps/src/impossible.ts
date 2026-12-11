// The handlers of what cannot be done from outside the person's phone: each fails with
// NotPossible, saying why and what to use instead.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { Failure } from "./contracts.ts";
import {
  downloadOfflineMap,
  IMPOSSIBLE,
  NotPossible,
  openLiveView,
  reportIncident,
  saveParking,
  shareLocation,
  startNavigation,
} from "./contracts.ts";

const cannot = <I, O>(
  contract: FunctionSpec<I, O, NotPossible | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* cannotHandler() {
      const log = yield* EvlogLogger;
      log.set({ google_maps: { not_possible: contract.id } });
      return yield* new NotPossible(
        IMPOSSIBLE.get(contract.id) ?? {
          capability: contract.id,
          reason: "no reason recorded",
        }
      );
    })
  );

/** Every function that cannot be done, served beside the others. */
export const impossibleLive = [
  cannot(startNavigation),
  cannot(downloadOfflineMap),
  cannot(shareLocation),
  cannot(saveParking),
  cannot(openLiveView),
  cannot(reportIncident),
];
