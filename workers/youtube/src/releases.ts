/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the person follows on YouTube, and what it put out since a moment: two of the watching
// layer's operations. What is new is the costly one: about one quota unit per channel read.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { Owner } from "iii-effect-adapters/owner";
import { stateGet, stateSet, stateTake } from "iii-effect/state";
import { ownerOf } from "removed-accounts";
import { Item } from "watching/backend";

import {
  accountUsed,
  DEFAULT_LIMIT,
  MOST_PAGE,
  read,
  requireChannel,
  upTo,
  videosById,
} from "./api.ts";
import { watching } from "./contracts.ts";
import { badCursor, forLayer } from "./failures.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";
import {
  itemOfEntry,
  Subscriptions,
  subscriptionOf,
  withDetails,
} from "./shapes.ts";
import { walkUploads } from "./walk.ts";

export const subscriptionsLive = implement(
  watching.subscriptions,
  ({ account, cursor, limit }) =>
    Effect.gen(function* subscriptions() {
      const log = yield* EvlogLogger;
      // Up to `limit`, paging YouTube's 50 at a time; `next_cursor` goes on from the last.
      yield* requireChannel(account);
      const page = yield* upTo(
        limit ?? DEFAULT_LIMIT,
        cursor,
        (pageToken, maxResults) =>
          read(
            account,
            "subscriptions",
            {
              maxResults,
              mine: true,
              order: "alphabetical",
              pageToken,
              part: "snippet",
            },
            Subscriptions
          )
      );
      log.set({
        youtube: { subscriptions: page.items.length, units: 1 + page.pages },
      });
      return {
        account: yield* accountUsed(account),
        next_cursor: page.next ?? null,
        subscriptions: page.items.map(subscriptionOf),
      };
    }).pipe(forLayer(account))
);

