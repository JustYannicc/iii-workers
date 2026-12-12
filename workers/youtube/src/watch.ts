// The look behind youtube::on-upload and youtube::on-live: every `check_every_minutes`, walk each
// watched account's subscribed channels (walk.ts), read the details of what is new and of what was
// to go live, and raise an event per change. What the last look saw is the poll's cursor, and what
// is to be raised again its due list, two records in iii's state (cursor.ts says in what order
// they are written). Each raise follows its own claim on the due list, and the look records what
// it raised afterwards, each by compare-and-set, so an event is raised at least once: a look that
// stops part way, or whose record loses to another copy's, leaves what it claimed due for a later
// look, and a raise that fails is tried again by the next.
// Every raise of one thing carries the same event_id (raise.ts), on which a subscriber drops what
// it already had. What a look found and what it records is decided in found.ts: each channel's
// first read is its starting point, and only what was raised is recorded as seen. What cannot be
// raised, or is given up after the bound on tries (cursor.ts), is said on the wide event with a
// code, under youtube.looks.<name>.
//
// Quota per look and account: 1 (the channel check) + 1 per 50 subscriptions + 1 per 50 channels
// + 1 per channel + 1 per 50 videos new, waiting to go live, or due to raise again. About 105
// units for 100 channels. The due list keeps ids only, so titles stay out of state, and each look
// reads their details again: a full list at most_due 1,000 adds 20 units a look.
import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { Item } from "watching/backend";

import { accountUsed, requireChannel, videosById } from "./api.ts";
import { asLook } from "./budget.ts";
import { codesOf } from "./codes.ts";
import {
  Copy,
  Cursors,
  readRecords,
  recordsFor,
  waitingFor,
  WATCH_SCOPE,
} from "./cursor.ts";
import { CursorNotRecorded, CursorUnreadable } from "./errors.ts";
import {
  heldCursor,
  NOTHING_SEEN,
  nextSeen,
  sortOut,
  whatToAsk,
} from "./found.ts";
import { newOrder, newShare, planRaises, raisePlanned } from "./raise.ts";
import { settings } from "./settings.ts";
import { itemOfEntry, itemOfVideo } from "./shapes.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";
import { walkUploads } from "./walk.ts";

export { Cursors, MOST_TRIES, WATCH_SCOPE } from "./cursor.ts";

// What a look reads of each channel: its newest uploads. One unit whatever the number.
const PER_CHANNEL = 10;
/** Where a look's codes go on the wide event: the name in watch_accounts, or `default`. */
export const lookKey = (name: string) => name || "default";

