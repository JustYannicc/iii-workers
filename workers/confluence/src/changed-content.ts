/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "Which pages (or blog posts) of this site got a new version since the last look": the list, its
// paging and where it goes on.
//
// Confluence's v2 lists come newest change first, with each version's time in UTC to the millisecond,
// and take no bound. So a look reads from the top down to `since`, where the last reading of the top
// began. CQL's lastmodified would take a bound, but only to the minute and in a time zone the API does
// not tell (https://developer.atlassian.com/cloud/confluence/cql-fields/), over a search index whose
// delay Atlassian does not state.
//
// What always holds between two looks, by the time of a version (tests/changed-content.test.ts asserts
// it after every look):
//
// - From `since` on, `seen` has every version that was found. The next reading of the top finds the
//   others.
// - Before `since`, every version was found, was named as given up, or lies in the one `rest`, from its
//   `from` to its `to`, and is not in its `told`.
// - `since` is never later than what Confluence showed: a wrong Date cannot move it past a change.
//
// The rest is read to its end before the top is read again. Only while it cannot be read is the top
// read in between. A site has one: when the top leaves a second, the older is given up, and named.
import { given } from "connect/service";
import { Effect, Schema } from "effect";

import { earlier, earlierBy, later } from "./confluence-time.ts";
import { isLimit, isOfOneSite, LAST_FEW, readList } from "./content-list.ts";
import type { Answer, At, Failed } from "./content-list.ts";

/**
 * How far before its last reading a look reads again, by Confluence's clock, for a version that shows
 * late: one still being stored, or not yet on the copy of the database that answered.
 */
export const OVERLAP_MS = 300_000;
/** What an ordinary look reads: each page listed costs a point of Atlassian's limit. */
export const FIRST = 10;
/** What a look reads of a list with more to tell. */
export const PAGE = 50;
/** What it reads of the top while the rest cannot be read, Confluence's most: it takes no cursor. */
export const MOST = 250;
/** Between two requests of one look. */
export const PAUSE = "900 millis";
const NOT_VALID = 400;
// A rest is given up at sixty strikes with nothing read of it in between: an hour of failures at a try
// a minute, six refused cursors, or ten answers in a row that show nothing readable.
const STRIKES = { blank: 6, failed: 1, refused: 10 };
const MOST_STRIKES = 60;
// Every so many strikes the rest is looked for from the top again: its cursor may be what fails.
const ANOTHER_CURSOR = 20;

const Times = Schema.Record(Schema.String, Schema.String);
type Times = typeof Times.Type;

/** The part of the list no look has read yet. */
const Rest = Schema.Struct({
  // The version times it spans, both included; `to` comes down as it is read.
  from: Schema.String,
  // Confluence's cursor of what comes next; without one it is looked for from the top.
  next: Schema.optionalKey(Schema.String),
  // It failed again: the top is read before it is asked for once more.
  resting: Schema.Boolean,
  strikes: Schema.Int,
  to: Schema.String,
  // By id: the version's time of those in it that were found, such as others of the moment it ends at.
  told: Times,
});
type Rest = typeof Rest.Type;

/** Where one list of one site was read to. */
export const Place = Schema.Struct({
  rest: Schema.optionalKey(Rest),
  // By id: the version's time each one changed since then was last seen with.
  seen: Times,
  // What the next reading of the top goes down to.
  since: Schema.String,
});
export type Place = typeof Place.Type;

/** One that was published or got a new version. */
export interface Changed {
  /** When its version was stored, in UTC. */
  readonly at: string;
  /** Who wrote it, as Atlassian's id of the person. */
  readonly by: string | undefined;
  readonly created: boolean;
  readonly id: string;
  readonly space: string | undefined;
  readonly version: number;
}

export interface Look {
  /** Oldest first. */
  readonly changed: readonly Changed[];
  /** There is more to ask for at once. */
  readonly more: boolean;
  readonly place: Place;
  /** Codes for the look's wide event. */
  readonly said: readonly string[];
  /** The ids of what could not be read, and the times of a rest given up. */
  readonly unreadable: readonly string[];
}

/** Whether an answer reaches below `from`, or the list ends with it. */
const isWhole = ({ next, reached }: Answer, from: string) =>
  next === undefined || (reached !== undefined && reached < from);

const timesOf = (times: Times, keeps: (at: string) => boolean): Times =>
  Object.fromEntries(Object.entries(times).filter(([, at]) => keeps(at)));
