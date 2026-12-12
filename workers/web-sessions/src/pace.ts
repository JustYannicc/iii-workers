// A person's pace: one page load or JSON call per account at a time, never faster than a floor no
// setting can lower, and remembered across restarts, so stopping the worker is no way to go
// faster. The setting and a site's own pace can only slow it down.
import { Clock, Context, Effect, Layer } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import { TooFast } from "./contracts.ts";

/** The least time between two requests for one account, whatever the settings say. */
export const FLOOR_MS = 1000;

const SCOPE = "web-sessions.pace";

export interface PaceShape {
  /**
   * Waits for the account's next turn at the site, at most `mostWaitMs`; beyond that fails with
   * TooFast, saying when to come back. Every page load and JSON call takes a turn.
   */
  readonly turn: (
    site: string,
    account: string,
    gapMs: number,
    mostWaitMs: number
  ) => Effect.Effect<void, TooFast>;
}

export class Pace extends Context.Service<Pace, PaceShape>()(
  "web-sessions/Pace"
) {}

/**
 * Turns at `floorMs` or slower, each account's next turn kept in iii's `state` too: the first
 * turn after a start waits for the one the last run of the worker promised. One worker serves an
 * engine's web sessions, so memory decides between calls of this run.
 */
export const paceWith = (
  floorMs: number
): Layer.Layer<Pace, never, IIIWorker> =>
  Layer.effect(
    Pace,
    Effect.gen(function* make() {
      const engine = yield* Effect.context<IIIWorker>();
      const next = new Map<string, number>();
      const stored = (key: string) =>
        call(stateGet, { key, scope: SCOPE }).pipe(
          Effect.map((value) => (typeof value === "number" ? value : 0)),
          Effect.orElseSucceed(() => 0),
          Effect.provideContext(engine)
        );
      // Best effort: a state worker that is away slows nobody down in this run.
      const keep = (key: string, at: number) =>
        call(stateSet, { key, scope: SCOPE, value: at }).pipe(
          Effect.ignore,
          Effect.provideContext(engine)
        );
      return Pace.of({
        turn: (site, account, gapMs, mostWaitMs) =>
          Effect.gen(function* takeTurn() {
            const key = `${site}/${account}`;
            if (!next.has(key)) {
              // Another call may have taken a turn while this one read: the later one holds.
              const kept = yield* stored(key);
              next.set(key, Math.max(next.get(key) ?? 0, kept));
            }
            const now = yield* Clock.currentTimeMillis;
            const at = Math.max(now, next.get(key) ?? 0);
            const wait = at - now;
            if (wait > mostWaitMs) {
              return yield* new TooFast({ retry_after_ms: wait, site });
            }
            const after = at + Math.max(gapMs, floorMs);
            next.set(key, after);
            yield* keep(key, after);
            return yield* wait > 0 ? Effect.sleep(wait) : Effect.void;
          }),
      });
    })
  );

/** The pace web-sessions runs at. */
export const pace = paceWith(FLOOR_MS);
