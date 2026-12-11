// The handlers of the capabilities that wait for another route: each fails with NeedsAnotherRoute,
// naming what is missing and the route planned for it. When a route is built, its contract stays
// and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { Failure } from "./contracts.ts";
import {
  addSaved,
  bookPlace,
  busyTimes,
  createList,
  listContributions,
  listHistory,
  listLabels,
  listSaved,
  mapImage,
  NeedsAnotherRoute,
  PLANNED,
  readTimeline,
  removeSaved,
  setLabel,
  sharedLocations,
  shareList,
  suggestEdit,
  transitDepartures,
  uploadPhoto,
  writeReview,
} from "./contracts.ts";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ google_maps: { planned: contract.id } });
      return yield* new NeedsAnotherRoute(
        PLANNED.get(contract.id) ?? {
          capability: contract.id,
          route: "none named",
        }
      );
    })
  );

/** Every refusing function, served beside the others. */
export const plannedLive = [
  refuse(listSaved),
  refuse(addSaved),
  refuse(removeSaved),
  refuse(createList),
  refuse(shareList),
  refuse(listLabels),
  refuse(setLabel),
  refuse(listContributions),
  refuse(writeReview),
  refuse(uploadPhoto),
  refuse(suggestEdit),
  refuse(listHistory),
  refuse(readTimeline),
  refuse(busyTimes),
  refuse(transitDepartures),
  refuse(sharedLocations),
  refuse(bookPlace),
  refuse(mapImage),
];
