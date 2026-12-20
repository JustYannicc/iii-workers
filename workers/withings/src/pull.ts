// withings::health::pull: what changed in Withings since the cursor, in the health layer's
// shapes, for one connected account at a time. The accounts take turns: each answer is for the
// next account of the round, and `more` holds until every account has answered with nothing left.
// For one account, four sweeps (measures, activity days, workouts, sleep summaries) each follow
// Withings' `lastupdate`; a night's summary becomes a record only with its stages (Sleep Get),
// so a night is never handed in without them and then again with them. Once the sweeps have
// caught up, recent days are read again whole and declared `complete`: Withings has no deletion
// feed, so that is how a deletion there reaches the layer. The phases are in phases.ts.
import { isServiceAccount, listAccounts } from "connect/contracts";
import { Clock, Effect } from "effect";
import type { Types } from "effect";
import { PullRefused } from "health/backend";
import type { PullOutput } from "health/contracts";
import { call, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { offered } from "./api.ts";
import { pull, RATE_LIMITED } from "./contracts.ts";
import type { Failure } from "./contracts.ts";
import {
  afterAnswer,
  freshPlace,
  nextAccount,
  readCursor,
  writeCursor,
} from "./cursor.ts";
import { rereadRecent, stageWaiting, sweep } from "./phases.ts";
import { Run } from "./run.ts";
import { service, TOKEN_REFUSED } from "./service.ts";
import { settings } from "./settings.ts";

const AGAIN = "A person has to sign in to Withings again.";

/** The pull refused because a person has to sign in again, with the link when connect has one. */
const signInAgain = (account: string, reason: string) =>
  service.find(account).pipe(
    Effect.map(
      (found) =>
        new PullRefused({
          reason: `${reason} ${AGAIN}`,
          sign_in_url: found.sign_in_url,
        })
    ),
    Effect.orElseSucceed(
      () => new PullRefused({ reason: `${reason} ${AGAIN}` })
    ),
    Effect.flatMap(Effect.fail)
  );

const refused = (reason: string) => Effect.fail(new PullRefused({ reason }));

/**
 * The Withings accounts connect has, by name in order. An account waiting for a person to sign in
 * again is skipped, so it does not hold the others back: connect tells the person about it.
 */
const accounts = Effect.gen(function* listing() {
  const { accounts: rows } = yield* call(listAccounts, {
    service: service.id,
  }).pipe(
    Effect.catchTag("CallFailed", ({ message }) =>
      refused(`connect did not answer: ${message}`)
    )
  );
  const all = rows.filter(isServiceAccount);
  const connected = all
    .filter((one) => one.status === "connected")
    .map((one) => one.account)
    .toSorted();
  const waiting = all.find((one) => one.status === "needs_sign_in");
  return { connected, waiting };
});

/** Why there is nothing to pull: no account connected, or every one waits for a person. */
const noAccount = (waiting: { readonly sign_in_url: string } | undefined) =>
  waiting === undefined
    ? service.find().pipe(
        Effect.flatMap(() =>
          refused("No Withings account is connected and signed in.")
        ),
        Effect.catchTag("AccountNotFound", (failure) =>
          Effect.fail(
            new PullRefused({
              reason: failure.message,
              sign_in_url: failure.sign_in_url,
            })
          )
        )
      )
    : Effect.fail(
        new PullRefused({
          reason: `Every Withings account waits for a person to sign in again. ${AGAIN}`,
          sign_in_url: waiting.sign_in_url,
        })
      );

/** Any failure of a pull as the layer takes it, with a sign-in link when a person has to act. */
const refusal =
  (account: string | undefined) =>
  (
    failure: Failure | PullRefused
  ): Effect.Effect<never, PullRefused, IIIWorker> => {
    switch (failure._tag) {
      case "PullRefused": {
        return Effect.fail(failure);
      }
      case "AccountNotFound": {
        return Effect.fail(
          new PullRefused({
            reason: failure.message,
            sign_in_url: failure.sign_in_url,
          })
        );
      }
      case "SignInRequired": {
        return Effect.fail(
          new PullRefused({
            reason: `${failure.reason} ${AGAIN}`,
            sign_in_url: failure.sign_in_url,
          })
        );
      }
      case "SignInNotOffered": {
        return refused(failure.reason);
      }
      case "ServiceRefused": {
        return (failure.status === 401 || failure.status === 403) &&
          account !== undefined
          ? signInAgain(
              account,
              `Withings refused the sign-in: ${failure.reason}.`
            )
          : refused(failure.message);
      }
      case "WithingsRefused": {
        if (failure.status === RATE_LIMITED) {
          return refused(
            "Withings is rate limiting this app (status 601, 120 requests a minute for every account together); the next sync goes on from the last cursor."
          );
        }
        return TOKEN_REFUSED.includes(String(failure.status)) &&
          account !== undefined
          ? signInAgain(
              account,
              `Withings refused the sign-in (status ${failure.status}): ${failure.reason}.`
            )
          : refused(failure.message);
      }
      case "AnswerTooLarge":
      case "ServiceUnavailable":
      case "UnexpectedAnswer": {
        return refused(failure.message);
      }
      default: {
        return failure satisfies never;
      }
    }
  };

export const pullLive = implement(pull, ({ cursor }) =>
  Effect.gen(function* pulling() {
    yield* offered;
    const log = yield* EvlogLogger;
    const config = yield* settings.get;
    const start = readCursor(cursor);
    const { connected, waiting } = yield* accounts;
    const turn = nextAccount(start.cursor, connected);
    if (turn === undefined) {
      return yield* noAccount(waiting);
    }
    const run = new Run(
      turn.account,
      config,
      start.cursor.accounts[turn.account] ?? freshPlace(config.backfillFrom),
      yield* Clock.currentTimeMillis
    );
    yield* Effect.all([sweep(run), rereadRecent(run), stageWaiting(run)], {
      discard: true,
    }).pipe(Effect.catch(refusal(turn.account)));
    const behind = run.backlog().length > 0 || run.queue.size > 0;
    const next = afterAnswer(
      start.cursor,
      connected,
      turn,
      run.place(),
      behind
    );
    const more = next.round.length > 0;
    log.set({ pull: run.summary(start.from, more, connected.length) });
    const answer: Types.Mutable<PullOutput> = {
      account: turn.account,
      cursor: writeCursor(next),
      more,
      records: [...run.records.values()],
    };
    if (run.windows.length > 0) {
      answer.complete = run.windows;
    }
    return answer;
  }).pipe(Effect.catch(refusal(undefined)))
);
