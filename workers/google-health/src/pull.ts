// google-health::health::pull: records for the health layer, one bounded batch per call. The
// cursor (cursor.ts) says where the pass over recent days and the backfill stand; each request
// (steps.ts) moves one of them on by a page. A batch stops before a page could take it past 5000
// records or 500 windows, at the requestsPerPull setting, or when Google limits requests after
// some progress; a day's read it stopped part-way is read again whole next time (pass.ts).
import { Clock, Effect, Predicate } from "effect";
import { PullRefused } from "health/contracts";
import { EvlogLogger, implement } from "iii-effect";

import { pull } from "./contracts.ts";
import { fresh, readCursor, writeCursor } from "./cursor.ts";
import { HealthNotSetUp } from "./failures.ts";
import { TOTAL } from "./records.ts";
import { settings } from "./settings.ts";
import {
  backfillLeft,
  dropToken,
  fits,
  hasMore,
  leaveOff,
  newBatch,
  nextStep,
  runStep,
  tokenOf,
} from "./steps.ts";
import type { Step } from "./steps.ts";

const linkOf = (failure: { readonly message: string }) => {
  if (failure instanceof HealthNotSetUp) {
    return failure.set_up_url;
  }
  return Predicate.hasProperty(failure, "sign_in_url") &&
    typeof failure.sign_in_url === "string"
    ? failure.sign_in_url
    : undefined;
};

/** A pull's failure as the layer takes it: the reason, and the link when a person must act. */
const refusalOf = (failure: { readonly message: string }): PullRefused => {
  const link = linkOf(failure);
  return new PullRefused({
    reason: failure.message,
    ...(link === undefined ? {} : { sign_in_url: link }),
  });
};

const typeOf = (step: Step) =>
  step.kind === "total" ? TOTAL.type : step.pulled.type;

/** Whether Google refused a page token, which is read again from the stretch's start. */
const refusedToken = (
  failure: { readonly _tag: string },
  token: string | undefined
) =>
  failure._tag === "ServiceRefused" &&
  Predicate.hasProperty(failure, "status") &&
  failure.status === 400 &&
  token !== undefined;

export const pullLive = implement(pull, (input) =>
  Effect.gen(function* pulling() {
    const log = yield* EvlogLogger;
    const tuned = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const today = new Date(now).toISOString().slice(0, 10);
    const context = {
      account: input.account,
      earliest: tuned.backfillFrom === "" ? undefined : tuned.backfillFrom,
      now,
      today,
      tuned,
    };
    const kept = readCursor(input.cursor);
    const state = kept ?? fresh(today, tuned);
    const batch = newBatch();
    let limited = false;
    let step = nextStep(state, batch, context);
    while (
      step !== undefined &&
      batch.requests < tuned.requestsPerPull &&
      fits(step, state, batch, tuned)
    ) {
      const token = tokenOf(step, state);
      const outcome = yield* Effect.result(
        runStep(step, state, batch, context)
      );
      batch.requests += 1;
      const { requests } = batch;
      if (outcome._tag === "Failure") {
        const { failure } = outcome;
        if (failure._tag === "RateLimited" && requests > 1) {
          // Keep what this batch read; the next pull goes on from here.
          limited = true;
          break;
        }
        if (!refusedToken(failure, token)) {
          log.set({ pull: { failed_type: typeOf(step), requests } });
          return yield* refusalOf(failure);
        }
        dropToken(step, state);
      }
      step = nextStep(state, batch, context);
    }
    leaveOff(state, batch, limited);

    const more = hasMore(state);
    let cursor = "read";
    if (kept === undefined) {
      cursor = input.cursor === undefined ? "new" : "unreadable";
    }
    // Counts and type names only: never a value, a day or a device.
    log.set({
      pull: {
        backfill_left: backfillLeft(state),
        cursor,
        more,
        rate_limited: limited,
        records: batch.records.length,
        requests: batch.requests,
        skipped: batch.skipped,
        types: batch.types,
        windows: batch.complete.length,
      },
    });
    return {
      ...(batch.account === undefined ? {} : { account: batch.account }),
      ...(batch.complete.length === 0 ? {} : { complete: batch.complete }),
      cursor: writeCursor(state),
      more,
      records: batch.records,
    };
  })
);
