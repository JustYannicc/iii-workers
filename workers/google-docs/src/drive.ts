import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused, UnexpectedAnswer } from "connect/service";
// Calling the google-drive worker for what Drive's API does with a Google Doc as a file. A file
// that is not a Google Doc is refused as Docs would refuse it.
import { Effect } from "effect";
import { getFile } from "google-drive/contracts";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

export const GOOGLE_DOC = "application/vnd.google-apps.document";

export const DONE = { done: true } as const;

// Drive's worker not running, or not answering in time; anything else it refuses is its answer.
const AWAY = new Set(["TIMEOUT", "function_not_found"]);

/**
 * Call a google-drive function. Its worker away is ServiceUnavailable, but a change that got no
 * answer in time may have reached Google, which is UnexpectedAnswer. A call it refuses for another
 * reason (an id it does not take, say) is ServiceRefused, without echoing the input.
 */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ drive: { function: contract.id } });
    return yield* call(contract, input).pipe(
      Effect.mapError((error) => {
        if (!(error instanceof CallFailed)) {
          return error;
        }
        if (error.code === "TIMEOUT" && contract.readOnly !== true) {
          return new UnexpectedAnswer({
            reason:
              "the google-drive worker did not answer in time; look before sending it again",
            service: "Google Drive",
          });
        }
        return AWAY.has(error.code)
          ? new ServiceUnavailable({
              reason: `the google-drive worker did not answer (${error.code})`,
              service: "google-docs",
            })
          : new ServiceRefused({
              reason: `the google-drive worker refused the call (${error.code})`,
              service: "Google Drive",
              status: 400,
            });
      })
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

/**
 * The document as a Drive file, named on the wide event, and what Drive knows of it. Anything
 * that is not a Google Doc, such as a folder or an uploaded PDF, is refused before it is touched.
 */
export const theDocument = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
}) =>
  Effect.gen(function* find() {
    const log = yield* EvlogLogger;
    log.set({ document: { id: input.document_id } });
    const file = { ...accountOf(input), id: input.document_id };
    const details = yield* drive(getFile, file);
    if (details.mime_type !== GOOGLE_DOC) {
      return yield* notADoc(details.mime_type);
    }
    return { details, file };
  });
