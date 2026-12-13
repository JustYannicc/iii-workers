// The pace across calls: every request to Twitch for one account waits until pace_ms after the
// account's last one, whichever call sent it, so walks running side by side stay within
// Twitch's 800 requests a minute per signed-in person.
import { Clock, Duration, Effect } from "effect";

import { settings } from "./settings.ts";

/** When each account may next send a request, in milliseconds: the pace across every call. */
const nextRequest = new Map<string, number>();

/** Forgets every account's turn, for tests that start a worker afresh. */
export const forgetPace = () => {
  nextRequest.clear();
};

/**
 * Waits for the account's turn: pace_ms after its last request, whichever call sent it, and never
 * before the time Twitch said its limit resets (holdUntil). Turns are handed out in order, so
 * requests sent at once go one pace apart.
 */
export const paced = (account: string | undefined) =>
  Effect.gen(function* waiting() {
    const { pace_ms } = yield* settings.get;
    const key = account ?? "";
    const now = yield* Clock.currentTimeMillis;
    const at = Math.max(now, nextRequest.get(key) ?? 0);
    nextRequest.set(key, at + pace_ms);
    if (at > now) {
      yield* Effect.sleep(Duration.millis(at - now));
    }
  });

/**
 * Holds the account's next request until `at` (milliseconds), when Twitch said its limit resets:
 * whichever call asks next waits for it.
 */
export const holdUntil = (account: string | undefined, at: number) => {
  const key = account ?? "";
  nextRequest.set(key, Math.max(nextRequest.get(key) ?? 0, at));
};

/**
 * Until when the account's requests are held, in milliseconds: its next turn, which after Twitch's
 * limit is when Twitch said it resets. 0 when it never sent one.
 */
export const heldUntil = (account: string | undefined) =>
  nextRequest.get(account ?? "") ?? 0;
