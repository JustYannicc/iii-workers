// What the durable workflows (scheduled sends, snoozes) keep for listing: one row per run in a
// state scope of iii's state worker. A waiting row is moved on once, by compare-and-set: by the
// run when its time comes, or by a cancel before that, never both.
import { randomBytes } from "node:crypto";

import { Effect, Schedule, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect";
import { stateGet, stateList, stateSet, stateSwap } from "iii-effect/state";
import { ServiceUnavailable } from "signalbox-connect/contracts";

import { InvalidTime } from "./scheduled-contracts.ts";

/** The state worker away is ServiceUnavailable to a caller, like Google away. */
export const unavailable = (failure: CallFailed) =>
  new ServiceUnavailable({
    reason: `iii's state worker did not answer: ${failure.message}`,
    service: "gmail",
  });

/** A row's id: 16 hex characters. */
export const newId = () => randomBytes(8).toString("hex");

export interface Row {
  readonly id: string;
  readonly account: string;
  readonly status: string;
}

/** The rows of one state scope, decoded with `schema`; rows that do not decode are skipped. */
export const rowsIn = <A extends Row>(
  scope: string,
  schema: Schema.Codec<A, unknown>
) => {
  const decode = Schema.decodeUnknownOption(schema);
  return {
    get: (id: string) =>
      call(stateGet, { key: id, scope }).pipe(Effect.map(decode)),
    list: (filter: {
      account?: string | undefined;
      open: (row: A) => boolean;
      all?: boolean | undefined;
    }) =>
      call(stateList, { scope }).pipe(
        Effect.mapError(unavailable),
        Effect.map((values) =>
          values
            .flatMap((value) => {
              const row = decode(value);
              return row._tag === "Some" ? [row.value] : [];
            })
            .filter(
              (row) =>
                (filter.account === undefined ||
                  row.account === filter.account) &&
                (filter.all === true || filter.open(row))
            )
        )
      ),
    put: (row: A) =>
      call(stateSet, { key: row.id, scope, value: row }).pipe(Effect.asVoid),
    /**
     * Replace `expected` with `next` only if the row is still `expected`: the run and a cancel
     * both move a waiting row on, and only one of them may.
     */
    swap: (expected: A, next: A) =>
      call(stateSwap, { expected, key: next.id, scope, value: next }).pipe(
        Effect.map((answer) => answer.swapped)
      ),
  };
};

// A time with its offset (or Z), so "08:00" never means the server's own zone.
const WITH_OFFSET = /(?:[zZ]|[+-]\d{2}:?\d{2})$/u;

/** An ISO 8601 time with its offset, as an ISO time in UTC. */
export const timeOf = (field: string, text: string) => {
  const at = Date.parse(text);
  return Number.isNaN(at) || !WITH_OFFSET.test(text)
    ? Effect.fail(
        new InvalidTime({
          reason: `${field} needs an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00`,
        })
      )
    : Effect.succeed(new Date(at).toISOString());
};

/** How long until a time; zero when it is past. */
export const untilTime = (iso: string) =>
  Math.max(0, Date.parse(iso) - Date.now());

/** Retries a state call through a short outage: up to about half a minute. */
export const throughOutage = Schedule.max([
  Schedule.exponential("500 millis"),
  Schedule.recurs(6),
]);

const LOST = new Set(["ServiceUnavailable", "UnexpectedAnswer", "CallFailed"]);

/** A failure worth asking again: the answer was lost, or Gmail is briefly unwell (429, 5xx). */
export const passing = (failure: {
  readonly _tag: string;
  readonly status?: number;
}): boolean =>
  LOST.has(failure._tag) ||
  (failure._tag === "ServiceRefused" &&
    (failure.status === 429 || (failure.status ?? 0) >= 500));
