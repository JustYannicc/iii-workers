// Connect's and Google's failures as the photos backend contract says them, for the functions
// google-photos serves behind the layer (library-backend.ts).
import { wasNotSent } from "connect/service";
import { Effect, Option, Schema } from "effect";
import {
  BackendFailed,
  LibraryRefused,
  LibraryUnavailable,
  NeedsPerson,
  NotFound,
  OutcomeUnknown,
} from "photos/shapes";
import type { LibraryFailure } from "photos/shapes";

/** A failure's name as a contract code: UnexpectedAnswer is unexpected_answer. */
const codeOf = (tag: string) => {
  const code = tag
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower>_$<upper>")
    .toLowerCase();
  // The contract's code pattern; anything else is named as connect's.
  return /^[a-z][a-z0-9_]{0,63}$/u.test(code) ? code : "connect_failure";
};

// What some of connect's failures carry beside their message: Google's status, a sign-in link.
const decodeStatus = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Int })
);
const decodeSignIn = Schema.decodeUnknownOption(
  Schema.Struct({ sign_in_url: Schema.String })
);

/**
 * Connect's and Google's failures as the backend contract says them. For a change (`write`), a
 * failure that may have come after Google got the request (connect not answering, Google failing
 * with 5xx, an answer that could not be read) is OutcomeUnknown: look before sending it again; a
 * 429 or a request that certainly was not sent changed nothing, so it is LibraryUnavailable. `id`
 * is what a 404 or 400 on one photo or album means was not found; a 403 stays a refusal, as it can
 * mean the account has to grant a scope again.
 */
const libraryFailureOf =
  (
    what: "photo" | "album",
    id: string,
    write: boolean,
    missing: readonly number[]
  ) =>
  (failure: {
    readonly _tag: string;
    readonly message: string;
  }): LibraryFailure => {
    const status = Option.getOrUndefined(decodeStatus(failure))?.status;
    // 429: Google turned the request away and did nothing. 5xx: it may have acted.
    const limited = status === 429;
    const failing = (status ?? 0) >= 500;
    // After a change that may have reached Google, look before sending it again; a read is what
    // `read` says.
    const unsure = (read: () => LibraryFailure) =>
      write ? new OutcomeUnknown({ reason: failure.message }) : read();
    const passedOn = () =>
      new BackendFailed({
        code: codeOf(failure._tag),
        reason: failure.message,
      });
    const away = () => new LibraryUnavailable({ reason: failure.message });
    switch (failure._tag) {
      case "AccountNotFound":
      case "SignInRequired": {
        const signIn = Option.getOrUndefined(decodeSignIn(failure));
        return signIn === undefined
          ? new NeedsPerson({ reason: failure.message })
          : new NeedsPerson({
              reason: failure.message,
              sign_in_url: signIn.sign_in_url,
            });
      }
      case "ServiceUnavailable": {
        return wasNotSent(failure) ? away() : unsure(away);
      }
      case "ServiceRefused": {
        if (id !== "" && status !== undefined && missing.includes(status)) {
          return new NotFound({ id, what });
        }
        if (limited) {
          return away();
        }
        if (failing) {
          return unsure(away);
        }
        return new LibraryRefused({ reason: failure.message });
      }
      case "UnexpectedAnswer":
      case "AnswerTooLarge": {
        // Google answered, so a change reached it; a read it answered unreadably is passed on.
        return unsure(passedOn);
      }
      default: {
        // A failure connect may add later: after a change, it may have happened; on a read, it
        // is passed on with its own name as the code.
        return unsure(passedOn);
      }
    }
  };

export const asLibrary = (
  what: "photo" | "album",
  {
    id = "",
    missing = [404, 400],
    write = false,
  }: {
    id?: string | undefined;
    // Statuses that mean `id` was not found: for a list by album, a 400 is a bad page token.
    missing?: readonly number[];
    write?: boolean;
  } = {}
) => Effect.mapError(libraryFailureOf(what, id, write, missing));
