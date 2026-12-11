// Pulling: each source in the providers setting serves <provider>::health::pull. A sync asks it
// for what changed since the cursor the store kept, keeps each page together with its new cursor
// in one transaction, and goes on while the source says there is more, up to pages_per_sync. The
// engine's cron runs it every 15 minutes; each source is pulled when sync_every_minutes passed.
import { Effect, Result, Semaphore } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import { PullRefused, pullContract, sync } from "./contracts.ts";
import type { Pulled } from "./contracts.ts";
import { settings } from "./settings.ts";
import { counter, cursorOf } from "./store.ts";
import { keep, unavailable } from "./write.ts";

/** One sync at a time: a scheduled one and one asked for by hand would pull the same pages twice. */
const gate = Semaphore.makeUnsafe(1);

/** How long one pull may take: a source backfilling history makes many requests in one. */
const PULL_TIMEOUT = "5 minutes";

interface Entry {
  readonly account?: string | undefined;
  readonly provider: string;
}

const reasonOf = (error: unknown): { reason: string; sign_in_url?: string } => {
  if (error instanceof PullRefused) {
    return {
      reason: error.reason,
      ...(error.sign_in_url === undefined
        ? {}
        : { sign_in_url: error.sign_in_url }),
    };
  }
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  if (code === "function_not_found") {
    return { reason: "its worker is not running on the engine" };
  }
  return { reason: error instanceof Error ? error.message : String(error) };
};

const pullOne = (entry: Entry, pages: number) =>
  Effect.gen(function* pullOneRun() {
    const key = entry.account ?? "";
    const contract = pullContract(entry.provider);
    let cursor = (yield* cursorOf(entry.provider, key).pipe(
      Effect.mapError(unavailable)
    ))?.cursor;
    let received = 0;
    let changed = 0;
    let account = key;
    for (let page = 1; page <= pages; page += 1) {
      const answer = yield* Effect.result(
        call(
          contract,
          {
            ...(entry.account === undefined ? {} : { account: entry.account }),
            ...(cursor === undefined ? {} : { cursor }),
          },
          { timeout: PULL_TIMEOUT }
        )
      );
      if (Result.isFailure(answer)) {
        return {
          account,
          changed,
          pages: page - 1,
          provider: entry.provider,
          received,
          status: "failed",
          ...reasonOf(answer.failure),
        } satisfies Pulled;
      }
      const out = answer.success;
      account = out.account ?? key;
      // The cursor is kept under the account as configured, so the next sync finds it.
      const kept = yield* keep({
        account,
        complete: out.complete,
        cursor: { account: key, value: out.cursor },
        provider: entry.provider,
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
          provider: entry.provider,
          received,
          status: "done",
        } satisfies Pulled;
      }
    }
    return {
      account,
      changed,
      pages,
      provider: entry.provider,
      received,
      status: "more",
    } satisfies Pulled;
  });

/** Pulls the given sources, or each one due, in the order of the providers setting. */
const run = (only: readonly string[] | undefined, dueOnly: boolean) =>
  gate.withPermits(1)(
    Effect.gen(function* runRun() {
      const current = yield* settings.get;
      const pulled: Pulled[] = [];
      for (const entry of current.providers) {
        if (only !== undefined && !only.includes(entry.provider)) {
          continue;
        }
        if (dueOnly) {
          if (current.sync_every_minutes === 0) {
            continue;
          }
          const last = yield* cursorOf(
            entry.provider,
            entry.account ?? ""
          ).pipe(Effect.mapError(unavailable));
          if (
            last !== undefined &&
            Date.now() - last.synced_ms < current.sync_every_minutes * 60_000
          ) {
            continue;
          }
        }
        pulled.push(yield* pullOne(entry, current.pages_per_sync));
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
    missed: { run: "once", scope: "health" },
  },
  () =>
    run(undefined, true).pipe(
      Effect.asVoid,
      Effect.catch(({ message }) =>
        Effect.logWarning(`health sync failed: ${message}`)
      )
    )
);
