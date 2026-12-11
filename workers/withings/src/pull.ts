// withings::health::pull: what changed in Withings since the cursor, in the health layer's
// shapes. Four sweeps (measures, activity days, workouts, sleep summaries) each follow
// Withings' `lastupdate`; a night's summary becomes a record only with its stages (Sleep Get),
// so a night is never handed in without them and then again with them. Once the sweeps have
// caught up, recent days are read again whole and declared `complete`: Withings has no deletion
// feed, so that is how a deletion there reaches the layer. The phases are in phases.ts.
import { Effect } from "effect";
import { PullRefused } from "health/contracts";
import { EvlogLogger, implement } from "iii-effect";

import { pull, RATE_LIMITED } from "./contracts.ts";
import { readCursor } from "./cursor.ts";
import { rereadRecent, stageWaiting, sweep } from "./phases.ts";
import { Run } from "./run.ts";
import { service, TOKEN_REFUSED } from "./service.ts";
import { settings } from "./settings.ts";

/** The pull refused because a person has to sign in again, with the link when connect has one. */
const signInAgain = (account: string | undefined, reason: string) =>
  service.find(account).pipe(
    Effect.map(
      (found) =>
        new PullRefused({
          reason: `${reason} A person has to sign in to Withings again.`,
          sign_in_url: found.sign_in_url,
        })
    ),
    Effect.orElseSucceed(
      () =>
        new PullRefused({
          reason: `${reason} A person has to sign in to Withings again.`,
        })
    ),
    Effect.flatMap(Effect.fail)
  );

const refused = (reason: string) => Effect.fail(new PullRefused({ reason }));

export const pullLive = implement(pull, ({ account, cursor }) =>
  Effect.gen(function* pulling() {
    const log = yield* EvlogLogger;
    const config = yield* settings.get;
    const start = readCursor(cursor, config.backfillFrom);
    const run = new Run(account, config, start.cursor, Date.now());
    yield* sweep(run);
    yield* rereadRecent(run);
    yield* stageWaiting(run);
    const more = run.backlog().length > 0 || run.queue.size > 0;
    log.set({ pull: run.summary(start.from, more) });
    return {
      ...(run.windows.length === 0 ? {} : { complete: run.windows }),
      cursor: run.cursor(),
      more,
      records: [...run.records.values()],
    };
  }).pipe(
    Effect.catchTags({
      AccountNotFound: (failure) =>
        Effect.fail(
          new PullRefused({
            reason: failure.message,
            sign_in_url: failure.sign_in_url,
          })
        ),
      AnswerTooLarge: (failure) => refused(failure.message),
      ServiceRefused: (failure) =>
        failure.status === 401 || failure.status === 403
          ? signInAgain(
              account,
              `Withings refused the sign-in: ${failure.reason}.`
            )
          : refused(failure.message),
      ServiceUnavailable: (failure) => refused(failure.message),
      SignInRequired: (failure) =>
        Effect.fail(
          new PullRefused({
            reason: `${failure.reason} A person has to sign in to Withings again.`,
            sign_in_url: failure.sign_in_url,
          })
        ),
      UnexpectedAnswer: (failure) => refused(failure.message),
      WithingsRefused: (failure) => {
        if (failure.status === RATE_LIMITED) {
          return refused(
            "Withings is rate limiting this app (status 601, 120 requests a minute for every account together); the next sync goes on from the last cursor."
          );
        }
        return TOKEN_REFUSED.includes(String(failure.status))
          ? signInAgain(
              account,
              `Withings refused the sign-in (status ${failure.status}): ${failure.reason}.`
            )
          : refused(failure.message);
      },
    })
  )
);
