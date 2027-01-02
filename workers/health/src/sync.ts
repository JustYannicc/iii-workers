// Pulling: each source is a worker serving <provider>::health::pull, found in the engine. A sync asks it
// for what changed since the cursor the store kept, keeps each page together with its new cursor
// in one transaction, and goes on while the source says there is more, up to pages_per_sync. The
// engine's cron runs it every 15 minutes; each source is pulled when sync_every_minutes passed.
import { Effect, Result, Schema, Semaphore } from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  failureName,
} from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import type { CallFailed } from "iii-effect/contract";

import { PULL_SUFFIX, PullRefused, pullContract, sync } from "./contracts.ts";
import type { Pulled } from "./contracts.ts";
import { checked, checks } from "./freshness.ts";
import { settings } from "./settings.ts";
import { counter, cursorOf } from "./store.ts";
import { keep, unavailable } from "./write.ts";

/** One sync at a time: a scheduled one and one asked for by hand would pull the same pages twice. */
const gate = Semaphore.makeUnsafe(1);

/** How long one pull may take: a source backfilling history makes many requests in one. */
const PULL_TIMEOUT = "5 minutes";

/** The engine's own list of functions: where the layer finds its sources. */
export const listFunctions = defineFunction({
  description: "The functions on the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

/** Why a source's pull failed, and the link a person follows when they have to act. */
interface Refusal {
  reason: string;
  set_up_url?: NonNullable<PullRefused["set_up_url"]>;
  sign_in_url?: string;
}

const reasonOf = (error: PullRefused | CallFailed): Refusal => {
  if (error instanceof PullRefused) {
    const refused: Refusal = { reason: error.reason };
    if (error.set_up_url !== undefined) {
      refused.set_up_url = error.set_up_url;
    }
    if (error.sign_in_url !== undefined) {
      refused.sign_in_url = error.sign_in_url;
    }
    return refused;
  }
  return error.code === "function_not_found"
    ? { reason: "its worker is not running on the engine" }
    : { reason: error.message };
};

const pullOne = (provider: string, pages: number) =>
  Effect.gen(function* pullOneRun() {
    const contract = pullContract(provider);
    let cursor = (yield* cursorOf(provider, "").pipe(
      Effect.mapError(unavailable)
    ))?.cursor;
    let received = 0;
    let changed = 0;
    let account = "";
    for (let page = 1; page <= pages; page += 1) {
      const answer = yield* Effect.result(
        call(contract, cursor === undefined ? {} : { cursor }, {
          timeout: PULL_TIMEOUT,
        })
      );
      if (Result.isFailure(answer)) {
        return {
          account,
          changed,
          pages: page - 1,
          provider,
          received,
          status: "failed",
          ...reasonOf(answer.failure),
        } satisfies Pulled;
      }
      const out = answer.success;
      ({ account } = out);
      // One cursor per source, covering every account it has.
      const kept = yield* keep({
        account,
        complete: out.complete,
        cursor: { account: "", value: out.cursor },
        provider,
        records: out.records,
      });
      received += kept.received;
      changed += kept.changed;
      ({ cursor } = out);
      if (!out.more) {
        return {
          account,
          changed,
          pages: page,
          provider,
          received,
          status: "done",
        } satisfies Pulled;
      }
    }
    return {
      account,
      changed,
      pages,
      provider,
      received,
      status: "more",
    } satisfies Pulled;
  });

/**
 * The sources on the engine: every worker serving `<provider>::health::pull`, found by id in the
 * engine's function list as iii's judge finds its providers. No setting names one, so a caller of
 * configuration::set cannot point the layer at a function of its choosing.
 */
const sources = call(listFunctions, { include_internal: true }).pipe(
  Effect.map(({ functions }) =>
    functions
      .map(({ function_id }) => function_id)
      .filter((id) => id.endsWith(PULL_SUFFIX))
      .map((id) => id.slice(0, -PULL_SUFFIX.length))
      .filter((provider) => /^[a-z][a-z0-9-]{0,62}$/u.test(provider))
      .toSorted()
  )
);

// A refusal's text and links can name an account. Keep only the action a person can take.
const checkReason = (result: Pulled) => {
  if (result.status !== "failed") {
    return result.status === "more"
      ? "More pages are waiting for the next check."
      : null;
  }
  if (result.set_up_url !== undefined) {
    return "Finish setting up the service before checking again.";
  }
  if (result.sign_in_url !== undefined) {
    return "Sign in again to resume checks.";
  }
  return result.reason === "its worker is not running on the engine"
    ? "The source worker is not running."
    : "The source could not deliver data. Run health::sync for details.";
};

/** Pulls the given sources, or each one due, in name order. */
const run = (only: readonly string[] | undefined, dueOnly: boolean) =>
  gate.withPermits(1)(
    Effect.gen(function* runRun() {
      const current = yield* settings.get;
      const pulled: Pulled[] = [];
      if (dueOnly && current.sync_every_minutes === 0) {
        return {
          cursor: yield* counter.pipe(Effect.mapError(unavailable)),
          pulled,
        };
      }
      const prior = yield* checks;
      const found = yield* sources.pipe(
        Effect.catchTag("CallFailed", (failure) =>
          Effect.as(
            Effect.logWarning(
              `the engine's function list: ${failureName(failure)}`
            ),
            null
          )
        )
      );
      if (found === null) {
        // The engine didn't answer: that says nothing about any source, so no source is marked.
        return {
          cursor: yield* counter.pipe(Effect.mapError(unavailable)),
          pulled,
        };
      }
      const providers = new Set([
        ...found,
        ...prior.map((row) => row.provider),
      ]);
      for (const provider of [...providers].toSorted()) {
        if (only !== undefined && !only.includes(provider)) {
          continue;
        }
        if (dueOnly) {
          const last = yield* cursorOf(provider, "").pipe(
            Effect.mapError(unavailable)
          );
          if (
            last !== undefined &&
            Date.now() - last.synced_ms < current.sync_every_minutes * 60_000
          ) {
            continue;
          }
        }
        const previous = prior.find((row) => row.provider === provider);
        const result: Pulled = found.includes(provider)
          ? yield* pullOne(provider, current.pages_per_sync)
          : {
              account: "",
              changed: 0,
              pages: 0,
              provider,
              reason: "its worker is not running on the engine",
              received: 0,
              status: "failed",
            };
        yield* checked(
          provider,
          previous?.failed === 1,
          result.status === "failed",
          checkReason(result)
        );
        pulled.push(result);
      }
      const log = yield* EvlogLogger;
      log.set({
        health: {
          sync: pulled.map((one) => ({
            changed: one.changed,
            pages: one.pages,
            provider: one.provider,
            received: one.received,
            status: one.status,
          })),
        },
      });
      return {
        cursor: yield* counter.pipe(Effect.mapError(unavailable)),
        pulled,
      };
    })
  );

export const syncLive = implement(sync, ({ providers }) =>
  run(providers, false)
);

/** Every 15 minutes, the sources whose sync_every_minutes has passed. */
export const syncSchedule = schedule(
  {
    cron: "*/15 * * * *",
    description:
      "Pulls each health source whose sync_every_minutes has passed.",
    id: "health::sync::tick",
  },
  () =>
    run(undefined, true).pipe(
      Effect.asVoid,
      Effect.catchTag("StoreUnavailable", (failure) =>
        Effect.logWarning(`health sync failed: ${failureName(failure)}`)
      )
    )
);
