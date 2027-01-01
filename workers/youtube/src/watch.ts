// The poll behind youtube::on-upload and youtube::on-live, run by changes() while something
// observes either: per watched account, walk the subscribed channels (walk.ts), read the details
// of what is new and of what was to go live, decide what changed (found.ts), and answer the
// changes in the order they go out, with the cursor the look will have seen once they all went
// out. changes() keeps the cursor and what is due behind it, raises each change through the
// engine, counts its tries, and holds the cursor until every change behind it is raised or given
// up; this file only reads YouTube.
//
// A held look is asked again a second after it raised its share (`more_due`): an answer from the
// same cursor given less than half a minute before is answered again rather than read again, as
// the same cursor and the same answers from YouTube find the same changes.
//
// Quota per look and account: 1 (the channel check) + 1 per 50 subscriptions + 1 per 50 channels
// + 1 per channel + 1 per 50 videos new or waiting to go live. About 105 units for 100 channels.
import { Clock, Context, Effect, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";
import { changes, PollFailed, pollId } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { stateGet } from "iii-effect/state";
import { forgetsRemoved, ownedIn, ownerOf } from "removed-accounts";
import type { Item } from "watching/backend";

import { channelChecks } from "./accounts.ts";
import { requireChannel, videosById } from "./api.ts";
import { asLook, untilDayTurns } from "./budget.ts";
import { onAccountRemoved } from "./contracts.ts";
import { QuotaBudgetSpent, QuotaExceeded } from "./errors.ts";
import { onLive, onUpload } from "./events.contracts.ts";
import type { Happened } from "./events.contracts.ts";
import {
  NOTHING_SEEN,
  nextSeen,
  SeenJson,
  sortOut,
  whatToAsk,
} from "./found.ts";
import type { Seen } from "./found.ts";
import { eventId, newOrder } from "./order.ts";
import type { Kind } from "./order.ts";
import { RELEASES_SCOPE } from "./releases.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { itemOfEntry, itemOfVideo } from "./shapes.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";
import { walkUploads } from "./walk.ts";

const uploadsPollId = pollId(onUpload.id);

// What a look reads of each channel: its newest uploads. One unit whatever the number.
const PER_CHANNEL = 10;

/** Where the look before changes() kept its records; read only to say they are left over. */
const OLD_SCOPE = "youtube.watch";

// How long an answer is given again to a look asked from the same cursor.
const REUSE_MS = 30_000;

/** Where a look's own fields go on the wide event: the name in watch_accounts, or `default`. */
const lookKey = (name: string) => name || "default";

const readSeen = Schema.decodeUnknownOption(SeenJson);

/** The last answer per watched account, with the cursor it was asked from and when. */
export const Recent = Context.Reference<
  Map<
    string,
    {
      readonly cursor: string;
      readonly at: number;
      readonly answer: Poll<Happened>;
    }
  >
>("youtube/Recent", { defaultValue: () => new Map() });

/** When an entry's video came out, in ms: its own time, else the entry's; unknown, the oldest. */
const publishedOf = (entry: PlaylistItemAnswer | undefined) => {
  const at = Date.parse(
    entry?.contentDetails?.videoPublishedAt ?? entry?.snippet.publishedAt ?? ""
  );
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/**
 * A failure of the look as changes() takes it: YouTube's quota or this engine's budget spent waits
 * until the API's day turns; anything else (a sign-in, a 5xx, the state worker) backs off.
 */
const failedAt =
  (nowMs: number) =>
  (failure: { readonly _tag: string; readonly message: string }) => {
    const spent =
      failure instanceof QuotaBudgetSpent ||
      (failure instanceof QuotaExceeded && failure.code === "quotaExceeded");
    const reason = `${failure._tag}: ${failure.message}`;
    return spent
      ? new PollFailed({ reason, retry_after_ms: untilDayTurns(nowMs) })
      : new PollFailed({ reason });
  };

/** A video found, with the kind of change it is. */
const of = (kind: Kind) => (id: string) => ({ id, kind });

/** The codes of this worker's own a look says, as `<code>:<count>`, only those that happened. */
const counted = (counts: Readonly<Record<string, number>>) =>
  Object.entries(counts).flatMap(([code, count]) =>
    count > 0 ? [`${code}:${count}`] : []
  );

/** On a first look, whether the look before changes() left its records for this account. */
const oldRecords = (label: string) =>
  call(stateGet, { key: `cursor/${label}`, scope: OLD_SCOPE }).pipe(
    Effect.map((stored) =>
      stored === null || stored === undefined
        ? []
        : [
            `old_look_records: delete cursor/${label} and due/${label} in ${OLD_SCOPE}`,
          ]
    ),
    // Only a note: a state worker that does not answer here holds no look back.
    Effect.orElseSucceed((): string[] => [])
  );

/**
 * One look at one watched account (`name`, "" for the default): what changed since the cursor it
 * was asked from, `stored` (undefined on a first look).
 */
const lookAt = (stored: Seen | undefined, name: string) =>
  Effect.gen(function* look() {
    const log = yield* EvlogLogger;
    const { concurrency, releases_most_channels } = yield* settings.get;
    const account = name === "" ? undefined : name;
    const connected = yield* service.find(account);
    const label = connected.account;
    const first = stored === undefined;
    const said = first ? yield* oldRecords(label) : [];
    // Another account's cursor says nothing about this one: start again from now.
    const restarted: RestartReason | undefined =
      stored === undefined || stored.account === label
        ? undefined
        : "account_changed";
    const was =
      stored === undefined || restarted !== undefined ? NOTHING_SEEN : stored;
    // A first look and a restart raise nothing: what exists now is the starting point.
    const raising = !first && restarted === undefined;
    yield* requireChannel(account);
    const walked = yield* walkUploads({
      account,
      channels: releases_most_channels,
      concurrency,
      page: undefined,
      perChannel: PER_CHANNEL,
    });
    const asking = whatToAsk(was, walked.read, walked.channelOf, PER_CHANNEL);
    const { asked, entries } = asking;
    // A video whose answer does not say whether it is live is one YouTube gave no details for.
    const details = new Map(
      [...(yield* videosById(account, asked, concurrency, true))].filter(
        ([, video]) => video.snippet?.liveBroadcastContent !== undefined
      )
    );
    const found = sortOut(asking, was, details, walked.skipped > 0);
    // A video whose details YouTube left out is raised with what its playlist entry shows, when
    // the entry names the video's channel: YouTube's stand-ins ("Private video", "Deleted video")
    // name none, and leave nothing to raise.
    const itemOf = (id: string): Item | undefined => {
      const video = details.get(id);
      if (video !== undefined) {
        return itemOfVideo(video);
      }
      const entry = entries.get(id);
      return entry?.snippet.videoOwnerChannelId === undefined
        ? undefined
        : itemOfEntry(entry, id);
    };
    const order = newOrder(walked.read, publishedOf);
    const rank = (id: string) => order.get(id) ?? Number.NEGATIVE_INFINITY;
    const candidates = [
      ...found.uploads.map(of("upload")),
      ...found.lives.map(of("live")),
    ].toSorted((a, b) => rank(a.id) - rank(b.id));
    const changed = candidates.flatMap(({ id, kind }): Happened[] => {
      const item = itemOf(id);
      return item === undefined
        ? []
        : [{ account: label, event_id: eventId(label, kind, id), item }];
    });
    const nowMs = yield* Clock.currentTimeMillis;
    const next = nextSeen({
      account: label,
      channelOf: walked.channelOf,
      checkedAt: new Date(nowMs).toISOString(),
      details,
      look: asking,
      read: walked.read,
      skipped: walked.skippedChannels,
      upcoming: found.upcoming,
      waits: found.waits,
      was,
    });
    const codes = raising
      ? counted({
          beyond_newest: asking.beyond,
          missing_details: changed.filter(({ item }) => !details.has(item.id))
            .length,
          not_raised: candidates.length - changed.length + found.unknown,
        })
      : [];
    log.set({
      youtube: {
        looks: {
          [lookKey(name)]: {
            account: label,
            found: changed.length,
            units: 1 + walked.units + Math.ceil(asked.length / 50),
          },
        },
      },
    });
    const answer: Poll<Happened> = {
      changes: raising ? changed : [],
      cursor: yield* Schema.encodeEffect(SeenJson)(next).pipe(Effect.orDie),
      owner: ownerOf(connected),
      restarted,
      said: [...said, ...codes],
      unreadable: walked.skippedChannels,
    };
    return answer;
  }).pipe(asLook);

/**
 * The poll changes() asks once per watched account and tick. A cursor it cannot read is never
 * taken for a starting point, which would raise nothing for what was due behind it: the look
 * fails until a person clears the account's records with the poll's reset.
 */
export const pollUploads = (cursor: string | undefined, name: string) =>
  Effect.gen(function* poll() {
    const nowMs = yield* Clock.currentTimeMillis;
    const recent = yield* Recent;
    const last = recent.get(name);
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
        reason: `the cursor of ${name || "the default account"} cannot be read; clear it with ${uploadsPollId}::reset (key "${name}"), and the next look starts from now`,
      });
    }
    const answer = yield* lookAt(stored?.value, name).pipe(
      Effect.mapError(failedAt(nowMs))
    );
    if (cursor !== undefined) {
      recent.set(name, { answer, at: nowMs, cursor });
    }
    return answer;
  });

/** The two events and the poll behind them. */
export const uploadEvents = changes({
  also: [onLive],
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  dueLimit: settings.get.pipe(Effect.map(({ most_due }) => most_due)),
  event: onUpload,
  // Stopped (0), the clock still ticks every five minutes, looking at no account.
  every: settings.get.pipe(
    Effect.map(
      ({ check_every_minutes }) =>
        `${check_every_minutes === 0 ? 5 : check_every_minutes} minutes` as const
    )
  ),
  // One record, lock and due list per watched account, by its name ("" for the default); none
  // while stopped, so the records stay as they were, what was due behind a held cursor included.
  keys: settings.get.pipe(
    Effect.map(({ check_every_minutes, watch_accounts }) => {
      if (check_every_minutes === 0) {
        return [];
      }
      return watch_accounts.length === 0 ? [""] : watch_accounts;
    })
  ),
  poll: pollUploads,
  raisesPerLook: settings.get.pipe(
    Effect.map(({ raises_per_look }) => raises_per_look)
  ),
  // A change is live only when YouTube's details said so, which is what the item's live says.
  route: (change) => (change.item.live === true ? onLive : onUpload),
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [uploadEvents.kept, ownedIn(RELEASES_SCOPE), channelChecks],
  service: service.service,
});
