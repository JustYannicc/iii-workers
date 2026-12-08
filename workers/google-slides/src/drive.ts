// Calling the google-drive worker for what Drive's API does with a presentation as a file. Its
// worker not answering is ServiceUnavailable; a file that is not a Google Slides presentation is
// refused before it is touched.
import { Effect } from "effect";
import { getFile } from "google-drive/contracts";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { ServiceUnavailable } from "signalbox-connect/contracts";
import { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

import { service } from "./service.ts";

export const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";

/**
 * Call a google-drive function, its failures in words that say what happened:
 * - its worker not running: ServiceUnavailable, nothing was done;
 * - no answer in time: for a read ServiceUnavailable, for a change UnexpectedAnswer, as the change
 *   may have reached Google while this worker stopped waiting;
 * - anything else from the engine (the worker failing, an answer this worker cannot read):
 *   UnexpectedAnswer, which says the request may have taken effect;
 * - an input google-drive's contract refuses is a fault in this worker, not the caller's.
 * Google's own refusals come through as google-drive answered them.
 */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { drive: { [contract.id]: true } } });
    return yield* call(contract, input).pipe(
      Effect.catchIf(
        (error): error is CallFailed => error instanceof CallFailed,
        (error) => {
          if (error.code === "invalid_input") {
            return Effect.die(error);
          }
          const away =
            error.code === "function_not_found" ||
            (error.code === "TIMEOUT" && contract.readOnly === true);
          return Effect.fail(
            away
              ? new ServiceUnavailable({
                  reason:
                    error.code === "TIMEOUT"
                      ? "the google-drive worker did not answer in time"
                      : "the google-drive worker is not running",
                  service: "google-drive",
                })
              : new UnexpectedAnswer({
                  reason: `the google-drive worker's call ended with ${error.code}; look before sending it again`,
                  service: "Google Drive",
                })
          );
        }
      )
    );
  });

/**
 * The account to act as, always by name: the one given, or this service's own default. google-drive
 * keeps a default of its own, which may be another account.
 */
export const accountFor = (input: { readonly account?: string | undefined }) =>
  input.account === undefined
    ? service.find().pipe(Effect.map((found) => found.account))
    : Effect.succeed(input.account);

/**
 * The presentation as a Drive file. Anything that is not a Google Slides presentation, such as an
 * uploaded .pptx, is refused before it is touched.
 */
export const thePresentation = (input: {
  readonly account?: string | undefined;
  readonly presentation_id: string;
}) =>
  Effect.gen(function* find() {
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { presentation: input.presentation_id } });
    const file = {
      account: yield* accountFor(input),
      id: input.presentation_id,
    };
    const details = yield* drive(getFile, file);
    if (details.mime_type !== GOOGLE_SLIDES) {
      return yield* new ServiceRefused({
        reason:
          details.shortcut_to === null
            ? `the file is ${details.mime_type}, not a Google Slides presentation`
            : `the file is a shortcut: call again with the file it points to, ${details.shortcut_to}`,
        service: "Google Drive",
        status: 400,
      });
    }
    return { details, file };
  });