const seenIn = (changed: readonly Changed[]): Times =>
  Object.fromEntries(changed.map(({ at, id }) => [id, at]));

/**
 * Where the reading after one of the top goes down to: the overlap before its answer, but never past
 * the newest version it shows. An answer dated ahead then costs one look's overlap, and no change.
 */
const afterTop = ({ answered, read }: Answer) => {
  const newest = read
    .map(({ version }) => version.createdAt)
    .toSorted()
    .at(-1);
  return newest === undefined
    ? undefined
    : earlier(earlierBy(answered, OVERLAP_MS), earlierBy(newest, -1));
};

/** Where the list is now: nothing is reported for what is there already. */
const startNow = (at: At) =>
  Effect.gen(function* readWhereNowIs() {
    const answer = yield* readList(at, FIRST);
    const { answered, reached = answered, read, unreadable } = answer;
    const window = earlierBy(answered, OVERLAP_MS);
    // An answer that does not reach back so far: only what it showed is known.
    const since = isWhole(answer, window)
      ? (afterTop(answer) ?? window)
      : later(window, earlier(reached, answered));
    return {
      changed: [],
      more: false,
      place: {
        seen: timesOf(
          Object.fromEntries(
            read.map(({ id, version }) => [id, version.createdAt])
          ),
          (time) => time >= since
        ),
        since,
      },
      said: [],
      unreadable,
    } satisfies Look;
  });

/**
 * What the answer shows between two times that was not found before, oldest first. A version older than
 * the one last seen is that of a copy of the database that is behind, unless the one seen was dated in
 * the future: such a time must not hide what comes after it.
 */
const freshIn = (
  { answered, read }: Answer,
  { from, to }: { readonly from: string; readonly to?: string },
  told: Times
): readonly Changed[] => {
  const fresh = new Map<string, Changed>();
  for (const { createdAt = "", id, spaceId, version } of read) {
    const at = version.createdAt;
    const before = told[id];
    const isKnown =
      before !== undefined &&
      (before === at || (before > at && before <= answered));
    if (at >= from && (to === undefined || at <= to) && !isKnown) {
      fresh.set(id, {
        at,
        by: version.authorId,
        // A first version, or one that came to be since: a draft can be much older than its publishing.
        created:
          before === undefined && (version.number === 1 || createdAt >= from),
        id,
        space: spaceId,
        version: version.number,
      });
    }
  }
  return [...fresh.values()].toSorted((a, b) => (a.at < b.at ? -1 : 1));
};

/** The rest without what a reading of the top covers; undefined when nothing of it is left. */
const below = (rest: Rest | undefined, since: string): Rest | undefined => {
  if (rest === undefined) {
    return undefined;
  }
  const to = earlier(rest.to, earlierBy(since, 1));
  return rest.from > to
    ? undefined
    : {
        ...rest,
        resting: false,
        to,
        told: timesOf(rest.told, (time) => time <= to),
      };
};

const spanOf = ({ from, to }: Rest) => `${from}..${to}`;

/** The top of the list, down to `since`; what it does not reach is the rest. */
const readTop = (at: At, { rest, seen, since }: Place) =>
  Effect.gen(function* readFromTop() {
    // As many as changed just now are read again, so a few would not do.
    const limit = Object.keys(seen).length <= FIRST - LAST_FEW ? FIRST : PAGE;
    const most = rest === undefined ? PAGE : MOST;
    let answer = yield* readList(at, limit);
    if (!isWhole(answer, since) && limit < most) {
      yield* Effect.sleep(PAUSE);
      answer = yield* readList(at, most);
    }
    const changed = freshIn(answer, { from: since }, seen);
    const known = { ...seen, ...seenIn(changed) };
    const older = below(rest, since);
    const { reached: to } = answer;
    // An answer that shows nothing readable leaves no rest: `since` stays, so each look would open the
    // same one and read it until it is given up again.
    const gap: Rest | undefined =
      to === undefined || isWhole(answer, since)
        ? undefined
        : {
            from: since,
            ...given({ next: answer.next }),
            resting: false,
            strikes: 0,
            to,
            told: timesOf(known, (time) => time <= to),
          };
    const isGivenUp = gap !== undefined && older !== undefined;
    const then = later(since, afterTop(answer) ?? since);
    return {
      changed,
      more: gap !== undefined,
      place: {
        ...given({ rest: gap ?? older }),
        seen: timesOf(known, (time) => time >= then),
        since: then,
      },
      said: isGivenUp ? ["rest_given_up"] : [],
      unreadable: isGivenUp
        ? [...answer.unreadable, spanOf(older)]
        : answer.unreadable,
    } satisfies Look;
  });

