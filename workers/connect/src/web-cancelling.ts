// A website sign-in the person cancels on an account that was there before. web-sessions announces
// the end before it answers connect, and lists the account then with nothing open and no result: what
// a sign-in cut off by a restart looks like too, which connect would call unfinished. So connect notes
// the cancel before it asks, and while it is noted no read says or keeps anything of that sign-in.
//
// Kept in memory alone, the last one of each account: a connect that stops forgets it, and reads the
// account as ever from then on.
import { Effect, Option } from "effect";
import type { Types } from "effect";

import { modifyAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import type { WebState } from "./callees.ts";
import { rereadPages } from "./pages-reread.ts";
import { forgetWait } from "./web-waits.ts";

/**
 * How far a cancel is: `asking` web-sessions, which reads wait for; `unanswered` when it did not say
 * whether it ended the sign-in, which reads then find out; `ended`, for reads from before that.
 */
type Step = "asking" | "ended" | "unanswered";

const cancels = new Map<
  string,
  { readonly signIn: string; readonly step: Step }
>();

const cancelOf = ({ account_id: id }: Pick<AccountRecord, "account_id">) =>
  id === undefined ? undefined : cancels.get(id);

/** Notes how far the cancel of an account's sign-in is; nothing is noted without a step. */
export const noteCancel = (accountId: string, signIn: string, step?: Step) => {
  if (step === undefined) {
    cancels.delete(accountId);
  } else {
    cancels.set(accountId, { signIn, step });
  }
};

/** Whether the person ended this sign-in, as far as connect knows by now. */
export const wasEnded = (accountId: string, signIn: string): boolean => {
  const cancel = cancels.get(accountId);
  return cancel?.signIn === signIn && cancel.step === "ended";
};

/**
 * Whether a read of the account is left alone: one that may be about a sign-in being cancelled, and
 * one from before it ended. The account is read again once the cancel is over.
 */
export const isHeld = (state: WebState, stored: AccountRecord): boolean => {
  const cancel = cancelOf(stored);
  if (cancel === undefined) {
    return false;
  }
  return state.active_sign_in === cancel.signIn
    ? cancel.step !== "unanswered"
    : cancel.step === "asking" && (state.active_sign_in ?? null) === null;
};

/**
 * Whether a read shows that a sign-in was ended though its cancel got no answer: it is not open, and
 * nothing came of it.
 */
const isGone = (
  read: WebState,
  stored: AccountRecord,
  signIn: string
): boolean =>
  read.active_sign_in !== undefined &&
  read.active_sign_in !== signIn &&
  // Connected by it, though a web-sessions that started again since has no result left.
  (read.state !== "connected" || stored.status === "connected") &&
  read.sign_ins?.some(({ id }) => id === signIn) !== true;

/**
 * Whether `sign_in_incomplete` is about a sign-in before the cancelled one, which a restart had cut
 * off: the account goes on saying why it needed its person before. The time of that answer is kept,
 * so the same answer says nothing new later either, also to a connect that started again.
 */
export const isAboutEarlier = (
  state: WebState,
  stored: AccountRecord
): boolean =>
  state.why === "sign_in_incomplete" &&
  stored.status === "needs_sign_in" &&
  ((state.checked_at !== undefined &&
    state.checked_at === stored.web_checked_at) ||
    (cancelOf(stored)?.step === "ended" &&
      state.sign_ins?.some(({ state: how }) => how === "needs_person") !==
        true));

/** The account without what is kept of this open sign-in; one started since stays. */
const without = (record: AccountRecord, signIn: string): AccountRecord => {
  const { web_open: open, web_pending: pending, ...rest } = record;
  const left: Types.Mutable<AccountRecord> = rest;
  if (open !== undefined && open.id !== signIn) {
    left.web_open = open;
  }
  if (pending !== undefined && pending !== signIn) {
    left.web_pending = pending;
  }
  return left;
};

/** The person ended this sign-in: connect waits for it no more, and nobody is told that it failed. */
export const endedByPerson = Effect.fn("connect.endedByPerson")(
  function* endedByPerson(
    record: AccountRecord,
    accountId: string,
    signIn: string
  ) {
    yield* modifyAccount(record, (stored) =>
      stored.account_id === accountId &&
      (stored.web_open?.id === signIn || stored.web_pending === signIn)
        ? Option.some(without(stored, signIn))
        : Option.none()
    );
    forgetWait(accountId, signIn);
    yield* (yield* Attempts).webCancelled(accountId, signIn);
    noteCancel(accountId, signIn, "ended");
    yield* rereadPages;
  }
);

/**
 * What a read says of an account, and the account as kept, with a cancel of its sign-in taken into
 * account; none while the read is left alone.
 */
export const besideCancel = Effect.fnUntraced(function* besideCancel(
  read: WebState,
  stored: AccountRecord
) {
  const cancel = cancelOf(stored);
  if (cancel === undefined || stored.account_id === undefined) {
    return Option.some({ answer: read, stored });
  }
  if (isHeld(read, stored)) {
    return Option.none();
  }
  const { signIn, step } = cancel;
  if (step === "asking") {
    // Another one is open, and read as ever: only the cancelled one's result waits.
    const { sign_ins: results } = read;
    return Option.some({
      answer:
        results === undefined
          ? read
          : { ...read, sign_ins: results.filter(({ id }) => id !== signIn) },
      stored,
    });
  }
  if (step === "unanswered") {
    if (!isGone(read, stored, signIn)) {
      return Option.some({ answer: read, stored });
    }
    yield* endedByPerson(stored, stored.account_id, signIn);
  }
  // It may have been read before what is kept of that sign-in went.
  return Option.some({ answer: read, stored: without(stored, signIn) });
});
