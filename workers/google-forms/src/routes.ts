// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it. When a route is built,
// its contract stays and only its handler here changes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import type { Failure } from "./contracts.ts";
import {
  copyForm,
  createFileUpload,
  deleteResponses,
  linkSheet,
  NeedsAnotherRoute,
  PLANNED,
  renameForm,
  sendForm,
  setClosedMessage,
  setEmailNotifications,
  setResponseOptions,
  setTheme,
  setValidation,
  shareForm,
  shortLink,
  trashForm,
} from "./contracts.ts";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NeedsAnotherRoute | typeof Failure.Type>
) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ "google-forms": { planned: contract.id } });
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
  refuse(createFileUpload),
  refuse(setValidation),
  refuse(setTheme),
  refuse(setResponseOptions),
  refuse(setClosedMessage),
  refuse(deleteResponses),
  refuse(linkSheet),
  refuse(setEmailNotifications),
  refuse(shortLink),
  refuse(sendForm),
  refuse(copyForm),
  refuse(trashForm),
  refuse(renameForm),
  refuse(shareForm),
];
