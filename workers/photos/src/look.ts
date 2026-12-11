// One look at one library, photos::libraries::look: its newest photos are read, page after page
// past those newest last time; those it never listed are put on the due list and raised as
// photos::on-added, with whatever is due already. What it has seen and what is due is kept in
// iii's `state` (watch-record.ts); the rule an event follows is due.ts.
import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { look } from "./contracts.ts";
import type { LookCode } from "./contracts.ts";
import { givingUp, waiting, withoutGivenUp } from "./due-record.ts";
import { raiseAll } from "./due.ts";
import type { Route } from "./route.ts";
import { ask, idOf, routeTo } from "./route.ts";
import { settings } from "./settings.ts";
import {
  REMEMBERED,
  same,
  seenIn,
  unlooked,
  unwritten,
  update,
} from "./watch-record.ts";
import type { SeenRecord } from "./watch-record.ts";

// A look asks for pages of this size, newest first, and reads whole pages until it has REACH
// photos: a library may answer pages shorter than asked, so at most PAGES pages.
const PAGE = 100;
const REACH = 1000;
const PAGES = 30;
// How many of the photos newest on the last look mark where new ones end.
const HEAD = 5;

/**
 * The most recently added first, page after page, each id once, until it has reached one of the
 * photos that were newest on the last look (`polled`'s first HEAD) and a page ends in one it
 * listed before; or until it has REACH photos, or has read `pages` pages. Either alone can be a
 * photo restored from the trash, which comes back on top, above photos added before the restore,
 * and is pushed down by those after. `token` is left set when there was more.
 */
const readNewest = (route: Route, polled: readonly string[], pages: number) =>
  Effect.gen(function* read() {
    const known = new Set(polled);
    const head = new Set(polled.slice(0, HEAD));
    let reachedHead = false;
    const listed: string[] = [];
    // A photo added while the pages are read can push one onto the next page as well.
    const seen = new Set<string>();
    let token: string | undefined;
    for (let page = 0; page < pages && listed.length < REACH; page += 1) {
      const answer = yield* ask(route, route.functions.list, {
        account: route.account,
        cursor: token,
        limit: PAGE,
      });
      const ids = answer.photos.map((photo) => idOf(route, photo.id));
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          listed.push(id);
        }
      }
      token = answer.next_cursor ?? undefined;
      reachedHead ||= ids.some((id) => head.has(id));
      if (token === undefined || (reachedHead && known.has(ids.at(-1) ?? ""))) {
        return { atLimit: false, listed, reachedHead, token };
      }
    }
    return { atLimit: token !== undefined, listed, reachedHead, token };
  });

/** Say so when a look cannot tell where new photos end, and takes some it read as seen. */
const warnIfUnsure = (read: {
  readonly atLimit: boolean;
  readonly boundary: number;
  readonly fromEmpty: boolean;
  readonly library: string;
  readonly listed: number;
  readonly looked: boolean;
}) => {
  if (!read.looked || read.listed === 0) {
    return Effect.void;
  }
  if (read.boundary === -1 && !read.fromEmpty) {
    return Effect.logWarning(
      `photos: none of the photos ${read.library} showed on its last look is among its newest ${read.listed}; taking them as the new starting point without raising them (${read.listed} or more added, or the rest deleted), unless what is due is full`
    );
  }
  // Stopped at its reach with more to read: it may have taken some as seen (those below the
  // last photo it knew in this look, and past it), or only read deletions' leftovers.
  if (read.boundary !== -1 && read.atLimit) {
    return Effect.logWarning(
      `photos: a look at ${read.library} stopped after ${read.listed} photos with more to read; it raised those above the last photo it knew and may have taken some below it as seen`
    );
  }
  return Effect.void;
};

/** What a look found, as its reservation needs it. */
interface Found {
  /** The photos above the last one it listed before: new, unless already known. */
  readonly above: readonly string[];
  /** When it looked, in milliseconds. */
  readonly now: number;
  readonly emptied: boolean;
  readonly listed: readonly string[];
  readonly maxDue: number;
  readonly raiseAttempts: number;
  /** It reached none it listed before: it would take a new starting point. */
  readonly rebaseline: boolean;
}

/**
 * The record a look writes before it raises: what it listed, as many of its new photos on the due
 * list as maxDue leaves room for, oldest first, and the events given up taken off. The newer ones
 * it has no room for are left out of what it listed, so a later look finds them above it (it
 * holds its place there). It then raises each due event below raiseAttempts, in batches (due.ts).
 */
