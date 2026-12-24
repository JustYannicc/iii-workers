import { ServiceRefused } from "connect/service";
// Calling the google-drive worker for what Drive's API does with a presentation as a file. Its
// worker not answering is ServiceUnavailable; a file that is not a Google Slides presentation is
// refused before it is touched.
import { Effect } from "effect";
import { getFile } from "google-drive/contracts";
import { callDrive } from "google-suite";
import { EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { service } from "./service.ts";

export const GOOGLE_SLIDES = "application/vnd.google-apps.presentation";

/** Call a google-drive function, named on the wide event; google-suite's callDrive has its failures. */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { drive: { [contract.id]: true } } });
    return yield* callDrive(contract, input);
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