/** The rest after an answer that did not help: asked for again, looked for from the top, or given up. */
const afterStrike = (rest: Rest, kind: keyof typeof STRIKES) => {
  const strikes = rest.strikes + STRIKES[kind];
  if (strikes >= MOST_STRIKES) {
    return {
      // Not at once: a top of which little can be read leaves the same rest again.
      more: false,
      rest: undefined,
      said: ["rest_given_up"],
      unreadable: [spanOf(rest)],
    };
  }
  if (kind === "blank") {
    return {
      more: true,
      rest: { ...rest, strikes },
      said: [],
      unreadable: [],
    };
  }
  const { next, ...others } = rest;
  // The first time it is only asked for again at the next tick, by the same cursor: each search from
  // the top costs all that was read. After that the top is read as well.
  const isRepeated = rest.strikes > 0;
  const isAgain =
    (kind === "refused" && isRepeated) ||
    Math.floor(strikes / ANOTHER_CURSOR) >
      Math.floor(rest.strikes / ANOTHER_CURSOR);
  return {
    more: isRepeated,
    rest: {
      ...others,
      ...given({ next: isAgain ? undefined : next }),
      resting: isRepeated,
      strikes,
    },
    said: [isAgain ? "rest_begun_again" : "rest_failed"],
    unreadable: [],
  };
};

/** The next answer of the rest. */
const readRest = (at: At, { seen, since }: Place, rest: Rest) =>
  Effect.gen(function* readOn() {
    const { from, next, to } = rest;
    const answer = yield* readList(at, PAGE, next).pipe(
      Effect.catchIf(
        (failure) => isOfOneSite(failure) && !isLimit(failure),
        (failure: Failed) =>
          Effect.succeed({
            // Without a cursor it is the top that is asked for, and what is refused is no cursor.
            kind:
              failure.status === NOT_VALID && next !== undefined
                ? ("refused" as const)
                : ("failed" as const),
          })
      )
    );
    if ("kind" in answer) {
      const { rest: after, ...look } = afterStrike(rest, answer.kind);
      return {
        ...look,
        changed: [],
        place: { ...given({ rest: after }), seen, since },
      } satisfies Look;
    }
    const changed = freshIn(answer, { from, to }, { ...seen, ...rest.told });
    const found = seenIn(changed);
    const reached = earlier(to, answer.reached ?? to);
    const on: Rest = {
      ...rest,
      strikes: reached < to ? 0 : rest.strikes,
      to: reached,
      told: timesOf({ ...rest.told, ...found }, (time) => time <= reached),
    };
    let after: ReturnType<typeof afterStrike> = {
      more: true,
      rest: { ...on, ...given({ next: answer.next }) },
      said: [],
      unreadable: [],
    };
    if (isWhole(answer, from)) {
      after = { more: false, rest: undefined, said: [], unreadable: [] };
    } else if (answer.next === next) {
      // It leads to itself.
      after = afterStrike(on, "refused");
    } else if (answer.reached === undefined) {
      after = afterStrike({ ...on, ...given({ next: answer.next }) }, "blank");
    }
    return {
      changed,
      more: after.more,
      place: {
        ...given({ rest: after.rest }),
        seen: { ...seen, ...timesOf(found, (time) => time >= since) },
        since,
      },
      said: after.said,
      unreadable: [...answer.unreadable, ...after.unreadable],
    } satisfies Look;
  });

/**
 * What changed in the list since `place`, and where to go on. Without a place: where now is, and
 * nothing changed. One request a look, or two where the first few of the top do not reach far enough.
 */
export const changedSince = (
  at: At,
  place: Place | undefined
): Effect.Effect<
  Look,
  Effect.Error<ReturnType<typeof readList>>,
  Effect.Services<ReturnType<typeof readList>>
> => {
  if (place === undefined) {
    return startNow(at);
  }
  const { rest } = place;
  return rest === undefined || rest.resting
    ? readTop(at, place)
    : readRest(at, place, rest);
};
