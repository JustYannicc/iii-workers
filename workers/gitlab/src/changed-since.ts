/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "What changed in these lists since the last look": the paging, the cursor and equal change times
// for any GitLab list that takes `updated_after` and `order_by=updated_at` and whose items have an
// id, a state and an updated_at. The caller names the lists by address and query, the account's own
// across GitLab or one project's, and says what an item is.
//
// GitLab's times decide what is new, never this machine's: a list is read from a time by GitLab's
// clock, oldest change first. A look goes on from two minutes before the last one's answer, and what
// was already seen in them (`seen`) is left out. That is for a change that turns up late: one saved
// by a transaction still open during the last look, one a read replica did not have yet, and one
// that moves no change time at all, since GitLab does not touch a record twice within a minute
// (ThrottledTouch), such as being assigned seconds after somebody commented.
import { Effect, Option, Schema } from "effect";

import { getPage } from "./requests.ts";
import type { At } from "./requests.ts";
import {
  BETWEEN_REQUESTS,
  OVERLAP_MS,
  answeredAt,
  earlierBy,
  ifReadable,
  UtcTime,
} from "./service-time.ts";

const Position = Schema.Struct({
  // The change time to read on from, itself included.
  from: Schema.String,
  // The list has more than was read: the next look goes on with it at once.
  behind: Schema.optionalKey(Schema.Boolean),
  // Only while a whole page gave no later time to go on from: the page to ask for next, and
  // whether this walk by page number found anything new.
  page: Schema.optionalKey(Schema.Int),
  found: Schema.optionalKey(Schema.Boolean),
});
type Position = typeof Position.Type;

const Seen = Schema.Struct({ at: Schema.String, state: Schema.String });

/** Where the lists were read to: what a caller keeps in its cursor. */
export const Place = Schema.Struct({
  lists: Schema.Record(Schema.String, Position),
  // By id: the change time and state each recently changed item was last seen with.
  seen: Schema.Record(Schema.String, Seen),
  // When the lists were last read to their end, by GitLab's clock, less the overlap.
  since: Schema.String,
});
export type Place = typeof Place.Type;

/** One list to read: its address, and the query that says which items. */
export interface ChangedList extends At {
  /** What it is kept under in the place, such as author: unique among the lists. */
  readonly name: string;
  readonly query?: Readonly<Record<string, string>>;
}

export interface Lists<A> {
  readonly account: string;
  /** What the caller needs of an item, beside the id, state and updated_at read here. */
  readonly item: Schema.Codec<A, unknown>;
  readonly lists: readonly ChangedList[];
  readonly perPage: number;
}

/** An item that changed. */
export interface Changed<A> {
  /** Its change time, in UTC. */
  readonly at: string;
  /** Its state when it was last seen, in the last minutes; undefined when it was not. */
  readonly before: string | undefined;
  readonly id: string;
  readonly item: A;
  readonly state: string;
}

export interface Look<A> {
  /** Oldest first, an item in several lists once. */
  readonly changed: readonly Changed<A>[];
  readonly more: boolean;
  readonly place: Place;
  /** What could not be read, as `<list>/<id>`: said and passed over, never holding the rest. */
  readonly unreadable: readonly string[];
}

const stampIn = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.Int,
    state: Schema.String,
    updated_at: UtcTime,
  })
);
// What is left to go by of an item that cannot be read whole.
const tracesIn = Schema.decodeUnknownOption(
  Schema.Struct({ id: ifReadable(Schema.Int), updated_at: ifReadable(UtcTime) })
);

interface Read<A> {
  readonly at: string;
  readonly id: string;
  readonly item: A;
  readonly state: string;
}

/** One page of one list, each item read by itself. */
const readPage = <A>(
  { account, item, perPage }: Lists<A>,
  { name, query, ...where }: ChangedList,
  asked: {
    readonly page?: number | undefined;
    readonly sort: "asc" | "desc";
    readonly updated_after?: string;
  }
) =>
  Effect.gen(function* readOne() {
    const { headers, items, next_page } = yield* getPage(
      account,
      where,
      Schema.Unknown,
      { ...query, ...asked, order_by: "updated_at", per_page: perPage }
    );
    const decode = Schema.decodeUnknownOption(item);
    const read: Read<A>[] = [];
    const unreadable: string[] = [];
    let last: string | undefined;
    for (const raw of items) {
      const stamp = stampIn(raw);
      const found = decode(raw);
      const traces = Option.getOrUndefined(tracesIn(raw));
      last = traces?.updated_at ?? last;
      if (Option.isNone(stamp) || Option.isNone(found)) {
        unreadable.push(`${name}/${traces?.id ?? "unknown"}`);
      } else {
        const { id, state, updated_at } = stamp.value;
        read.push({ at: updated_at, id: String(id), item: found.value, state });
      }
    }
    return {
      answered: yield* answeredAt(headers),
      last,
      next: next_page,
      read,
      unreadable,
    };
  });

