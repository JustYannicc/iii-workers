// The poll behind twitch::on-live and twitch::on-past-broadcast, run by changes() while something
// observes either: read the account's walk (releases.ts: who of the followed channels is live, and
// the newest videos of release_most_channels of them, kept in state for release_cache_seconds), and
// answer what changed since the cursor: a broadcast live now that was not live at the last look,
// and a past broadcast that ended since. changes() keeps the cursor and what is due behind it,
// raises each change through the engine, counts its tries, and holds the cursor until every change
// behind it is raised or given up; this file only reads Twitch.
//
// Requests per look: none while the kept walk is younger than release_cache_seconds; else one per
// 100 followed channels walked, one per 100 live channels, and one per channel for every kind in
// release_video_types (two when all three), each in the account's turn (pace.ts).
import { Clock, Context, Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, pollId } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownedIn } from "removed-accounts";

import { onLive, onPastBroadcast } from "./contracts-events.ts";
import type { Happened } from "./contracts-events.ts";
import { onAccountRemoved } from "./contracts.ts";
import { SeenJson, sortOut } from "./events-found.ts";
import type { Seen } from "./events-found.ts";
import { heldUntil } from "./pace.ts";
import { RELEASES_SCOPE, walk } from "./releases.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { FOLLOWS_SCOPE, requireScope, whoIs } from "./twitch.ts";

const livePollId = pollId(onLive.id);

const readSeen = Schema.decodeUnknownOption(SeenJson);

// How long an answer is given again to a look asked from the same cursor.
const REUSE_MS = 30_000;

/** The last answer, with the cursor it was asked from and when. */
export const Recent = Context.Reference<
  Map<
    string,
    {
      readonly cursor: string;
      readonly at: number;
      readonly answer: Poll<Happened>;
    }
  >
>("twitch/Recent", { defaultValue: () => new Map() });

/** Twitch's limit holding the account: the poll fails until it resets instead of waiting. */
const refuseWhileHeld = (account: string) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((nowMs) => {
      const until = heldUntil(account);
      return until > nowMs
        ? Effect.fail(
            new PollFailed({
              reason: `Twitch's limit holds ${account} until ${new Date(until).toISOString()}`,
              retry_after_ms: until - nowMs,
            })
          )
        : Effect.void;
    })
  );

/** A failure of the look as changes() takes it: at Twitch's limit, it waits until it resets. */
const failedAt =
  (nowMs: number, account: string | undefined) =>
  (failure: { readonly _tag: string; readonly message: string }) => {
    if (failure instanceof PollFailed) {
      return failure;
    }
    const until = heldUntil(account);
    const reason = `${failure._tag}: ${failure.message}`;
    return until > nowMs
      ? new PollFailed({ reason, retry_after_ms: until - nowMs })
      : new PollFailed({ reason });
  };

type Who = Effect.Success<ReturnType<typeof whoIs>>;

/** One look for `who`: what changed since `stored` (undefined on a first look), at `nowMs`. */
const lookAt = (stored: Seen | undefined, nowMs: number, who: Who) =>
  Effect.gen(function* look() {
    const log = yield* EvlogLogger;
    const { release_cache_seconds, release_video_types } = yield* settings.get;
    yield* requireScope(who, FOLLOWS_SCOPE);
    // Another account's cursor, or one signed in as someone else, says nothing about this one.
    const restarted: RestartReason | undefined =
      stored === undefined ||
      (stored.account === who.account && stored.user === who.userId)
        ? undefined
        : "account_changed";
    const was = restarted === undefined ? stored : undefined;
    const from = was?.from ?? nowMs;
    const { fresh, walk: read } = yield* walk(
      who,
      null,
      from,
      refuseWhileHeld(who.account)
    );
    const sorted = sortOut({
      from,
      keptMs: release_cache_seconds * 1000,
      pastRead: release_video_types.includes("archive"),
      read,
      was,
      who,
    });
    log.set({
      twitch: {
        events: {
          account: who.account,
          found: sorted.changes.length,
          requests: fresh ? read.requests : 0,
          walk: fresh ? "read" : "kept",
        },
      },
    });
    const answer: Poll<Happened> = {
      changes: sorted.changes,
      cursor: yield* Schema.encodeEffect(SeenJson)(sorted.next).pipe(
        Effect.orDie
      ),
      owner: who.owner,
      restarted,
      said: sorted.said,
    };
    return answer;
  });

/**
 * The poll changes() asks once a tick. A cursor it cannot read is never taken for a starting
 * point, which would raise nothing for what was due behind it: the look fails until a person
 * clears the records with the poll's reset.
 */
export const pollTwitch = (cursor: string | undefined) =>
  Effect.gen(function* poll() {
    const nowMs = yield* Clock.currentTimeMillis;
    const recent = yield* Recent;
    const last = recent.get("");
    if (
      cursor !== undefined &&
      last?.cursor === cursor &&
      nowMs >= last.at &&
      nowMs - last.at < REUSE_MS
    ) {
      return last.answer;
    }
    const stored = cursor === undefined ? undefined : readSeen(cursor);
    if (stored?._tag === "None") {
      return yield* new PollFailed({
        reason: `the cursor cannot be read; clear it with ${livePollId}::reset, and the next look starts from now`,
      });
    }
    const { events_account } = yield* settings.get;
    const named = events_account === "" ? undefined : events_account;
    const who = yield* whoIs(named).pipe(
      Effect.mapError(failedAt(nowMs, named))
    );
    const answer = yield* lookAt(stored?.value, nowMs, who).pipe(
      Effect.mapError(failedAt(nowMs, who.account))
    );
    if (cursor !== undefined) {
      recent.set("", { answer, at: nowMs, cursor });
    }
    return answer;
  });

/** The two events and the poll behind them. */
export const followedEvents = changes({
  also: [onPastBroadcast],
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  dueLimit: settings.get.pipe(
    Effect.map(({ events_due_limit }) => events_due_limit)
  ),
  event: onLive,
  every: settings.get.pipe(
    Effect.map(
      ({ events_poll_minutes }) => `${events_poll_minutes} minutes` as const
    )
  ),
  poll: pollTwitch,
  raisesPerLook: settings.get.pipe(
    Effect.map(({ events_raises_per_look }) => events_raises_per_look)
  ),
  // A broadcast live now is a stream; a past broadcast is a video.
  route: (change) => (change.item.live === true ? onLive : onPastBroadcast),
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [followedEvents.kept, ownedIn(RELEASES_SCOPE)],
  service: service.service,
});
