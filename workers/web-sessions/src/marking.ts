// An account's record after a check or a sign-in that did not connect it.
import { Effect, Option } from "effect";
import { sayOnChange } from "iii-effect";

import { now } from "./account-of.ts";
import type { Site, Why } from "./contracts.ts";
import { looksLeft } from "./looks-again.ts";
import {
  activeSignIn,
  saveAccount,
  stillConnected,
  withoutReason,
} from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { checkStatus, FIX } from "./session.ts";
import { usableSignIn } from "./unconfirmed.ts";

/** What a failure says, without anything it carries beyond its tag and message. */
export const causeOf = (failure: {
  readonly _tag?: string;
  readonly message?: string;
}) => `${failure._tag ?? "failure"}: ${failure.message ?? ""}`.trim();

export const needs = (
  rec: Account,
  why: NonNullable<Account["why"]>,
  fix: string = FIX[why],
  status?: number,
  finished?: SignInFinished
) =>
  Effect.gen(function* marking() {
    if (rec.state === "connected" && activeSignIn(rec)) {
      return yield* saveAccount(
        stillConnected(rec),
        Option.some(rec),
        () =>
          finished?.({
            site: rec.site,
            account: rec.account,
            state: "needs_person",
            why,
          }) ?? Effect.void
      );
    }
    const next: Account = {
      ...withoutReason(rec),
      checked_at: yield* now,
      fix,
      state: "needs_person",
      why,
      ...checkStatus(status),
    };
    const looks = yield* looksLeft(next);
    return yield* saveAccount(next, Option.some(rec), finished, looks);
  }).pipe(
    // The mark is told, not kept, when it cannot be saved: said once per change, never dropped.
    Effect.matchEffect({
      onFailure: (failure) =>
        sayOnChange(
          `marking ${rec.site}/${rec.account} needs_person`,
          causeOf(failure)
        ),
      onSuccess: () =>
        sayOnChange(
          `marking ${rec.site}/${rec.account} needs_person`,
          undefined
        ),
    })
  );

/**
 * An attempt that ended without connecting the account. An earlier sign-in that is still kept can
 * be checked again whatever became of this one, so the account goes on saying that, while the
 * attempt reports its own reason.
 */
export const attemptFailed = (
  site: Site,
  rec: Account,
  why: Why,
  fix?: string,
  status?: number,
  finished?: SignInFinished
) =>
  Effect.gen(function* end() {
    const kept = yield* usableSignIn(site, rec.account).pipe(
      Effect.orElseSucceed(() => Option.none())
    );
    yield* Option.isSome(kept)
      ? needs(
          rec,
          "not_confirmed",
          undefined,
          undefined,
          (saved) => finished?.({ ...saved, why }) ?? Effect.void
        )
      : needs(rec, why, fix, status, finished);
  });