const later = (a: string, b: string) => (a > b ? a : b);
const inOrder = (times: readonly string[]) =>
  times.toSorted((a, b) => (a < b ? -1 : 1));

/** Where the lists are now: nothing is reported for what is there already. */
const startNow = <A>(options: Lists<A>) =>
  Effect.gen(function* readWhereNowIs() {
    const lists: Record<string, Position> = {};
    const seen: Record<string, typeof Seen.Type> = {};
    const unreadable: string[] = [];
    for (const list of options.lists) {
      if (Object.keys(lists).length > 0) {
        yield* Effect.sleep(BETWEEN_REQUESTS);
      }
      const page = yield* readPage(options, list, { sort: "desc" });
      const window = earlierBy(page.answered, OVERLAP_MS);
      // A full page that does not reach back so far: only what it showed is known.
      const from =
        page.next === null || page.last === undefined
          ? window
          : later(window, page.last);
      lists[list.name] = { from };
      unreadable.push(...page.unreadable);
      for (const { at, id, state } of page.read) {
        if (at >= from) {
          seen[id] = { at, state };
        }
      }
    }
    // The latest: nothing older than what every list showed is known.
    const since =
      inOrder(Object.values(lists).map(({ from }) => from)).at(-1) ?? "";
    return {
      changed: [],
      more: false,
      place: { lists, seen, since },
      unreadable,
    } satisfies Look<A>;
  });

/** Where to go on in a list after one of its pages. */
const goOn = (
  position: Position,
  page: {
    readonly answered: string;
    readonly last: string | undefined;
    readonly next: number | null;
  },
  { fresh, since }: { readonly fresh: boolean; readonly since: string }
): Position => {
  const { from } = position;
  const found = fresh || position.found === true;
  const passed = page.last !== undefined && page.last > from;
  if (page.next !== null && !passed) {
    // A whole page of one change time (a bulk change), or one GitLab showed nothing of: only the
    // page number leads on.
    return { behind: true, found, from, page: page.next };
  }
  if (position.page !== undefined && found) {
    // One of them changing meanwhile moves the others up a page, past the walk: from the first
    // page again, until a walk finds nothing new.
    return { behind: true, from };
  }
  return page.next === null || page.last === undefined
    ? { from: later(since, earlierBy(page.answered, OVERLAP_MS)) }
    : { behind: true, from: page.last };
};

/**
 * What changed in the lists since `place`, and where to go on. Without a place: where now is, and
 * nothing changed. One page of each list a look; while some have more, only the one furthest behind,
 * so catching up is one request a look and never by page number, which would skip an item whenever
 * an earlier one changes.
 */
export const changedSince = <A>(options: Lists<A>, place: Place | undefined) =>
  Effect.gen(function* lookAtLists() {
    if (place === undefined) {
      return yield* startNow(options);
    }
    const { since } = place;
    const lists: Record<string, Position> = Object.fromEntries(
      options.lists.map(({ name }) => [
        name,
        place.lists[name] ?? { from: since },
      ])
    );
    const positionOf = (name: string) => lists[name] ?? { from: since };
    const behind = options.lists
      .filter(({ name }) => positionOf(name).behind === true)
      .toSorted((a, b) =>
        positionOf(a.name).from < positionOf(b.name).from ? -1 : 1
      );
    const asked = behind.length === 0 ? options.lists : behind.slice(0, 1);
    const seen = new Map(Object.entries(place.seen));
    const changed: Changed<A>[] = [];
    const unreadable: string[] = [];
    for (const [index, list] of asked.entries()) {
      if (index > 0) {
        yield* Effect.sleep(BETWEEN_REQUESTS);
      }
      const position = positionOf(list.name);
      const page = yield* readPage(options, list, {
        page: position.page,
        sort: "asc",
        updated_after: position.from,
      });
      const known = changed.length;
      for (const { at, id, item, state } of page.read) {
        const last = seen.get(id);
        // Seen like this already, or later than this: a replica behind the one asked before.
        if (last === undefined || last.at < at) {
          changed.push({ at, before: last?.state, id, item, state });
          seen.set(id, { at, state });
        }
      }
      unreadable.push(...page.unreadable);
      lists[list.name] = goOn(position, page, {
        fresh: changed.length > known,
        since,
      });
    }
    const positions = Object.values(lists);
    const more = positions.some((position) => position.behind === true);
    const [lowest = since] = inOrder(positions.map(({ from }) => from));
    // Kept a little longer than read again: a list that caught up goes back by the overlap.
    const oldest = earlierBy(lowest, OVERLAP_MS);
    return {
      changed: changed.toSorted((a, b) => (a.at < b.at ? -1 : 1)),
      more,
      place: {
        lists,
        seen: Object.fromEntries(
          [...seen].filter(([, last]) => last.at >= oldest)
        ),
        since: more ? since : lowest,
      },
      unreadable,
    } satisfies Look<A>;
  });
