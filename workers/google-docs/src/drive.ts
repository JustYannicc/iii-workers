// Calling the google-drive worker for what Drive's API does with a Google Doc as a file. Its
// worker not answering is ServiceUnavailable; a file that is not a Google Doc is refused as Docs
// would refuse it.
import { Effect } from "effect";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { ServiceUnavailable } from "signalbox-connect/contracts";
import { ServiceRefused } from "signalbox-connect/service";

export const GOOGLE_DOC = "application/vnd.google-apps.document";

export const DONE = { done: true } as const;

/** Call a google-drive function; Drive's worker not answering is ServiceUnavailable. */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ drive: { function: contract.id } });
    return yield* call(contract, input).pipe(
      Effect.mapError((error) =>
        error instanceof CallFailed
          ? new ServiceUnavailable({
              reason: `the google-drive worker did not answer: ${error.message}`,
              service: "google-docs",
            })
          : error
      )
    );
  });

/** A file that is not a Google Doc, as Drive's read and download say it, refused as Docs would. */
export const notADoc = (mimeType: string) =>
  new ServiceRefused({
    reason: `the file is ${mimeType}, not a Google Doc`,
    service: "Google Drive",
    status: 400,
  });

/** The account to act as, given only when named. */
export const accountOf = (input: { readonly account?: string | undefined }) =>
  input.account === undefined ? {} : { account: input.account };

/** The document as a Drive file, named on the wide event. */
export const onDocument = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
}) =>
  Effect.gen(function* name() {
    const log = yield* EvlogLogger;
    log.set({ document: { id: input.document_id } });
    return { ...accountOf(input), id: input.document_id };
  });
