/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "What was done on this board since the last look": the request, its paging and where it goes on.
//
// Trello gives a board's actions newest first, up to 1,000 a request, between `since` and `before`,
// both documented to the second
// (https://developer.atlassian.com/cloud/trello/rest/api-group-boards/). So a board with more than a
// page is walked backwards from a fixed time: what is done meanwhile is newer than that and moves
// nothing, and the walk ends where the last one began. Whether an action can show up late is not
// documented, so a look reads the last five minutes again, by Trello's clock, and leaves out what it
// saw in them (`seen`).
import { Effect, Option, Schema } from "effect";

import { actionIn, CARD_ACTIONS, tracesIn } from "./card-actions.ts";
import type { Action, Traces } from "./card-actions.ts";
import { service } from "./service.ts";
import {
  answeredAt,
  earlierBy,
  later,
  secondAfter,
  toSecond,
} from "./trello-time.ts";

/** How far before its last answer a board is read again. */
export const OVERLAP_MS = 300_000;
/** The actions one request asks for: small enough for connect's largest answer, long texts and all. */
export const PAGE = 50;
// Trello's most, for a second that holds more than a page, as when a whole list is archived.
const MOST = 1000;
const SECOND_MS = 1000;

/** Where one board was read to. */
export const Place = Schema.Struct({
  // A walk has just ended: what was done since it began is read at once, and only once, since a busy
  // board has more than a page in its last minutes each time.
  again: Schema.optionalKey(Schema.Boolean),
  // When it was last asked, whether or not it answered: who waited longest goes first.
  asked: Schema.Int,
  // It did not answer when it was last asked.
  failed: Schema.optionalKey(Schema.Boolean),
  // The time to read on from, itself included.
  from: Schema.String,
  // By id: when each action was done that was seen and can be met again.
  seen: Schema.Record(Schema.String, Schema.String),
  // Only while there is more than was read.
  walk: Schema.optionalKey(
    Schema.Struct({
      // The next page holds what was done before this.
      before: Schema.String,
      // The second before it holds more than a page: ask for Trello's most.
      crowded: Schema.optionalKey(Schema.Boolean),
      // It is itself the reading after a walk.
      second: Schema.optionalKey(Schema.Boolean),
      // Where to read on from once the walk is over.
      top: Schema.String,
    })
  ),
});
export type Place = typeof Place.Type;

/** Whether there is more to read of a board now, without waiting for the next check. */
export const isBehind = ({ again, walk }: Place) =>
  again === true || walk !== undefined;

export interface Look {
  /** What was done and not seen before. */
  readonly actions: readonly Action[];
  readonly place: Place;
  /** Codes for the look's wide event. */
  readonly said: readonly string[];
  /** The ids of what could not be read: said and passed over, never holding the rest. */
  readonly unreadable: readonly string[];
}

/** A list of Trello's, each item still to be read by itself, and when Trello answered. */
export const readList = (request: Parameters<typeof service.send>[0]) =>
  Effect.gen(function* readItems() {
    const { body, headers } = yield* service.sendWithHeaders(request);
    const items = yield* Effect.succeed(body).pipe(
      service.as(Schema.Array(Schema.Unknown))
    );
    return { answered: yield* answeredAt(headers), items };
  });

/** Where a walk goes on after a page, and what to say of it. */
interface Next {
  readonly said: readonly string[];
  readonly walk?: Place["walk"];
}

/** Where a walk goes on after a full page whose oldest action is from `oldest`. */
const walkOn = (walk: Place["walk"], oldest: string, top: string): Next => {
  const before = secondAfter(oldest);
  return walk === undefined || before < walk.before
    ? { said: [], walk: { before, top } }
    : { said: [], walk: { before, crowded: true, top } };
};

/** The start of the one second a crowded request asks for. */
const crowdedSince = (before: string) => earlierBy(before, SECOND_MS);

/** Where a walk goes on after a crowded second: before it, unless it began there. */
const passCrowded = (
  before: string,
  from: string,
  top: string,
  full: boolean
) => {
  const start = crowdedSince(before);
  // More than Trello's most in one second is passed over, and said.
  const said = full ? ["crowded_second"] : [];
  return start > from
    ? ({ said, walk: { before: start, top } } satisfies Next)
    : ({ said } satisfies Next);
};

/** What a page holds: the actions not seen before, and the time of its oldest. */
const sortOut = (items: readonly unknown[], { from, seen }: Place) => {
  const fresh = new Map<string, Action>();
  const unreadable: string[] = [];
  const dates: string[] = [];
  for (const raw of items) {
    const { date, id = "unknown" } = Option.getOrElse(
      tracesIn(raw),
      (): typeof Traces.Type => ({})
    );
    if (date !== undefined) {
      dates.push(date);
    }
    const action = Option.getOrUndefined(actionIn(raw));
    if (action === undefined) {
      unreadable.push(id);
    } else if (action.date >= from && seen[action.id] === undefined) {
      fresh.set(action.id, action);
    }
  }
  return {
    fresh: [...fresh.values()],
    oldest: dates.toSorted().at(0),
    unreadable,
  };
};

/**
 * One page of a board's card actions, `room` new ones at most, and where to go on. Nothing when a
 * full page holds no time to go on from: the board then stays where it stands.
 */
export const readBoard = (
  account: string,
  board: string,
  place: Place,
  room: number
) =>
  Effect.gen(function* readPage() {
    const { again, asked, from, seen, walk } = place;
    const isSecond = again === true || walk?.second === true;
    const crowded = walk?.crowded === true ? walk.before : undefined;
    const limit = crowded === undefined ? PAGE : MOST;
    const { answered, items } = yield* readList({
      account,
      method: "GET",
      params: { board },
      path: "/1/boards/{board}/actions",
      query: {
        before: walk === undefined ? undefined : toSecond(walk.before),
        fields: "data,date,idMemberCreator,type",
        filter: CARD_ACTIONS,
        limit,
        member: false,
        memberCreator: false,
        // That second alone: all since `from` could be more than connect hands on in one answer.
        since: toSecond(
          crowded === undefined ? from : later(from, crowdedSince(crowded))
        ),
      },
    });
    const top = walk?.top ?? later(from, earlierBy(answered, OVERLAP_MS));

    const { fresh, oldest, unreadable } = sortOut(items, place);
    const actions = fresh.slice(0, room);
    let next: Next = { said: [] };
    if (actions.length < fresh.length) {
      // Only a crowded second can hold more than there is room for: the same page again, then.
      next = { said: [], walk };
    } else if (crowded !== undefined) {
      next = passCrowded(crowded, from, top, items.length >= limit);
    } else if (items.length >= limit) {
      if (oldest === undefined) {
        return;
      }
      next = walkOn(walk, oldest, top);
    }
    const goesOn = next.walk;
    const known = {
      ...seen,
      ...Object.fromEntries(actions.map(({ date, id }) => [id, date])),
    };
    const read: Place = {
      asked,
      from: goesOn === undefined ? top : from,
      // What the walk can still meet, and what the reading after it can.
      seen: Object.fromEntries(
        Object.entries(known).filter(
          ([, at]) => at >= top || (goesOn !== undefined && at < goesOn.before)
        )
      ),
    };
    const ends: Place =
      walk === undefined || isSecond ? read : { ...read, again: true };
    return {
      actions,
      place:
        goesOn === undefined
          ? ends
          : { ...read, walk: { ...goesOn, second: isSecond } },
      said: next.said,
      unreadable,
    } satisfies Look;
  });
