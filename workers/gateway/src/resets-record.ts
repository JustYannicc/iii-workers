// The one press an account may have under way, in iii's state, so two tabs, a restart and a second
// gateway on the engine all see it. It holds hashes and a request id, never a vendor's id.
import { createHash } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { present } from "./fields.ts";

const SCOPE = "gateway.resets";

/** Longer than a request can still be on its way: the proxy gives a vendor 60 seconds. */
export const HOLD_MS = 3 * 60_000;

const StoredPress = Schema.Struct({
  at: Schema.Int,
  /** The reset it was for, as the vendor listed it: another count is another reset. */
  grant: Schema.String,
  request: Schema.String,
  /** sent: no answer is known. settled: the vendor answered. */
  state: Schema.Literals(["sent", "settled"]),
  /** Presses so far. It is in every offer, so a press makes every older question void. */
  turn: Schema.Int,
});
export type Press = typeof StoredPress.Type;
const decodePress = Schema.decodeUnknownOption(StoredPress);

export const hashOf = (...parts: readonly (number | string)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The account's last press; undefined for none. Fails when the state cannot be read as one. */
export const lastPress = (account: string) =>
  call(stateGet, { key: account, scope: SCOPE }).pipe(
    Effect.mapError(() => "no_record" as const),
    Effect.flatMap((stored) => {
      if (stored === null || stored === undefined) {
        return Effect.succeed(undefined);
      }
      const press = decodePress(stored);
      return Option.isSome(press)
        ? Effect.succeed(press.value)
        : Effect.fail("no_record" as const);
    })
  );

/** Puts `next` in place of exactly `last`; false when another press came first. */
export const replacePress = (
  account: string,
  last: Press | undefined,
  next: Press
) =>
  call(stateSwap, {
    ...present({ expected: last }),
    key: account,
    scope: SCOPE,
    value: next,
  }).pipe(
    Effect.map(({ swapped }) => swapped),
    Effect.mapError(() => "no_record" as const)
  );

export const heldUntil = (press: Press | undefined, now: number) =>
  press?.state === "sent" && press.at + HOLD_MS > now
    ? press.at + HOLD_MS
    : undefined;
