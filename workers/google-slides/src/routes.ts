// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it. When a route is built,
// its contract stays and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { Failure } from "./contracts.ts";
import {
  animateObject,
  createChart,
  createComment,
  createVideoFromDrive,
  createWordArt,
  cropImage,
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

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ "google-slides": { planned: contract.id } });
      return yield* new NeedsAnotherRoute(
        PLANNED.get(contract.id) ?? {
          capability: contract.id,
          route: "none named",
        }
      );
    })
  );

/** Every refusing function, served beside the others. */
export const routesLive = [
  refuse(presentationHistory),
  refuse(restoreVersion),
  refuse(publishPresentation),
  refuse(listComments),
  refuse(createComment),
  refuse(resolveComment),
  refuse(importSlides),
  refuse(setLayout),
  refuse(setTransition),
  refuse(animateObject),
  refuse(setTheme),
  refuse(createWordArt),
  refuse(cropImage),
  refuse(uploadImage),
  refuse(createVideoFromDrive),
  refuse(createChart),
];
