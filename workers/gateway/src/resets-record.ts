// The one press an account may have under way and the uses nobody answered, in iii's state, so two
// tabs, a restart and a second gateway on the engine all see them. It holds hashes and request ids,
// never a vendor's id.
import { createHash, randomUUID } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { present } from "./fields.ts";

const SCOPE = "gateway.resets";

/** Longer than a request can still be on its way: the proxy gives a vendor 60 seconds. */
export const HOLD_MS = 3 * 60_000;

const StoredPresses = Schema.Struct({
  /** When the latest press was sent, while no answer to it is known. */
  sentAt: Schema.optionalKey(Schema.Int),
  /** Presses so far. It is in every offer, so a press makes every older question void. */
  turn: Schema.Int,
  /**
   * Uses nobody answered. One goes only when the vendor says that reset is used, or once the reset
   * has ended and is not on offer either, since a vendor can move an end. A reset missing from one
   * reading may be back in the next, so its absence alone never drops a use.
   */
  unanswered: Schema.Array(
    Schema.Struct({
      at: Schema.Int,
      /** The reset, with how many the vendor said were left: another count is another reset. */
      grant: Schema.String,
      left: Schema.Int,
      request: Schema.String,
      until: Schema.optionalKey(Schema.String),
    })
  ),
});
export type Presses = typeof StoredPresses.Type;
const decodePresses = Schema.decodeUnknownOption(StoredPresses);

export const hashOf = (...parts: readonly (number | string)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The account's presses; undefined for none. Fails when the state cannot be read as such. */
export const pressesOf = (account: string) =>
  call(stateGet, { key: account, scope: SCOPE }).pipe(
    Effect.mapError(() => "no_record" as const),
    Effect.flatMap((stored) => {
      if (stored === null || stored === undefined) {
        return Effect.succeed(undefined);
      }
      const presses = decodePresses(stored);
      return Option.isSome(presses)
        ? Effect.succeed(presses.value)
        : Effect.fail("no_record" as const);
    })
  );

/** Puts `next` in place of exactly `last`; false when another press came first. */
export const replacePresses = (
  account: string,
  last: Presses | undefined,
  next: Presses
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

type Unanswered = Presses["unanswered"][number];

/** The reset a press is for. */
export type Pressed = Pick<Unanswered, "grant" | "left" | "until">;

export const sameReset = (one: Pressed, other: Pressed) =>
  one.grant === other.grant && one.left === other.left;

/** Whether an unanswered use can still matter at `at`: its reset has not ended, or is on offer. */
export const stillMatters = (
  use: Pressed,
  at: number,
  offered: readonly Pressed[]
) =>
  use.until === undefined ||
  Date.parse(use.until) > at ||
  offered.some((reset) => sameReset(reset, use));

/**
 * A press on `reset`, one of those `offered`, at `at`: what to record before it is sent, and what
 * once the vendor answered. The same reset after a lost answer keeps its request id, as Claude Code
 * does, so a vendor that did take the first one can tell.
 */
export const nextPress = (
  last: Presses | undefined,
  at: number,
  reset: Pressed,
  offered: readonly Pressed[]
) => {
  const open = (last?.unanswered ?? []).filter((use) =>
    stillMatters(use, at, offered)
  );
  const others = open.filter((use) => !sameReset(use, reset));
  const request =
    open.find((use) => sameReset(use, reset))?.request ?? randomUUID();
  const turn = (last?.turn ?? 0) + 1;
  return {
    request,
    sent: {
      sentAt: at,
      turn,
      unanswered: [...others, { ...reset, at, request }],
    } satisfies Presses,
    /** Used: that reset is accounted for. Not used: an earlier use of it is as open as before. */
    settled: (used: boolean): Presses => ({
      turn,
      unanswered: used ? others : open,
    }),
  };
};

export const heldUntil = (last: Presses | undefined, now: number) =>
  last?.sentAt !== undefined && last.sentAt + HOLD_MS > now
    ? last.sentAt + HOLD_MS
    : undefined;
