/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The look behind youtube::on-upload and youtube::on-live: every `check_every_minutes`, walk each
// watched account's subscribed channels (walk.ts), read the details of what is new and of what was
// to go live, and raise an event per change. What the last look saw is the poll's cursor, kept in
// iii's state. A look raises first and then records what it raised by compare-and-set, so an event
// is raised at least once, never lost: a look that stops between the two, or whose record loses
// to another copy's, is raised again by a later look. Every raise of one thing carries the same
// event_id (youtube:<account>:upload:<video> or youtube:<account>:live:<video>), on which a
// subscriber drops what it already had. The first look at an account only records what is there.
//
// Quota per look and account: 1 (the channel check) + 1 per 50 subscriptions + 1 per 50 channels
// + 1 per channel + 1 per 50 videos new or waiting to go live. About 106 units for 100 channels.
import { Clock, Effect, Result, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";
import { stateGet, stateSwap } from "iii-effect/state";

import { accountUsed, requireChannel, videosById } from "./api.ts";
import { asLook } from "./budget.ts";
import { onLive, onUpload } from "./events.contracts.ts";
import { settings } from "./settings.ts";
import { itemOfVideo, videoIdOf } from "./shapes.ts";
import type { VideoAnswer } from "./shapes.ts";
import { walkUploads } from "./walk.ts";

export const WATCH_SCOPE = "youtube.watch";

// What a look reads of each channel: its newest uploads. One unit whatever the number.
const PER_CHANNEL = 10;
// The videos remembered per account, so one seen stays seen while it is among a channel's newest.
const MOST_SEEN = 5000;

const Seen = Schema.Struct({
  checked_at: Schema.String,
  live: Schema.Array(Schema.String),
  seen: Schema.Array(Schema.String),
  upcoming: Schema.Array(Schema.String),
});
type Seen = typeof Seen.Type;

/**
 * What a look found, by what YouTube says of each video: newly live (on-live once), waiting to go
 * live (looked at again next time), or a new upload (on-upload) that was never seen live.
 */
const sortOut = (
  asked: readonly string[],
  fresh: readonly string[],
  was: Seen,
  details: ReadonlyMap<string, VideoAnswer>
) => {
  const wasLive = new Set(was.live);
  const isFresh = new Set(fresh);
  const uploads: string[] = [];
  const lives: string[] = [];
  const upcoming: string[] = [];
  for (const id of asked) {
    const state = details.get(id)?.snippet?.liveBroadcastContent;
    if (state === "live" && !wasLive.has(id)) {
      lives.push(id);
    } else if (state === "upcoming") {
      upcoming.push(id);
    } else if (state !== "live" && isFresh.has(id) && !wasLive.has(id)) {
      uploads.push(id);
    }
  }
  return { lives, upcoming, uploads };
};

/** The id an event keeps however often it is raised: one per account, kind and video. */
export const eventId = (
  account: string,
  kind: "upload" | "live",
  video: string
) => `youtube:${account}:${kind}:${video}`;

/** Look at one account's subscriptions; raise what changed since the last look. */
export const checkAccount = (name: string) =>
  Effect.gen(function* check() {
    const log = yield* EvlogLogger;
    const { concurrency, releases_most_channels } = yield* settings.get;
    const account = name === "" ? undefined : name;
    const label = yield* accountUsed(account);
    const key = `cursor/${label}`;
    const stored: unknown = yield* call(stateGet, { key, scope: WATCH_SCOPE });
    const before = Schema.decodeUnknownOption(Seen)(stored);
    yield* requireChannel(account);
    const walked = yield* walkUploads({
      account,
      channels: releases_most_channels,
      concurrency,
      page: undefined,
      perChannel: PER_CHANNEL,
    });
    const ids = [
      ...new Set(walked.entries.flatMap((entry) => videoIdOf(entry) ?? [])),
    ];
    const was: Seen =
      before._tag === "Some"
        ? before.value
        : { checked_at: "", live: [], seen: [], upcoming: [] };
    const seen = new Set(was.seen);
    const fresh = ids.filter((id) => !seen.has(id));
    const asked = [...new Set([...fresh, ...was.upcoming])];
    const details = yield* videosById(account, asked, concurrency);
    const { lives, upcoming, uploads } = sortOut(asked, fresh, was, details);
    const wasLive = new Set(was.live);
    const now: Seen = {
      checked_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      // Still live: so a stream raises on-live once, and no on-upload when it ends.
      live: ids.filter(
        (id) =>
          details.get(id)?.snippet?.liveBroadcastContent === "live" ||
          (wasLive.has(id) && !details.has(id))
      ),
      seen: [...fresh, ...was.seen].slice(0, MOST_SEEN),
      upcoming,
    };
    // Raise first, then record what was raised: a look that stops between the two (a crash, a
    // copy whose record lost the race) leaves the cursor where it was, so the next look raises
    // the same things again, under the same event_id. At least once, never lost.
    const first = before._tag === "None";
    const raised = { live: 0, uploads: 0 };
    if (!first) {
      for (const id of uploads) {
        const video = details.get(id);
        if (video !== undefined) {
          yield* call(onUpload, {
            account: label,
            event_id: eventId(label, "upload", id),
            item: itemOfVideo(video),
          });
          raised.uploads += 1;
        }
      }
      for (const id of lives) {
        const video = details.get(id);
        if (video !== undefined) {
          yield* call(onLive, {
            account: label,
            event_id: eventId(label, "live", id),
            item: itemOfVideo(video),
          });
          raised.live += 1;
        }
      }
    }
    const { swapped } = yield* call(stateSwap, {
      ...(stored === null || stored === undefined ? {} : { expected: stored }),
      key,
      scope: WATCH_SCOPE,
      value: now,
    });
    log.set({
      youtube: {
        account: label,
        first,
        moved: swapped,
        raised,
        units: 1 + walked.units + Math.ceil(asked.length / 50),
      },
    });
    return { first, moved: swapped, ...raised };
    // Every request of a look counts against its share of the day's units.
  }).pipe(asLook);

/**
 * The schedule fires every five minutes; a look runs when `check_every_minutes` has passed since
 * the last one, which one copy claims by compare-and-set, so the interval is a setting that
 * changes without a restart and two copies do not both look.
 */
export const watch = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Looks at the watched accounts' subscribed channels for new uploads and live streams, and raises youtube::on-upload and youtube::on-live.",
    id: "youtube::watch",
  },
  ({ manual }) =>
    Effect.gen(function* tick() {
      const log = yield* EvlogLogger;
      const { check_every_minutes, watch_accounts } = yield* settings.get;
      if (check_every_minutes === 0 && !manual) {
        log.set({ youtube: { skipped: "off" } });
        return;
      }
      const last: unknown = yield* call(stateGet, {
        key: "looked",
        scope: WATCH_SCOPE,
      });
      const lastAt = typeof last === "string" ? Date.parse(last) : 0;
      const nowMs = yield* Clock.currentTimeMillis;
      if (!manual && nowMs - lastAt < check_every_minutes * 60_000 - 30_000) {
        log.set({ youtube: { skipped: "not due" } });
        return;
      }
      const { swapped } = yield* call(stateSwap, {
        ...(last === null || last === undefined ? {} : { expected: last }),
        key: "looked",
        scope: WATCH_SCOPE,
        value: new Date(nowMs).toISOString(),
      });
      if (!swapped) {
        log.set({ youtube: { skipped: "another copy looks" } });
        return;
      }
      const names = watch_accounts.length === 0 ? [""] : watch_accounts;
      // One account failing (signed out, the budget spent) is told on the wide event; the others
      // are still looked at.
      yield* Effect.forEach(
        names,
        (name) =>
          checkAccount(name).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                log.set({
                  youtube: { [`failed_${name || "default"}`]: String(error) },
                });
              })
            )
          ),
        { discard: true }
      );
    })
);

// The events are raised by calling them: these are what an observer is handed.
export const onUploadLive = implement(onUpload, (event) =>
  Effect.succeed(event)
);
export const onLiveLive = implement(onLive, (event) => Effect.succeed(event));