/** Where a call for what is new goes on. */
const Resume = Schema.Struct({
  /** The walk it belongs to, kept in state while releases_cache_minutes runs. */
  walk: Schema.String,
  /** The moment asked for: a cursor goes on only for the same one. */
  since: Schema.String,
  /** The page of subscriptions its channels start at; null for the first. */
  page: Schema.NullOr(Schema.String),
  /** How many of those channels' videos, newest first, were already given. */
  given: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
type Resume = typeof Resume.Type;
const ResumeJson = Schema.fromJsonString(Resume);

const cursorOf = (resume: Resume) =>
  Buffer.from(Schema.encodeSync(ResumeJson)(resume), "utf-8").toString(
    "base64url"
  );

/** A cursor this worker gave, or a refusal: an unreadable one never starts over in silence. */
const resumeOf = (cursor: string, since: string) =>
  Effect.gen(function* reading() {
    const resume = Schema.decodeUnknownOption(ResumeJson)(
      Buffer.from(cursor, "base64url").toString("utf-8")
    );
    if (resume._tag === "None") {
      return yield* badCursor(
        "this is not a cursor youtube::watching::releases::list gave; start again without one."
      );
    }
    if (resume.value.since !== since) {
      return yield* badCursor(
        `this cursor goes on from what came out since ${resume.value.since}; ask with that since, or start again without a cursor.`
      );
    }
    return resume.value;
  });

/** A walk kept for its later pages: what came out since the moment, newest first. */
const Kept = Schema.Struct({
  // The connected account it was read for: it goes when the person removes that one.
  owner: Schema.optionalKey(Owner),
  at: Schema.Finite,
  items: Schema.Array(Item),
  next: Schema.NullOr(Schema.String),
  page: Schema.NullOr(Schema.String),
  since: Schema.String,
  // Walks kept before these counts were recorded can still serve their later pages.
  skipped: Schema.optionalKey(Schema.Int),
  capped: Schema.optionalKey(Schema.Int),
  unusable: Schema.optionalKey(Schema.Int),
  walk: Schema.String,
});
type Kept = typeof Kept.Type;

export const RELEASES_SCOPE = "youtube.releases";

// State not answering only costs the cache: the walk is read again.
const keptFor = (name: string) =>
  call(stateGet, { key: name, scope: RELEASES_SCOPE }).pipe(
    Effect.map((stored) =>
      Option.getOrUndefined(Schema.decodeUnknownOption(Kept)(stored))
    ),
    Effect.orElseSucceed((): Kept | undefined => undefined)
  );
const keep = (name: string, kept: Kept) =>
  call(stateSet, { key: name, scope: RELEASES_SCOPE, value: kept }).pipe(
    Effect.ignore
  );
// A walk past its time, or one whose last page was given, is deleted rather than left in state.
const forget = (name: string) =>
  call(stateTake, { key: name, scope: RELEASES_SCOPE }).pipe(Effect.ignore);

const publishedAt = (entry: PlaylistItemAnswer) =>
  Date.parse(entry.contentDetails?.videoPublishedAt ?? "");

/** An entry's video, by the first place that names one; an empty name is none. */
const usableId = ({ contentDetails, snippet }: PlaylistItemAnswer) =>
  [contentDetails?.videoId, snippet.resourceId?.videoId].find(
    (id) => id !== undefined && id !== ""
  );

/**
 * An entry that may be of the period, without the id or the time it takes to give it. Only the
 * video's own time says that it is older: the entry's can be the day it came to the playlist.
 */
const isUnusable = (entry: PlaylistItemAnswer, from: number) => {
  const at = publishedAt(entry);
  return Number.isNaN(at) || (at >= from && usableId(entry) === undefined);
};

/** What a walk may have missed, in words; undefined when nothing. */
const missingOf = ({ capped = 0, unusable = 0 }: Kept) => {
  const reasons: string[] = [];
  if (capped > 0) {
    reasons.push(
      `Older uploads may be missing from ${capped} ${capped === 1 ? "channel" : "channels"}, whose ${MOST_PAGE} newest do not reach back to the requested time.`
    );
  }
  if (unusable > 0) {
    reasons.push(
      `${unusable} ${unusable === 1 ? "upload" : "uploads"} came without an id or a time and ${unusable === 1 ? "is" : "are"} left out.`
    );
  }
  return reasons.length === 0
    ? undefined
    : {
        code: capped > 0 ? "too_many" : "unreadable",
        reason: reasons.join(" "),
      };
};

/** Each video since the requested time once, newest first. */
const newestSince = (entries: readonly PlaylistItemAnswer[], from: number) => {
  const found = new Map<string, { at: number; item: Item }>();
  for (const entry of entries) {
    const id = usableId(entry);
    const at = publishedAt(entry);
    if (id !== undefined && at >= from && !found.has(id)) {
      found.set(id, { at, item: itemOfEntry(entry, id) });
    }
  }
  return [...found.values()]
    .toSorted((a, b) => b.at - a.at)
    .map(({ item }) => item);
};

/**
 * The walk a page reads: the one kept in state for this cursor while releases_cache_minutes
 * runs, or a new walk of the channels from the cursor's page, kept for the pages after it.
 */
const walkFor = (input: {
  readonly account: string | undefined;
  readonly name: string;
  readonly owner: Owner | undefined;
  readonly resume: Resume | undefined;
  readonly since: string;
}) =>
  Effect.gen(function* walkOrKept() {
    const { concurrency, releases_cache_minutes, releases_most_channels } =
      yield* settings.get;
    const { account, name, owner, resume, since } = input;
    const now = yield* Clock.currentTimeMillis;
    const page = resume?.page ?? null;
    const kept = yield* keptFor(name);
    if (
      kept !== undefined &&
      now - kept.at >= releases_cache_minutes * 60_000
    ) {
      yield* forget(name);
    } else if (
      kept !== undefined &&
      resume !== undefined &&
      kept.walk === resume.walk &&
      kept.page === page &&
      kept.since === since
    ) {
      return { cached: true, units: 0, walk: kept };
    }
    yield* requireChannel(account);
    const walked = yield* walkUploads({
      account,
      channels: releases_most_channels,
      concurrency,
      page: page ?? undefined,
      perChannel: MOST_PAGE,
    });
    const from = Date.parse(since);
    const walk: Kept = {
      at: now,
      capped: [...walked.read.values()].filter(
        (uploads) =>
          uploads.length === MOST_PAGE &&
          !uploads.some((entry) => publishedAt(entry) < from)
      ).length,
      items: newestSince(walked.entries, from),
      next: walked.next ?? null,
      page,
      since,
      skipped: walked.skipped,
      unusable: walked.entries.filter((entry) => isUnusable(entry, from))
        .length,
      walk: resume?.walk ?? randomUUID(),
    };
    if (releases_cache_minutes > 0) {
      yield* keep(name, owner === undefined ? walk : { ...walk, owner });
    }
    return {
      cached: false,
      units: 1 + walked.units,
      walk,
    };
  });

/** Where the page after this one starts: within the same channels, or with the next of them. */
const nextOf = (walk: Kept, after: number): Resume | undefined => {
  if (after < walk.items.length) {
    return {
      given: after,
      page: walk.page,
      since: walk.since,
      walk: walk.walk,
    };
  }
  return walk.next === null
    ? undefined
    : { given: 0, page: walk.next, since: walk.since, walk: walk.walk };
};

/**
 * What came out since a moment: the subscribed channels, most active first, up to the setting;
 * each channel's uploads playlist; one page of each, newest first. About one unit a channel.
 * A channel that put out more than 50 since the moment asked has its older ones left out.
 * `limit` videos at a time: the cursor goes on within the same channels, read once and kept in
 * state for releases_cache_minutes, then with the next `releases_most_channels` of them.
 */
export const releasesLive = implement(
  watching.releases,
  ({ account, cursor, limit, since }) =>
    Effect.gen(function* releases() {
      const log = yield* EvlogLogger;
      const { concurrency } = yield* settings.get;
      const resume =
        cursor === undefined ? undefined : yield* resumeOf(cursor, since);
      const connected = yield* service.find(account);
      const name = connected.account;
      const { cached, units, walk } = yield* walkFor({
        account,
        name,
        owner: ownerOf(connected),
        resume,
        since,
      });
      const given = resume?.given ?? 0;
      const { capped = 0, skipped, unusable = 0 } = walk;
      const incomplete = missingOf(walk);
      const newest = walk.items.slice(given, given + (limit ?? DEFAULT_LIMIT));
      const next = nextOf(walk, given + newest.length);
      if (next?.page !== walk.page) {
        // The last page of these channels: their walk is not needed again.
        yield* forget(name);
      }
      const details = yield* videosById(
        account,
        newest.map((item) => item.id),
        concurrency
      );
      log.set({
        youtube: {
          cached,
          capped,
          releases: newest.length,
          skipped: skipped ?? 0,
          unusable,
          units: units + Math.ceil(newest.length / 50),
        },
      });
      return {
        account: name,
        items: newest.map((item) => withDetails(item, details.get(item.id))),
        next_cursor: next === undefined ? null : cursorOf(next),
        ...(skipped !== undefined && { skipped }),
        ...(incomplete !== undefined && { incomplete }),
      };
    }).pipe(forLayer(account))
);
