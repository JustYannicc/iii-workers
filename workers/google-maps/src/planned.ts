// The handlers of the capabilities that wait for another route: each fails with NeedsAnotherRoute,
// naming what is missing and the route planned for it. When a route is built, its contract stays
// and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import type { Failure } from "./contracts.ts";
import {
  addSaved,
  bookPlace,
  busyTimes,
  createList,
  describeShareList,
  describeWriteReview,
  describeUploadPhoto,
  describeSuggestEdit,
  describeBookPlace,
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
import {
  shareListLine,
  reviewLine,
  photoLine,
  editLine,
  bookLine,
} from "./refused-lines.ts";
import { describing } from "./takes.ts";

const needsRoute = (id: string) =>
  new NeedsAnotherRoute(
    PLANNED.get(id) ?? { capability: id, route: "none named" }
  );

/** A read has nothing to say it refuses with but its failure. */
const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ google_maps: { planned: contract.id } });
      return yield* needsRoute(contract.id);
    })
  );

const addSavedLive = implement(
  addSaved,
  refusing(addSaved, () => needsRoute(addSaved.id))
);
const removeSavedLive = implement(
  removeSaved,
  refusing(removeSaved, () => needsRoute(removeSaved.id))
);
const createListLive = implement(
  createList,
  refusing(createList, () => needsRoute(createList.id))
);
const shareListLive = implement(
  shareList,
  refusing(shareList, () => needsRoute(shareList.id))
);
const setLabelLive = implement(
  setLabel,
  refusing(setLabel, () => needsRoute(setLabel.id))
);
const writeReviewLive = implement(
  writeReview,
  refusing(writeReview, () => needsRoute(writeReview.id))
);
const uploadPhotoLive = implement(
  uploadPhoto,
  refusing(uploadPhoto, () => needsRoute(uploadPhoto.id))
);
const suggestEditLive = implement(
  suggestEdit,
  refusing(suggestEdit, () => needsRoute(suggestEdit.id))
);
const bookPlaceLive = implement(
  bookPlace,
  refusing(bookPlace, () => needsRoute(bookPlace.id))
);

/** Every refusing function, served beside the others. */
export const plannedLive = [
  addSavedLive,
  removeSavedLive,
  createListLive,
  shareListLive,
  setLabelLive,
  writeReviewLive,
  uploadPhotoLive,
  suggestEditLive,
  bookPlaceLive,
  refuse(listSaved),
  refuse(listLabels),
  refuse(listContributions),
  refuse(listHistory),
  refuse(readTimeline),
  refuse(busyTimes),
  refuse(transitDepartures),
  refuse(sharedLocations),
  refuse(mapImage),
] as const;

/** What the person approving each will read. */
export const describePlannedLive = [
  describing(describeShareList, shareListLine),
  describing(describeWriteReview, reviewLine),
  describing(describeUploadPhoto, photoLine),
  describing(describeSuggestEdit, editLine),
  describing(describeBookPlace, bookLine),
] as const;