/** When an entry's video came out, in ms: its own time, else the entry's; unknown, the oldest. */
const publishedOf = (entry: PlaylistItemAnswer | undefined) => {
  const at = Date.parse(
    entry?.contentDetails?.videoPublishedAt ?? entry?.snippet.publishedAt ?? ""
  );
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/** Look at one account's subscriptions; raise what changed since the last look. */
export const checkAccount = (name: string) =>
  Effect.gen(function* check() {
    const log = yield* EvlogLogger;
    const cursors = yield* Cursors;
    const {
      concurrency,
      most_due,
      raises_for_new_percent,
      raises_per_look,
      releases_most_channels,
    } = yield* settings.get;
    const account = name === "" ? undefined : name;
    const label = yield* accountUsed(account);
    const read = yield* readRecords(cursors, label);
    const { seen: before } = read.cursor;
    const { record: dueRecord } = read.due;
    const { unreadable } = read;
    // A record that no longer reads (another version wrote it, or it was changed by hand), or a due
    // list cleared from beside its cursor, stops the look, raising and recording nothing, until
    // both are cleared.
    if (unreadable !== undefined) {
      log.set({
        youtube: {
          looks: {
            [lookKey(name)]: { account: label, problem: "cursor_unreadable" },
          },
        },
      });
      return yield* new CursorUnreadable({
        account: label,
        key: unreadable,
        scope: WATCH_SCOPE,
      });
    }
    yield* requireChannel(account);
    const walked = yield* walkUploads({
      account,
      channels: releases_most_channels,
      concurrency,
      page: undefined,
      perChannel: PER_CHANNEL,
    });
    const was = before._tag === "Some" ? before.value : NOTHING_SEEN;
    const due = dueRecord.retry;
    const look = whatToAsk(
      was,
      due,
      walked.read,
      walked.channelOf,
      PER_CHANNEL
    );
    const { asked, entries } = look;
    // A video whose answer does not say whether it is live is one YouTube gave no details for.
    const details = new Map(
      [...(yield* videosById(account, asked, concurrency, true))].filter(
        ([, video]) => video.snippet?.liveBroadcastContent !== undefined
      )
    );
    // This copy's memory: what it counted, and what has waited, per account.
    const copy = yield* Copy;
    const wait = waitingFor(label, copy);
    const found = sortOut(
      look,
      was,
      due,
      details,
      (id) => walked.skipped > 0 && wait.may(id)
    );
    const nowMs = yield* Clock.currentTimeMillis;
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
    const first = before._tag === "None";
    const records = recordsFor({ cursors, label, read });
    // A full due list holds the look: it raises only what is due, and records nothing new.
    const held = due.length >= most_due;
    // A first look and a held one raise only what is due: nothing new for a first look, but what
    // a due list kept when the cursor alone was cleared is still raised, never dropped unsaid.
    const lookingAt =
      first || held ? { ...found, lives: [], uploads: [] } : found;
    const order = newOrder(walked.read, publishedOf);
    const plan = planRaises({
      // Each channel in its list's order, channels taken by which next video came out first.
      rank: (id) => order.get(id) ?? Number.NEGATIVE_INFINITY,
      // Only a video whose entry is gone may come back with a channel that was skipped.
      canWait: (id) => walked.skipped > 0 && !entries.has(id) && wait.may(id),
      found: lookingAt,
      itemOf,
      label,
      perLook: raises_per_look,
      forNew: newShare(raises_per_look, raises_for_new_percent),
      room: most_due,
    });
    // What this look gives up is said before any write: one that lands and whose look is then
    // stopped (its call's timeout) still has it said, at least once, never zero.
    if (plan.givenUp.length > 0) {
      log.set({
        youtube: {
          looks: { [lookKey(name)]: { account: label, gave_up: plan.givenUp } },
        },
      });
    }
    // Each raise follows its own claim: the event's try, taken on the due list by compare-and-set
    // right before it is raised.
    const {
      again,
      raised: counts,
      unclaimed,
    } = yield* raisePlanned({
      claim: records.claim,
      fromEntry: (id) => !details.has(id),
      itemOf,
      label,
      plan,
    });
    const { missing_details, raise_failed, ...raised } = counts;
    // Held, the cursor stays as it was but for what left the due list.
    // What left the due list this look: raised and landed, given up, or nothing to raise it with.
    const stillDue = new Set(again.map(({ id }) => id));
    const left = [...plan.raise, ...plan.dropped].flatMap(({ id }) =>
      stillDue.has(id) || unclaimed.has(id) ? [] : [id]
    );
    const heldNow = left.length > 0 ? heldCursor(was, left) : undefined;
    const now = held
      ? heldNow
      : nextSeen({
          again,
          channelOf: walked.channelOf,
          checkedAt: new Date(nowMs).toISOString(),
          details,
          look,
          read: walked.read,
          skipped: walked.skippedChannels,
          upcoming: found.upcoming,
          was,
          left,
          withheld: new Set([...plan.withheld, ...plan.deferred, ...unclaimed]),
        });
    const swapped = yield* records.record({ cursor: now, due: again });
    // A write that failed outright (the state worker refusing) counts as not recorded, like one
    // that lost the race, and is said on the wide event.
    const swapFailure = records.refusal();
    wait.keep([
      ...(swapped && now !== undefined ? now : was).upcoming,
      ...records.due().map(({ id }) => id),
    ]);
    // Keyed by the name in watch_accounts: every account's look writes into the schedule's one
    // wide event, and a look that fails adds `failed` under the same key.
    const summary = {
      account: label,
      first,
      moved: swapped,
      raised,
      units: 1 + walked.units + Math.ceil(asked.length / 50),
      ...codesOf({
        beyond: look.beyond,
        more: plan.later.length + plan.deferred.size,
        // A held look says how many were due as it began, even when it drained them all; a look
        // that kept new ones back, how many it took on: the list was full either way.
        due: Math.max(
          held ? due.length : 0,
          plan.withheld.size > 0
            ? plan.raise.length +
                plan.waiting.length +
                plan.dropped.length +
                plan.later.length
            : 0
        ),
        first,
        // Said again here, with the look's other codes.
        gaveUp: plan.givenUp,
        missing_details,
        not_raised: plan.notRaised + found.unknown,
        raise_failed,
        record_failed: swapFailure,
        skipped: walked.skipped,
      }),
    };
    log.set({ youtube: { looks: { [lookKey(name)]: summary } } });
    // A write iii's state refused (not one lost to another copy's) fails the look with its code.
    if (swapFailure !== undefined) {
      return yield* new CursorNotRecorded({
        account: label,
        reason: swapFailure,
      });
    }
    return { ...raised, first, moved: swapped };
    // Every request of a look counts against its share of the day's units.
  }).pipe(asLook);