const reserveLook = (current: SeenRecord | undefined, found: Found) => {
  const base = current ?? unwritten;
  const known = new Set([
    ...base.polled,
    ...base.added,
    ...base.due.map((each) => each.event_id),
  ]);
  // Oldest first, as they were added.
  const news = found.above.filter((id) => !known.has(id)).toReversed();
  const room = Math.max(0, found.maxDue - base.due.length);
  const left = new Set(news.slice(room));
  // With the list full it takes no new starting point either.
  const stopped = found.rebaseline && base.due.length >= found.maxDue;
  const held = left.size > 0 || stopped;
  const at = new Date(found.now).toISOString();
  const due = [
    ...base.due,
    ...news
      .slice(0, room)
      .map((id) =>
        waiting({ added_by: null, at, event_id: id, source: "library" })
      ),
  ];
  const { givenUp, kept: still } = givingUp(
    due,
    found.raiseAttempts,
    found.now
  );
  const kept = withoutGivenUp(base, givenUp);
  const listed = new Set(found.listed);
  const next: SeenRecord = stopped
    ? { ...kept, due: still }
    : {
        added: kept.added.filter((id) => !listed.has(id)),
        due: still,
        empty: found.emptied,
        polled: [
          ...found.listed.filter((id) => !left.has(id)),
          ...base.polled.filter((id) => !listed.has(id)),
        ].slice(0, REMEMBERED),
      };
  return {
    next: current !== undefined && same(current, next) ? undefined : next,
    // A new starting point taken, as on a first look, unless the full list held it off.
    result: {
      givenUp,
      held,
      startedOver: found.rebaseline && !stopped,
      toRaise: still.flatMap((each) =>
        each.attempts < found.raiseAttempts ? [each.event_id] : []
      ),
      stillDue: still.length,
    },
  };
};

/** The code of a look, most telling first; none when everything was raised and recorded. */
const codeOf = (outcome: {
  readonly delivered: number;
  readonly first: boolean;
  readonly givenUp: number;
  readonly held: boolean;
  readonly recorded: boolean;
  readonly startedOver: boolean;
  readonly toRaise: number;
}): typeof LookCode.Type | undefined => {
  if (!outcome.recorded) {
    return "record_failed";
  }
  if (outcome.held) {
    return "due_full";
  }
  if (outcome.delivered < outcome.toRaise) {
    return "raise_failed";
  }
  if (outcome.givenUp > 0) {
    return "gave_up";
  }
  return outcome.first || outcome.startedOver ? "starting_point" : undefined;
};

export const lookLive = implement(look, (input) =>
  Effect.gen(function* looked() {
    const log = yield* EvlogLogger;
    const route = yield* routeTo(input.library);
    const { maxDue, raiseAttempts } = yield* settings.get;
    const { record: seen } = yield* seenIn(route).pipe(
      // Without its record a look can neither raise nor record: it ends here, and says so.
      Effect.tapError(() =>
        Effect.sync(() => {
          log.set({ photos: { look: { code: "record_failed" } } });
        })
      )
    );
    const first = unlooked(seen);
    const polledIds = seen?.polled ?? [];
    // A first look reads one page, and only remembers it.
    const read = yield* readNewest(route, polledIds, first ? 1 : PAGES);
    const polled = new Set(polledIds);
    // New is what this watcher never listed, above the last photo it listed before: photos
    // below that were added earlier, and show up only because something newer was deleted;
    // photos it listed before that come up higher were restored. A look that reaches none it
    // listed cannot tell a burst from deletions, so it only takes a new starting point.
    const boundary = read.listed.findLastIndex((id) => polled.has(id));
    // A library that was empty last time: on a full read, all of it comes after the emptying,
    // except photos this watcher listed before (restored from the trash, say) and those
    // photos::add raised.
    const fromEmpty = seen?.empty === true && read.token === undefined;
    yield* warnIfUnsure({
      atLimit: read.atLimit,
      boundary,
      fromEmpty,
      library: route.name,
      listed: read.listed.length,
      looked: !first,
    });
    const unsure = boundary === -1 && !fromEmpty;
    const above =
      first || unsure
        ? []
        : (fromEmpty ? read.listed : read.listed.slice(0, boundary)).filter(
            (id) => !polled.has(id)
          );
    const now = yield* Clock.currentTimeMillis;
    const reserved = yield* update(route, (current) =>
      reserveLook(current, {
        above,
        now,
        emptied: read.listed.length === 0 && read.token === undefined,
        listed: read.listed,
        maxDue,
        raiseAttempts,
        rebaseline: !first && unsure && read.listed.length > 0,
      })
    );
    const { givenUp, held, startedOver, stillDue, toRaise } =
      reserved.result ?? {
        givenUp: [],
        held: false,
        startedOver: false,
        toRaise: [],
        stillDue: 0,
      };
    const raised = yield* raiseAll(
      route,
      reserved.recorded ? toRaise : [],
      raiseAttempts
    );
    const { delivered } = raised;
    const code = codeOf({
      delivered,
      first,
      givenUp: givenUp.length,
      held,
      recorded: reserved.recorded && raised.recorded,
      startedOver,
      toRaise: raised.sent,
    });
    const answer = {
      due: Math.max(0, stillDue - delivered),
      given_up: givenUp.map((each) => each.event_id),
      raised: delivered,
    };
    log.set({
      photos: {
        look: {
          code: code ?? "ok",
          due: answer.due,
          given_up: answer.given_up.length,
          raised: answer.raised,
        },
      },
    });
    if (code !== undefined && code !== "starting_point") {
      yield* Effect.logWarning(
        `photos: a look at ${route.name} ended ${code}${answer.given_up.length > 0 ? `; gave up ${answer.given_up.join(", ")}` : ""}`
      );
    }
    return code === undefined ? answer : { ...answer, code };
  })
);
