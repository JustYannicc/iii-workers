import { Effect } from "effect";
import { constVoid } from "effect/Function";
import { isString } from "effect/Predicate";
import type { SqlClient } from "effect/sql";

import { decodeBatch, valid, weekOf, graceMs } from "./catalog.ts";
import type { Counter } from "./catalog.ts";

type Operation<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;
type Body = Parameters<typeof decodeBatch>[0];
export type Accept = (
  caller: string,
  body: Body,
  revision?: number,
  history?: string
) => Operation<boolean>;

export interface Reservation {
  readonly accept: Accept;
  readonly invalidate: () => void;
  readonly release: () => void;
}

const batch = (body: Body, now: number) => {
  const decoded = decodeBatch(body);
  if (decoded._tag === "None" || decoded.value.length === 0) {
    return;
  }
  const rows: Counter[] = [];
  const seen = new Set<string>();
  for (const row of decoded.value) {
    if (!valid(row, now)) {
      return;
    }
    const key = `${row.week}/${row.connector}/${row.action}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    rows.push(row);
  }
  return rows;
};

type Commit = () => void;
export const stageCounters = (
  add: (caller: string, rows: readonly Counter[], directory: string) => void,
  now: number,
  caller: string,
  body: Body,
  revision?: number,
  history?: string
): Commit | undefined => {
  const rows = batch(body, now);
  if (!caller.trim() || caller.length > 16_384 || !rows) {
    return;
  }
  if (
    revision === undefined ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !isString(history) ||
    !/^[a-f0-9]{64}$/u.test(history)
  ) {
    // Legacy calls are acknowledged but cannot add any counters.
    return constVoid;
  }
  const directory = `${revision}/${history}`;
  return () => {
    add(caller, rows, directory);
  };
};

type Stage = (...args: Parameters<Accept>) => Operation<Commit | undefined>;

// Match the maximum number of uploads at the door. A reservation covers
// one Access consumption, including its reply and the final deadline check.
const maximumClaims = 32;
const claimMs = 5000;
export const claims = (latest: () => number, stage: Stage) => {
  const pending = new Map<
    symbol,
    { from: string; expires: number; discard: () => void }
  >();
  const expire = () => {
    const now = performance.now();
    for (const claim of pending.values()) {
      if (claim.expires <= now) {
        claim.discard();
      }
    }
  };
  const hold = (): Reservation => {
    expire();
    if (pending.size >= maximumClaims) {
      throw new Error("Tool intake busy");
    }
    const ticket = Symbol("pending intake");
    const expires = performance.now() + claimMs;
    let used = false;
    let commit: Commit | undefined;
    const discard = () => {
      pending.delete(ticket);
      commit = undefined;
      clearTimeout(timer);
    };
    const timer = setTimeout(discard, claimMs);
    timer.unref();
    const active = () => pending.has(ticket) && performance.now() < expires;
    pending.set(ticket, { from: weekOf(latest() - graceMs), expires, discard });
    return {
      accept: (...args) =>
        Effect.gen(function* prepareCounters() {
          if (used || !active()) {
            return yield* Effect.fail("Upload reservation closed");
          }
          used = true;
          const add = yield* stage(...args);
          if (!active() || !add) {
            return false;
          }
          commit = add;
          return true;
        }),
      invalidate: discard,
      release() {
        const add = active() ? commit : undefined;
        discard();
        add?.();
      },
    };
  };
  return {
    hold,
    first: () => {
      expire();
      return pending.values().next().value?.from;
    },
    clear() {
      for (const claim of pending.values()) {
        claim.discard();
      }
    },
  };
};
