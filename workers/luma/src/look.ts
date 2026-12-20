// One look at everything watched: read each source, compare it with what the last look kept in
// iii's state worker, raise luma::on-change for each difference, keep what was read. The first look
// at a source only remembers it, so starting to watch never floods observers. One look runs at a
// time across the engine, so a look by hand during a scheduled one never raises a change twice;
// what a look no longer reads (a removed watch, an account dropped from the settings) is forgotten.
import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import { withLock } from "iii-effect-adapters/lock";

import {
  byId,
  seenOfEvent,
  seenOfFeed,
  watchedEventChanges,
} from "./changes.ts";
import type { Seens } from "./changes.ts";
import type { CheckReport, Watch } from "./contracts.ts";
import { readMyFeed, readPublicFeed } from "./feeds.ts";
import { readEvent } from "./host.ts";
import { lookAtHosted } from "./hosted.ts";
import { within } from "./ics.ts";
import { compareSource, forgetDue } from "./raise.ts";
import { SCOPE, skip, skipUnless, stores, unavailable } from "./record.ts";
import type { Look } from "./record.ts";
import { feed } from "./service.ts";
import { settings } from "./settings.ts";

/** Public feeds cost no API quota, so a few are read at once. */
const FEEDS_AT_ONCE = 4;

/**
 * A source this look tries to read is kept even when the read fails, so a feed that is down for a
 * while is compared with what was seen before it went down, not looked at afresh.
 */
const attempt = (look: Look, key: string) =>
  Effect.sync(() => look.looked.add(key));

/**
 * A watched calendar or Discover page, through its public feed: events added, moved, and gone.
 * Gone from a calendar is cancelled; gone from a Discover page is only no longer listed there (moved,
 * taken off the page, or pushed out by newer events), so it says event.left, never event.canceled.
 */
const lookAtCalendar = (look: Look, id: string) =>
  attempt(look, `calendar:${id}`).pipe(
    Effect.andThen(readPublicFeed(id)),
    Effect.map((events) =>
      byId(
        within(events, {}, look.now)
          .filter((event) => event.status?.trim().toUpperCase() !== "CANCELLED")
          .map(seenOfFeed)
      )
    ),
    Effect.flatMap((read) =>
      compareSource(
        look,
        { account: null, id, kind: "calendar" },
        read,
        id.startsWith("discplace-") ? { gone: "event.left" } : {}
      )
    ),
    Effect.asVoid,
    Effect.catch(skip(look, `calendar:${id}`))
  );

/** A watched event that could not be read is reported, and its watch goes on. */
const notEnded = (look: Look, id: string) => (failure: unknown) =>
  skip(look, `event:${id}`)(failure).pipe(Effect.as(false));

/**
 * A watched event, through Luma's API: registration, places, time, place. Luma no longer having it
 * means cancelled. Says whether it has ended or is gone, so the watch can end with it.
 */
const lookAtEvent = (look: Look, id: string) =>
  attempt(look, `event:${id}`).pipe(
    Effect.andThen(readEvent(undefined, id)),
    Effect.map((event): Seens => ({ [id]: seenOfEvent(event) })),
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === 404 ? Effect.succeed<Seens>({}) : Effect.fail(refused)
    ),
    Effect.tap((read) =>
      compareSource(look, { account: null, id, kind: "event" }, read, {
        compare: (before) => ({
          found: watchedEventChanges(before[id], read[id]),
          next: read,
        }),
      })
    ),
    Effect.map((read) => {
      const seen = read[id];
      return (
        seen === undefined ||
        Date.parse(seen.end_at ?? seen.start_at) < look.now.getTime()
      );
    }),
    Effect.catch(notEnded(look, id))
  );

/** The person's own feed: new registrations, new times and places, events they left. */
const lookAtMine = (look: Look) =>
  Effect.gen(function* mine() {
    const { account } = yield* feed.find(undefined);
    yield* attempt(look, `mine:${account}`);
    const events = yield* readMyFeed(account);
    yield* compareSource(
      look,
      { account, id: account, kind: "mine" },
      byId(within(events, {}, look.now).map(seenOfFeed)),
      { gone: "event.left" }
    );
  }).pipe(Effect.catch(skipUnless(look, "mine:default", true)));

