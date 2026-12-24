// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it. When a route is built,
// its contract stays and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";

import type { Failure } from "./contracts.ts";
import {
  animateObject,
  createChart,
  createComment,
  createVideoFromDrive,
  createWordArt,
  cropImage,
  describeCreateComment,
  describePublishPresentation,
  describeResolveComment,
  importSlides,
  listComments,
  NeedsAnotherRoute,
  PLANNED,
  presentationHistory,
  publishPresentation,
  resolveComment,
  restoreVersion,
  setLayout,
  setTheme,
  setTransition,
  uploadImage,
} from "./contracts.ts";

/** What is missing of a function here, and the route planned for it. */
const planned = ({ id }: { readonly id: string }) =>
  new NeedsAnotherRoute(
    PLANNED.get(id) ?? { capability: id, route: "none named" }
  );

/** A read that waits for its route, named on the event. */
const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ "google-slides": { planned: contract.id } });
      return yield* planned(contract);
    })
  );

const restoreVersionLive = implement(
  restoreVersion,
  refusing(restoreVersion, () => planned(restoreVersion))
);
const publishPresentationLive = implement(
  publishPresentation,
  refusing(publishPresentation, () => planned(publishPresentation))
);
const createCommentLive = implement(
  createComment,
  refusing(createComment, () => planned(createComment))
);
const resolveCommentLive = implement(
  resolveComment,
  refusing(resolveComment, () => planned(resolveComment))
);
const importSlidesLive = implement(
  importSlides,
  refusing(importSlides, () => planned(importSlides))
);
const setLayoutLive = implement(
  setLayout,
  refusing(setLayout, () => planned(setLayout))
);
const setTransitionLive = implement(
  setTransition,
  refusing(setTransition, () => planned(setTransition))
);
const animateObjectLive = implement(
  animateObject,
  refusing(animateObject, () => planned(animateObject))
);
const setThemeLive = implement(
  setTheme,
  refusing(setTheme, () => planned(setTheme))
);
const createWordArtLive = implement(
  createWordArt,
  refusing(createWordArt, () => planned(createWordArt))
);
const cropImageLive = implement(
  cropImage,
  refusing(cropImage, () => planned(cropImage))
);
const uploadImageLive = implement(
  uploadImage,
  refusing(uploadImage, () => planned(uploadImage))
);
const createVideoFromDriveLive = implement(
  createVideoFromDrive,
  refusing(createVideoFromDrive, () => planned(createVideoFromDrive))
);
const createChartLive = implement(
  createChart,
  refusing(createChart, () => planned(createChart))
);

/** Every refusing function, served beside the others. */
export const routesLive = [
  refuse(presentationHistory),
  restoreVersionLive,
  publishPresentationLive,
  refuse(listComments),
  createCommentLive,
  resolveCommentLive,
  importSlidesLive,
  setLayoutLive,
  setTransitionLive,
  animateObjectLive,
  setThemeLive,
  createWordArtLive,
  cropImageLive,
  uploadImageLive,
  createVideoFromDriveLive,
  createChartLive,
] as const;

/** What the person would read before a call of those that would reach others. */
export const describingRoutes = [
  implementDescription(
    describePublishPresentation,
    describePublishPresentation.line
  ),
  implementDescription(describeCreateComment, describeCreateComment.line),
  implementDescription(describeResolveComment, describeResolveComment.line),
] as const;
