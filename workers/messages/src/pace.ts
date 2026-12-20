// Writes that reach other people keep a person's pace, whoever calls: per account, a most per
// minute and per hour, counted in iii's state worker so a restart does not reset them. Each account
// of a network (two WhatsApp numbers) keeps its own pace, as each is its own phone to the network.
import { Duration, Effect } from "effect";
import { RateLimiter } from "effect/persistence";

import { BackendUnavailable, TooFast } from "./model.ts";
import { settings } from "./settings.ts";

/** Keeps the pace of `account` (the hub's id, `<backend>:<the backend's id>`) on `network`. */
export const pace = (network: string, account: string) =>
  Effect.gen(function* pacing() {
    const limiter = yield* RateLimiter.RateLimiter;
    const { sendsPerHour, sendsPerMinute } = yield* settings.get;
    for (const [window, limit] of [
      ["1 minute", sendsPerMinute],
      ["1 hour", sendsPerHour],
    ] as const) {
      // Fails closed: a write whose pace cannot be counted is not made.
      yield* limiter
        .consume({
          algorithm: "fixed-window",
          key: `messages.pace:${network}:${account}:${window}`,
          limit,
          onExceeded: "fail",
          window,
        })
        .pipe(
          Effect.mapError(({ reason }) =>
            reason._tag === "RateLimitExceeded"
              ? new TooFast({
                  network,
                  retry_after_seconds: Math.max(
                    1,
                    Math.ceil(Duration.toSeconds(reason.retryAfter))
                  ),
                })
              : new BackendUnavailable({
                  backend: "messages",
                  reason:
                    "the pace of writes could not be counted, so nothing was sent",
                })
          )
        );
    }
  });