/** The watch list, changed by one caller at a time; written only when the edit changed it. */
export const editWatches = <E, R>(
  edit: (list: readonly Watch[]) => Effect.Effect<readonly Watch[], E, R>
) =>
  Effect.gen(function* editing() {
    const { watchList } = yield* stores;
    const before = yield* watchList.get;
    const after = yield* edit(before);
    if (after !== before) {
      yield* watchList.set(after);
    }
    return { after, before };
  }).pipe(
    withLock("lock/watches", {
      lease: "30 seconds",
      scope: SCOPE,
      timeout: "30 seconds",
    })
  );

/** Forget what the last look read and this one did not. */
const forget = (look: Look) =>
  Effect.gen(function* forgetting() {
    const { looked, marks, seen } = yield* stores;
    const before = yield* looked.get;
    const gone = before.filter((key) => !look.looked.has(key));
    yield* Effect.forEach(
      gone,
      (key) =>
        seen
          .remove(key)
          .pipe(
            Effect.andThen(forgetDue(look, key)),
            Effect.andThen(
              key.startsWith("hosted:")
                ? marks.remove(key.slice("hosted:".length))
                : Effect.void
            )
          ),
      { discard: true }
    );
    const now = [...look.looked].toSorted();
    if (gone.length > 0 || now.length !== before.length) {
      yield* looked.set(now);
    }
  });

/** Look at everything watched once, and say what was read, raised and skipped. */
const looking = Effect.gen(function* looking() {
  const current = yield* settings.get;
  const look: Look = {
    attempts: current.eventAttempts,
    gaveUp: [],
    looked: new Set(),
    notRaised: {},
    now: new Date(yield* Clock.currentTimeMillis),
    report: { changes: [], checked: [], first_look: [], skipped: [] },
    tried: new Set(),
  };
  const kept = yield* stores;
  const list = yield* kept.watchList.get;
  yield* Effect.forEach(
    list.filter((w) => w.kind === "calendar"),
    (w) => lookAtCalendar(look, w.id),
    { concurrency: FEEDS_AT_ONCE, discard: true }
  );
  // Events share the default calendar's quota with its hosted look: one at a time.
  const ended: string[] = [];
  for (const watch of list.filter((w) => w.kind === "event")) {
    if (yield* lookAtEvent(look, watch.id)) {
      ended.push(watch.id);
    }
  }
  for (const named of current.hostAccounts.length > 0
    ? current.hostAccounts
    : [undefined]) {
    yield* lookAtHosted(look, named, current.mostHostedEvents);
  }
  yield* lookAtMine(look);
  // A watched event that has ended or is gone has nothing more to tell: its watch ends.
  if (ended.length > 0) {
    yield* editWatches((watches) =>
      Effect.succeed(watches.filter((w) => !ended.includes(w.id)))
    );
    for (const id of ended) {
      look.looked.delete(`event:${id}`);
    }
  }
  yield* forget(look);
  yield* kept.lastCheck.set(look.now.toISOString());
  const log = yield* EvlogLogger;
  if (Object.keys(look.notRaised).length > 0) {
    log.set({ not_raised: look.notRaised });
  }
  if (look.gaveUp.length > 0) {
    log.set({ gave_up: look.gaveUp });
    yield* Effect.logWarning(
      `gave up on raising ${look.gaveUp.join(", ")}: ${look.attempts} tries that may have landed, or its source is no longer looked at`
    );
  }
  log.set({
    luma: {
      changes: look.report.changes.length,
      checked: look.report.checked.length,
      ended: ended.length,
      skipped: look.report.skipped.length,
    },
  });
  return look.report satisfies CheckReport;
});

/** One look at a time across the engine; the lease outlasts the slowest look. */
const oneAtATime = withLock("lock/look", {
  lease: "10 minutes",
  scope: SCOPE,
  timeout: "2 minutes",
});

/** Look now. */
export const lookNow = looking.pipe(oneAtATime, Effect.mapError(unavailable));

/**
 * Look unless `due` says the last look (read once the lock is held, so two copies or a look by hand
 * cannot both run) was recent enough.
 */
export const lookIfDue = (due: (last: string | null, now: number) => boolean) =>
  Effect.gen(function* lookingIfDue() {
    const { lastCheck } = yield* stores;
    if (due(yield* lastCheck.get, yield* Clock.currentTimeMillis)) {
      yield* looking;
    }
  }).pipe(oneAtATime, Effect.mapError(unavailable));
