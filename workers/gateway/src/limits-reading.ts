// The pool reading `GET /v1/iii/limits` is answered from: the gateway's own management reads of
// the first instance (`auth-files`, then `auth-files/models` per account, as gateway::accounts::list
// and gateway::models::list read them), taken on the gateway's own timer and only while some key
// has asked lately. A caller never causes a management request.
import { Clock, Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { saidOnce } from "iii-effect";

import { emailOf, readAccounts, toAccount } from "./accounts.ts";
import { present } from "./fields.ts";
import type { PoolReading } from "./limits-pool.ts";
import { connect, ManagementKeys } from "./management.ts";
import type { Connection } from "./management.ts";

/** The answer of `auth-files/models`, as models.ts reads it: only the ids are kept. */
const AccountModels = Schema.Struct({
  models: Schema.Array(Schema.Struct({ id: Schema.String })),
});

/**
 * One reading: the accounts as gateway::accounts::list gives them to the gateway itself (the email
 * stands for the subscription, so a shared allowance counts once) and each enabled account's
 * models; a list that could not be read is null.
 */
export const readPool = (connection: Connection) =>
  Effect.gen(function* poolReading() {
    const { entries, observedAt } = yield* readAccounts(connection, false);
    // At most 4 at a time: below the 5 refusals at which the proxy bans an address.
    const lists = yield* Effect.forEach(
      entries,
      (entry) =>
        entry.disabled === true || entry.id === undefined
          ? Effect.succeed([entry.auth_index, null] as const)
          : connection
              .read("auth-files/models", AccountModels, { name: entry.id })
              .pipe(
                Effect.map(
                  ({ body }) =>
                    [
                      entry.auth_index,
                      body.models.map((model) => model.id),
                    ] as const
                ),
                // Unreadable: its models count as unknown, never as none.
                Effect.orElseSucceed(() => [entry.auth_index, null] as const)
              ),
      { concurrency: 4 }
    );
    const reading: PoolReading = {
      accounts: entries.map((entry) => ({
        ...toAccount(connection.instance, entry),
        ...present({ email: emailOf(entry) }),
      })),
      instance: connection.instance.name,
      modelsByAccount: new Map<string, readonly string[] | null>(lists),
      observedAt,
    };
    return reading;
  });

export interface ReadingTiming {
  /** The least time between two readings. */
  readonly refreshMs: number;
  /** How long after a key last asked the gateway keeps reading. */
  readonly activeMs: number;
}

/** The latest reading, and when a key last asked for one. */
export const poolHolder = () => {
  let latest: PoolReading | undefined;
  let askedAt = Number.NEGATIVE_INFINITY;
  return {
    asked: (now: number) => {
      askedAt = now;
    },
    askedSince: (since: number) => askedAt >= since,
    keep: (reading: PoolReading) => {
      latest = reading;
    },
    latest: () => latest,
  };
};
export type PoolHolder = ReturnType<typeof poolHolder>;

/**
 * The timer: every `refreshMs`, `read` when a key asked within `activeMs`, keeping what it read. A
 * caller only marks that it asked; this loop is the only thing that reads. A failed read leaves the
 * last reading as it was until the next tick.
 */
export const pollPool = <E, R>(
  holder: PoolHolder,
  timing: ReadingTiming,
  read: Effect.Effect<PoolReading, E, R>
) =>
  Effect.forever(
    Effect.gen(function* poolTick() {
      const now = yield* Clock.currentTimeMillis;
      if (holder.askedSince(now - timing.activeMs)) {
        const reading = yield* read.pipe(
          saidOnce("the limits reading", { say: "kind" })
        );
        if (Option.isSome(reading)) {
          holder.keep(reading.value);
        }
      }
      yield* Effect.sleep(timing.refreshMs);
    })
  );

/**
 * The timer on the first instance, forked for as long as the scope lasts. It runs only where the
 * worker has the management client (the worker's own layers give it); without it there is never a
 * reading, and the route answers 503.
 */
export const refreshPool = (holder: PoolHolder, timing: ReadingTiming) =>
  Effect.gen(function* refresher() {
    const keys = yield* Effect.serviceOption(ManagementKeys);
    const http = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isNone(keys) || Option.isNone(http)) {
      return;
    }
    yield* pollPool(
      holder,
      timing,
      connect(undefined).pipe(Effect.flatMap(readPool))
    ).pipe(
      Effect.provideService(ManagementKeys, keys.value),
      Effect.provideService(HttpClient.HttpClient, http.value),
      Effect.forkScoped
    );
  });
