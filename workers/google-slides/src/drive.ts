// Calling the google-drive worker for what Drive's API does with a presentation as a file. Its
// worker not answering is ServiceUnavailable; a file that is not a Google Slides presentation is
// refused before it is touched.
import { Effect } from "effect";
import { getFile } from "google-drive/contracts";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { ServiceUnavailable } from "signalbox-connect/contracts";
import { ServiceRefused } from "signalbox-connect/service";

export const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";

// Drive's worker not running, or not answering in time; anything else it refuses is its answer.
const AWAY = new Set(["TIMEOUT", "function_not_found"]);

/**
 * Call a google-drive function. Its worker away is ServiceUnavailable; a call it refuses for
 * another reason is ServiceRefused, without echoing the input.
 */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { drive: contract.id } });
    return yield* call(contract, input).pipe(
      Effect.mapError((error) => {
        if (!(error instanceof CallFailed)) {
          return error;
        }
        return AWAY.has(error.code)
          ? new ServiceUnavailable({
              reason: `the google-drive worker did not answer (${error.code})`,
              service: "google-slides",
            })
          : new ServiceRefused({
              reason: `the google-drive worker refused the call (${error.code})`,
              service: "Google Drive",
              status: 400,
            });
      })
    );
  });

/** The account to act as, given only when named. */
export const accountOf = (input: { readonly account?: string | undefined }) =>
  input.account === undefined ? {} : { account: input.account };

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
    const file = { ...accountOf(input), id: input.presentation_id };
    const details = yield* drive(getFile, file);
    if (details.mime_type !== GOOGLE_SLIDES) {
      return yield* new ServiceRefused({
        reason: `the file is ${details.mime_type}, not a Google Slides presentation`,
        service: "Google Drive",
        status: 400,
      });
    }
    return { details, file };
  });
