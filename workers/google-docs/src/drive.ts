import { ServiceRefused } from "connect/service";
// Calling the google-drive worker for what Drive's API does with a Google Doc as a file. A file
// that is not a Google Doc is refused as Docs would refuse it.
import { Effect } from "effect";
import { getFile } from "google-drive/contracts";
import { callDrive, driveChangeAccount, driveChangedRoute } from "google-suite";
import { EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { service } from "./service.ts";

export const GOOGLE_DOC = "application/vnd.google-apps.document";

export const DONE = { done: true } as const;

/** Call a google-drive function, named on the wide event; google-suite's callDrive has its failures. */
export const drive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({ drive: { function: contract.id } });
    return yield* callDrive(contract, input);
  });

/** A file that is not a Google Doc, as Drive's read and download say it, refused as Docs would. */
export const notADoc = (mimeType: string) =>
  new ServiceRefused({
    reason: `the file is ${mimeType}, not a Google Doc`,
    service: "Google Drive",
    status: 400,
  });

/**
 * The account to act as, always by name: the one given, or this service's own default. google-drive
 * keeps a default of its own, which may be another account.
 */
const accountFor = (input: { readonly account?: string | undefined }) =>
  input.account === undefined
    ? service.find().pipe(Effect.map((found) => found.account))
    : Effect.succeed(input.account);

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
    const file = {
      account: yield* accountFor(input),
      id: input.document_id,
    };
    const details = yield* drive(getFile, file);
    if (details.mime_type !== GOOGLE_DOC) {
      return yield* notADoc(details.mime_type);
    }
    return { details, file };
  });

/** Check the account before Drive can ask a question about a file we cannot change. */
export const documentForChange = (input: Parameters<typeof theDocument>[0]) =>
  Effect.gen(function* checked() {
    const { account } = yield* driveChangeAccount(service, input.account);
    return yield* theDocument({ ...input, account }).pipe(
      Effect.catchTags(driveChangedRoute)
    );
  });
