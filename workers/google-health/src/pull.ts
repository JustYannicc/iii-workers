// google-health::health::pull: records for the health layer, one bounded batch of one account per
// call. Which account is read is accounts.ts; the cursor (cursor.ts) says, per account, where the
// pass over recent days and the backfill stand; each request
// (steps.ts) moves one of them on by a page. A batch stops before a page could take it past 5000
// records or 500 windows, at the requestsPerPull setting, or when Google limits requests after
// some progress; a day's read it stopped part-way is read again whole next time (pass.ts).
import { Clock, Effect, Predicate } from "effect";
import { PullRefused } from "health/contracts";
import { EvlogLogger, implement } from "iii-effect";

import { after, listed, noneReady, pick, settle } from "./accounts.ts";
import { pull } from "./contracts.ts";
import { fresh, readCursor, writeCursor } from "./cursor.ts";
import type { State, States } from "./cursor.ts";
import { HealthNotSetUp } from "./failures.ts";
import type { Building } from "./points.ts";
import { TOTAL } from "./records.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";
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
    Predicate.isString(failure.sign_in_url)
    ? failure.sign_in_url
    : undefined;
};

/** A pull's failure as the layer takes it: the reason, and the links when a person must act. */
interface PullRefusal {
  reason: string;
  set_up_url?: NonNullable<PullRefused["set_up_url"]>;
  sign_in_url?: string;
}

const refusalOf = (failure: { readonly message: string }): PullRefused => {
  const refusal: PullRefusal = { reason: failure.message };
  if (failure instanceof HealthNotSetUp) {
    refusal.set_up_url = failure.set_up_url;
    // Keep the existing link for readers that used sign_in_url for this setup page.
    refusal.sign_in_url = failure.set_up_url;
  } else {
    const link = linkOf(failure);
    if (link !== undefined) {
      refusal.sign_in_url = link;
    }
  }
  return new PullRefused(refusal);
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

/** One account's batch: requests one at a time from its state, until the answer is full. */
const readAccount = Effect.fnUntraced(function* readAccount(
  account: string | undefined,
  state: State,
  tuned: Settings,
  now: number
) {
  const today = new Date(now).toISOString().slice(0, 10);
  const context = {
    account,
    earliest: tuned.backfillFrom === "" ? undefined : tuned.backfillFrom,
    now,
    today,
    tuned,
  };
  const batch = newBatch();
  let limited = false;
  let step = nextStep(state, batch, context);
  while (
    step !== undefined &&
    batch.requests < tuned.requestsPerPull &&
    fits(step, state, batch, tuned)
  ) {
    const token = tokenOf(step, state);
    const outcome = yield* Effect.result(runStep(step, state, batch, context));
    batch.requests += 1;
    if (outcome._tag === "Failure") {
      const { failure } = outcome;
      if (failure._tag === "RateLimited" && batch.requests > 1) {
        // Keep what this batch read; the next pull goes on from here.
        limited = true;
        break;
      }
      if (!refusedToken(failure, token)) {
        return yield* Effect.fail({
          failure,
          requests: batch.requests,
          type: typeOf(step),
        });
      }
      dropToken(step, state);
    }
    step = nextStep(state, batch, context);
  }
  leaveOff(state, batch, limited);
  return { batch, limited };
});

const fallbackKey = "";

/** How the cursor was found, for the wide event. */
const cursorWas = (given: string | undefined, kept: States | undefined) => {
  if (kept !== undefined) {
    return "read";
  }
  return given === undefined ? "new" : "unreadable";
};

export const pullLive = implement(pull, (input) =>
  Effect.gen(function* pulling() {
    const log = yield* EvlogLogger;
    const tuned = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const accounts = yield* listed;
    const kept = readCursor(input.cursor);
    const states: States = kept ?? { accounts: {} };
    const { ready } = accounts;
    // Account names only, never who they are.
    log.set({
      accounts: {
        ready,
        waiting: accounts.waiting.map((each) => each.account),
      },
    });
    const nobody = noneReady(accounts);
    if (nobody !== undefined) {
      return yield* nobody;
    }
    // With no account listed, the account connect uses by default is asked, so connect's own
    // AccountNotFound or SignInRequired, with its link, reaches the layer.
    const name =
      ready.length === 0 ? accounts.fallback : pick(ready, states.at);
    const today = new Date(now).toISOString().slice(0, 10);
    // A copy: a pull that fails keeps the account where it was, as the records it read are lost.
    const state = structuredClone(
      states.accounts[name ?? fallbackKey] ?? fresh(today, tuned)
    );
    const read = yield* Effect.result(readAccount(name, state, tuned, now));
    if (read._tag === "Failure") {
      const { failure, requests, type } = read.failure;
      log.set({ pull: { failed_type: type, requests } });
      if (ready.length <= 1 || name === undefined) {
        return yield* refusalOf(failure);
      }
      // Another account can still be read: this one is tried again next round.
      const next = after(ready, name);
      // Its place among the ready accounts listed above, never its name a second time.
      log.set({ pull: { passed_over: ready.indexOf(name) } });
      return {
        account: name,
        cursor: writeCursor(settle(states, accounts, next)),
        more: next !== undefined,
        records: [],
      };
    }
    const { batch, limited } = read.success;
    const answered = batch.account ?? name ?? fallbackKey;
    states.accounts[answered] = state;
    const going = hasMore(state);
    const next = going ? answered : after(ready, answered);
    const more = going || next !== undefined;
    // Counts and type names only: never a value, a day or a device.
    log.set({
      pull: {
        account: answered,
        backfill_left: backfillLeft(state),
        cursor: cursorWas(input.cursor, kept),
        more,
        rate_limited: limited,
        records: batch.records.length,
        requests: batch.requests,
        skipped: batch.skipped,
        types: batch.types,
        windows: batch.complete.length,
      },
    });
    const answer: Building<typeof pull.output.Type> = {
      account: answered,
      cursor: writeCursor(settle(states, accounts, next)),
      more,
      records: batch.records,
    };
    if (batch.complete.length > 0) {
      answer.complete = batch.complete;
    }
    return answer;
  })
);
