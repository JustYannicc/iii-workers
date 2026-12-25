// A website sign-in the person cancels on an account that was there before. web-sessions announces
// the end before it answers connect, and lists the account then with nothing open and no result: what
// a sign-in cut off by a restart looks like too, which connect would call unfinished. So connect notes
// the cancel before it asks, and while it is noted no read says or keeps anything of that sign-in.
//
// Kept in memory alone, the last one of each account: a connect that stops forgets it, and reads the
// account as ever from then on.
import { isDeepStrictEqual } from "node:util";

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
interface Cancel {
  readonly signIn: string;
  readonly step: "asking" | "ended" | "unanswered";
  /**
   * Once ended, when the first answer read since says it was checked (keepsReason). Empty when no
   * answer is about it: another sign-in started before one was read.
   */
  readonly answer?: string;
}

const cancels = new Map<string, Cancel>();

const cancelOf = ({ account_id: id }: Pick<AccountRecord, "account_id">) =>
  id === undefined ? undefined : cancels.get(id);

/** Notes how far the cancel of an account's sign-in is; nothing is noted without a step. */
export const noteCancel = (
  accountId: string,
  signIn: string,
  step?: Cancel["step"]
) => {
  if (step === undefined) {
    cancels.delete(accountId);
  } else {
    cancels.set(accountId, { signIn, step });
  }
};

/** Another sign-in of the account starts: what web-sessions says from here on may be about that one. */
export const noteStart = (accountId: string) => {
  const cancel = cancels.get(accountId);
  if (cancel !== undefined && cancel.answer === undefined) {
    cancels.set(accountId, { ...cancel, answer: "" });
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
 * What a read shows of a sign-in whose cancel got no answer: still `open`, `over` with something that
 * came of it, or `ended`, when it is not open and nothing did.
 */
const became = (
  read: WebState,
  stored: AccountRecord,
  signIn: string
): "ended" | "open" | "over" => {
  const { active_sign_in: active, checked_at: checked = "" } = read;
  if (active === undefined || active === signIn) {
    return "open";
  }
  // web-sessions keeps a result for ten minutes, and none when it starts again: an account that
  // works by a newer check than connect knows of was connected by it.
  const connected =
    read.state === "connected" &&
    (stored.status !== "connected" || checked > (stored.web_checked_at ?? ""));
  return connected || read.sign_ins?.some(({ id }) => id === signIn) === true
    ? "over"
    : "ended";
};

/**
 * Whether an answer leaves an account that needs its person the reason it had. The first one after a
 * cancel does: the person ended that sign-in, and what web-sessions then says is about one before it,
 * which a restart had cut off, or that it knows no session. Ending a sign-in gives no other new reason
 * than these two: any other is the account's own, from before or from something real. Its time is
 * kept, and an answer of a time connect knows already gives neither as a new reason: web-sessions
 * dates each. So a later read of the same answer does not, nor one by a connect that started again.
 */
export const keepsReason = (
  { checked_at: checked, why }: WebState,
  stored: AccountRecord
): boolean =>
  (why === "sign_in_incomplete" || why === "never_signed_in") &&
  checked !== undefined &&
  stored.status === "needs_sign_in" &&
  (checked === stored.web_checked_at || checked === cancelOf(stored)?.answer);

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
    yield* modifyAccount(record, (stored) => {
      const left = without(stored, signIn);
      return isDeepStrictEqual(left, stored)
        ? Option.none()
        : Option.some(left);
    });
    forgetWait(accountId, signIn);
    yield* (yield* Attempts).webCancelled(accountId, signIn);
    noteCancel(accountId, signIn, "ended");
    yield* rereadPages;
  }
);

/**
 * Takes a cancel of the account's sign-in into account for a read of it, and says whether the read is
 * left alone (isHeld).
 */
export const besideCancel = Effect.fnUntraced(function* besideCancel(
  read: WebState,
  stored: AccountRecord
) {
  const { account_id: id } = stored;
  const cancel = cancelOf(stored);
  if (cancel === undefined || id === undefined) {
    return false;
  }
  if (isHeld(read, stored)) {
    return true;
  }
  const { signIn, step } = cancel;
  if (step === "asking") {
    // Another sign-in is open, and read as ever.
    return false;
  }
  if (step === "unanswered") {
    const now = became(read, stored, signIn);
    if (now === "over") {
      noteCancel(id, signIn);
    }
    if (now !== "ended") {
      return false;
    }
    yield* endedByPerson(stored, id, signIn);
  }
  const { answer = read.checked_at ?? "" } = cancel;
  cancels.set(id, { answer, signIn, step: "ended" });
  return false;
});
