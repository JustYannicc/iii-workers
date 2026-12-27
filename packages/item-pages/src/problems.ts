// What went wrong, in the words of the format and for a person. A 401 on one request is no sign-in
// that ended: connect asks the service who the account is, and says so by itself (SignInRequired).
import {
  AccountNotFound,
  AnswerTooLarge,
  given,
  ServiceRefused,
  SignInRequired,
} from "connect/service";
import { Clock, Effect } from "effect";

import { deskOf } from "./desk.ts";
import { ItemsFailed } from "./format.ts";
import type { Problem } from "./format.ts";

/** An account on a host, as it is asked. */
export interface Who {
  readonly account: string;
  /** In lower case. */
  readonly host: string;
  /** Its id as a person there. */
  readonly me: string;
  /** What `sources` calls it. */
  readonly source: string;
}

/** The longest one host is waited for, in milliseconds: the others' answers wait with it. */
export const ANSWERS_WITHIN = 20_000;
/** How long to leave a service alone when it does not say. */
const WAIT_MS = 60_000;

export const problemOf = ({
  account,
  code,
  place,
  retry_at,
  said,
  sign_in_url,
  source,
}: ItemsFailed): Problem => ({
  ...given({ account, place, retry_at, sign_in_url, source }),
  // Whoever hears of a move reads the item again: as a problem it is only that nothing came.
  code: code === "head_moved" || code === "base_moved" ? "unavailable" : code,
  message: said,
});

/** The question itself is wrong. */
export const invalid = (said: string) =>
  new ItemsFailed({ code: "invalid", said });

type Said = Pick<ItemsFailed, "code" | "said"> &
  Partial<Pick<ItemsFailed, "retry_at" | "sign_in_url">>;

const REFUSED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const TOO_MANY = 429;

/** What a page says of an account whose sign-in ended. */
export const waitsForSignIn = (service: string, account: string) =>
  `The ${service} account ${account} waits for a person to sign in again.`;

const saidOf = (
  service: string,
  failure: Error,
  { account }: Who,
  what: string,
  now: number
): Said => {
  if (failure instanceof SignInRequired || failure instanceof AccountNotFound) {
    return {
      code: "not_signed_in",
      said: waitsForSignIn(service, account),
      sign_in_url: failure.sign_in_url,
    };
  }
  if (failure instanceof ServiceRefused) {
    const { retry_after, status } = failure;
    if (status === REFUSED || status === FORBIDDEN) {
      return {
        code: "forbidden",
        said: `The account ${account} may not see ${what}.`,
      };
    }
    if (status === NOT_FOUND) {
      return {
        code: "not_found",
        said: `Not found, or the account ${account} can't see it: ${what}.`,
      };
    }
    if (status === TOO_MANY) {
      const until =
        now + (retry_after === undefined ? WAIT_MS : retry_after * 1000);
      return {
        code: "rate_limited",
        said: `${service} takes no more requests of ${account} for the moment.`,
        ...(retry_after !== undefined && {
          retry_at: new Date(until).toISOString(),
        }),
      };
    }
  }
  // Asking again changes nothing about it.
  return failure instanceof AnswerTooLarge
    ? {
        code: "unsupported",
        said: `Too large to be read here: ${what}. Look at it on ${service}.`,
      }
    : { code: "unavailable", said: `${service} could not be read just now.` };
};

/** What is read, in words for a person, and the project it is about when it is one. */
interface About {
  readonly place?: string | undefined;
  readonly what: string;
  /** How long it may take, in milliseconds. */
  readonly within?: number;
}

/** The same failure for a page. A service that says to wait is left alone until then, by everybody. */
const failedAs = (
  service: string,
  failure: Error,
  who: Who,
  { place, what }: About
) =>
  Effect.gen(function* sayWhy() {
    if (failure instanceof ItemsFailed) {
      return yield* failure;
    }
    const { account, source } = who;
    const now = yield* Clock.currentTimeMillis;
    const said = saidOf(service, failure, who, what, now);
    if (said.code === "rate_limited") {
      const until =
        said.retry_at === undefined ? now + WAIT_MS : Date.parse(said.retry_at);
      // Every question of the account waits for it, whatever ran into it first.
      const held = new ItemsFailed({ ...said, account, source });
      (yield* deskOf).limited.set(source, { failure: held, until });
      return yield* held;
    }
    return yield* new ItemsFailed({
      ...said,
      ...given({ place }),
      account,
      source,
    });
  });

const tooLate = (
  service: string,
  { account, source }: Who,
  place: string | undefined
) =>
  new ItemsFailed({
    ...given({ place }),
    account,
    code: "timeout",
    said: `${service} took too long to answer.`,
    source,
  });

/** A read as `who`, with its failure in the format's words. One that hangs is given up. */
const asPage = (service: string, who: Who, about: About) => {
  const { place, within = ANSWERS_WITHIN } = about;
  const late = () => Effect.fail(tooLate(service, who, place));
  return <A, E extends Error, R>(read: Effect.Effect<A, E, R>) =>
    // Asked with no time left it would reach the service all the same.
    within <= 0
      ? late()
      : read.pipe(
          Effect.matchEffect({
            onFailure: (failure) => failedAs(service, failure, who, about),
            onSuccess: Effect.succeed,
          }),
          Effect.timeoutOrElse({ duration: within, orElse: late })
        );
};

/** How the reads of one service fail for a page, in its name. */
export const readingFrom = (service: string) => ({
  asPage: (who: Who, about: About) => asPage(service, who, about),
  tooLate: (who: Who, place: string | undefined) =>
    tooLate(service, who, place),
});
