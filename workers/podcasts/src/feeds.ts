// The functions that manage the followed feeds, and the job that reads those whose turn it is.
import { Clock, Effect, Redacted, Result } from "effect";
import { implement, raise } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";
import { implementDescription } from "person-approval";

import {
  dropAddress,
  holdsKey,
  keptAddress,
  ownName,
  siteOf,
} from "./addresses.ts";
import { feedOf } from "./answers.ts";
import { askHost } from "./ask-host.ts";
import {
  add,
  describeRemove,
  follow,
  getFeed,
  listFeeds,
  move,
  onFeedsChange,
  refresh,
  remove,
  resume,
  unfollow,
} from "./contracts.ts";
import { PrivateAddress } from "./errors.ts";
import * as store from "./feed-store.ts";
import { alikesOf, knownMarks } from "./marks.ts";
import type { FeedsChange } from "./own.contracts.ts";
import { refreshed } from "./read.ts";
import { together } from "./tables.ts";
import {
  alreadyFollowed,
  answered,
  note,
  isOwn,
  readFrom,
  takeUp,
  takeUpAgain,
  usable,
} from "./take-up.ts";

/** A feed asked again within this is not asked: a person pressing twice, an agent in a loop. */
const JUST_READ_MS = 60_000;
/** Feeds read at one tick, a minute apart; the rest have their turn at the next. */
const PER_TICK = 20;
const AT_ONCE = 4;

export const onFeedsChangeLive = implement(onFeedsChange, (change) =>
  Effect.as(note(change), change)
);

/** Tells the page to read again. One that hears nothing shows the change when it is opened next. */
export const said = (change: FeedsChange["change"]) =>
  raise(onFeedsChange, { change }).pipe(
    Effect.asVoid,
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.logWarning(`${onFeedsChange.id} was not raised (${code})`)
    )
  );

export const followLive = implement(
  follow,
  ({ address: text, public: open, secret }) =>
    Effect.gen(function* followHandler() {
      if (secret !== undefined) {
        const name = secret.replace(/^secret:\/\//u, "");
        return yield* takeUp(yield* keptAddress(name), true, name);
      }
      const address = yield* usable(text ?? "");
      if (address.username !== undefined || holdsKey(new URL(address.url))) {
        return yield* new PrivateAddress({ host: siteOf(address.url) });
      }
      return yield* takeUp(Redacted.make(address), isOwn(address, open));
    })
);

export const addLive = implement(
  add,
  ({ address: text, public: open, ...signIn }) =>
    Effect.gen(function* addHandler() {
      const address = yield* usable(text, signIn);
      // The person said which: what an address looks like decides nothing here.
      const feed = yield* takeUp(
        Redacted.make(address),
        address.username !== undefined || open !== true
      );
      yield* said("added");
      return feed;
    })
);

export const moveLive = implement(
  move,
  ({ address: text, id, public: open, ...signIn }) =>
    Effect.gen(function* moveHandler() {
      yield* note({ feed: id });
      const row = yield* store.feedById(id);
      const address = yield* usable(text, signIn);
      const marks = yield* knownMarks;
      const other = yield* store.feedAt(alikesOf(marks, [address.url]), id);
      if (other !== undefined) {
        return yield* alreadyFollowed(other);
      }
      // Read before anything changes: a wrong address leaves the feed as it was.
      yield* askHost(Redacted.make(address));
      const own = address.username !== undefined || open !== true;
      yield* refreshed(yield* readFrom(row, address, own));
      yield* said("moved");
      return yield* answered(id);
    })
);

export const listFeedsLive = implement(listFeeds, ({ unfollowed }) =>
  Effect.gen(function* listHandler() {
    const feeds = (yield* store.listFeeds(unfollowed === true)).map((row) =>
      feedOf(row)
    );
    yield* note({ feeds: feeds.length });
    return { feeds };
  })
);

export const getFeedLive = implement(getFeed, ({ id }) =>
  Effect.andThen(note({ feed: id }), answered(id))
);

export const refreshLive = implement(refresh, ({ id }) =>
  Effect.gen(function* refreshHandler() {
    yield* note({ feed: id });
    const row = yield* store.feedById(id);
    const nowMs = yield* Clock.currentTimeMillis;
    const counts =
      row.problem === null && nowMs - (row.checked_ms ?? 0) < JUST_READ_MS
        ? { changed: 0, new: 0 }
        : yield* refreshed(row);
    return { ...counts, feed: yield* answered(id) };
  })
);

export const unfollowLive = implement(unfollow, ({ id }) =>
  Effect.gen(function* unfollowHandler() {
    yield* note({ feed: id });
    yield* store.feedById(id);
    yield* store.updateFeed(id, { followed: 0 });
    return yield* answered(id);
  })
);

export const resumeLive = implement(resume, ({ id }) =>
  Effect.gen(function* resumeHandler() {
    yield* note({ feed: id });
    const row = yield* store.feedById(id);
    if (row.followed === 0) {
      yield* takeUpAgain(id);
      // Read at once, so the answer says whether it can be, and whether the same show is still
      // followed under another address. What went wrong is on the feed.
      yield* Effect.result(refreshed(yield* store.feedById(id)));
    }
    return yield* answered(id);
  })
);

export const removeLive = implement(remove, ({ id }) =>
  Effect.gen(function* removeHandler() {
    yield* note({ feed: id });
    const { secret } = yield* store.feedById(id);
    // The address first: a feed left without one says so, a secret left without a feed says nothing.
    yield* secret === null ? Effect.void : dropAddress(secret);
    yield* together(store.deleteFeed(id));
    // Once more: a read or a move under way may have kept one before the feed was gone. Later ones
    // look for the feed themselves.
    yield* dropAddress(ownName(id)).pipe(
      Effect.tapError(() =>
        secret === null
          ? Effect.void
          : Effect.logWarning(`the address of ${id} was not looked for again`)
      ),
      Effect.ignore
    );
    return { id };
  })
);

export const describeRemoveLive = implementDescription(
  describeRemove,
  ({ id, title }: typeof remove.input.Type) =>
    `Delete the podcast ${JSON.stringify(title)} (${id}) for good: its episodes, where you are in them and its kept address`
);

/** Reads the feeds whose turn it is, some at once; one that fails holds no other back. */
export const readDue = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("1 minute")),
    description: "Reads the followed podcast feeds whose turn has come.",
    id: "podcasts::read-due",
  },
  () =>
    Effect.gen(function* readingDue() {
      const due = yield* store.dueFeeds(
        yield* Clock.currentTimeMillis,
        PER_TICK
      );
      const read = yield* Effect.forEach(
        due,
        (row) => Effect.result(refreshed(row)),
        { concurrency: AT_ONCE }
      );
      const failures = read.flatMap((each, at) =>
        Result.isFailure(each)
          ? [
              `${due[at]?.id}:${"reason" in each.failure ? each.failure.reason : each.failure._tag}`,
            ]
          : []
      );
      yield* note({
        due: due.length,
        failures,
        new: read.reduce(
          (sum, each) => sum + (Result.isSuccess(each) ? each.success.new : 0),
          0
        ),
      });
    }).pipe(Effect.orDie)
);

export const feedsLive = [
  followLive,
  addLive,
  moveLive,
  listFeedsLive,
  getFeedLive,
  refreshLive,
  unfollowLive,
  resumeLive,
  removeLive,
  describeRemoveLive,
  onFeedsChangeLive,
] as const;
