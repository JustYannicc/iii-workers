import { ServiceUnavailable } from "connect/contracts";
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
// Calling the google-drive worker for what Drive's API does with a form as a file. Its worker not
// answering is ServiceUnavailable; a file that is not a Google Form is refused before it is touched.
import { Effect } from "effect";
import { getFile, listPermissions } from "google-drive/contracts";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { MayAnswer } from "./contracts.ts";
import { service } from "./service.ts";

export const GOOGLE_FORM = "application/vnd.google-apps.form";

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
    log.set({ "google-forms": { drive: { [contract.id]: true } } });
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

/** The form as a Drive file. Anything that is not a Google Form is refused before it is touched. */
export const theForm = (input: {
  readonly account?: string | undefined;
  readonly id: string;
}) =>
  Effect.gen(function* find() {
    const log = yield* EvlogLogger;
    log.set({ "google-forms": { form: input.id } });
    const file = { account: yield* accountFor(input), id: input.id };
    const details = yield* drive(getFile, file);
    if (details.mime_type !== GOOGLE_FORM) {
      return yield* new ServiceRefused({
        reason:
          details.shortcut_to === null
            ? `the file is ${details.mime_type}, not a Google Form`
            : `the file is a shortcut: call again with the file it points to, ${details.shortcut_to}`,
        service: "Google Drive",
        status: 400,
      });
    }
    return { details, file };
  });

/** More pages than anybody reads: past them, nobody can say who all may answer. */
const PAGES = 20;

/**
 * Who can open the form and answer it once it is published: the permissions of its published view.
 * null when Drive cannot be asked for this account, or does not come to an end.
 * https://developers.google.com/workspace/forms/api/guides/publish-form
 */
export const mayAnswer = (input: {
  readonly account?: string | undefined;
  readonly id: string;
}): Effect.Effect<MayAnswer, never, IIIWorker | EvlogLogger> =>
  Effect.gen(function* look() {
    const account = yield* accountFor(input);
    const domains: string[] = [];
    let anyone = false;
    let named = 0;
    let page_token: string | undefined;
    for (let page = 0; page < PAGES; page += 1) {
      const answer = yield* drive(listPermissions, {
        account,
        file_id: input.id,
        published_view: true,
        ...given({ page_token }),
      });
      for (const each of answer.permissions) {
        if (each.view === "published") {
          if (each.type === "anyone") {
            anyone = true;
          } else if (each.type === "domain" && each.domain !== null) {
            domains.push(each.domain);
          } else if (each.type === "user" || each.type === "group") {
            named += 1;
          } else {
            return null;
          }
        }
      }
      if (answer.next_page_token === null) {
        return { anyone, domains, named };
      }
      page_token = answer.next_page_token;
    }
    return null;
  }).pipe(
    Effect.tapError(({ _tag }) =>
      Effect.annotateCurrentSpan({ responders_unread: _tag })
    ),
    Effect.orElseSucceed(() => null)
  );
