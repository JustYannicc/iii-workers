/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Which tickets changed since the last look, read from Zendesk's list of tickets, the last to change
// first: a look reads back to where the one before began.
//
// Zendesk's times decide, by the newest ticket's own change, never by this machine's clock. A look
// goes back two minutes further than it has to, for a change that turns up late, and leaves out what
// it has seen there (`seen`). When there is more than a page, each look reads one and keeps where the
// next begins (`walk`): a ticket that changes meanwhile moves to the front, where the first look
// after the walk finds it, so none is passed over.
import { Effect, Result, Schema } from "effect";

import type { TicketChanged } from "./event-contracts.ts";
import {
  FEW,
  FIRST,
  mayBeOfOnePage,
  readPage,
  stepUp,
} from "./listed-tickets.ts";
import type { Listed, TicketsPage } from "./listed-tickets.ts";
import { kindOf, Seen, seenAs } from "./ticket-kinds.ts";
import {
  earlier,
  earlierBy,
  isWithin,
  later,
  secondAfter,
} from "./zendesk-time.ts";

// Zendesk leaves the newest minute out of its own exports "to prevent race conditions"
// (https://developer.zendesk.com/documentation/api-basics/working-with-data/using-the-incremental-export-api/):
// here that minute is read, and read again.
const OVERLAP_MS = 120_000;
// Zendesk's times are whole seconds. A ticket that changed in the second it is read could change once
// more in it, and nobody would see: it is left for the next look.
const FRESH_MS = 2000;
// Between the pages of a walk; with the clock's own second, some 30 lists a minute.
const PAUSE = "800 millis";
// Tickets known to be solved, to say reopened of one that no longer is.
const MOST_SOLVED = 1000;
// Looks at a page that fails while the list itself answers, before the walk begins again.
const MOST_FAILED = 3;

const Walk = Schema.Struct({
  // Looks in a row at the next page that failed.
  failed: Schema.optionalKey(Schema.Int),
  // The oldest change so far that was left for the next look.
  fresh: Schema.optionalKey(Schema.String),
  // Zendesk's cursor of the next page.
  page: Schema.String,
  // How far back it has read, and the newest change when it began.
  reached: Schema.String,
  // How many tickets to ask for next.
  size: Schema.Int,
  top: Schema.String,
});

/** Where the list was read to. */
export const Place = Schema.Struct({
  // The change time to read back to, itself included.
  from: Schema.String,
  // By id, the tickets seen since `from`.
  seen: Schema.Record(Schema.String, Seen),
  // The ids of tickets last seen solved, the latest at the end.
  solved: Schema.Array(Schema.Int),
  // What a walk that had to begin again had read already.
  told: Schema.optionalKey(
    Schema.Struct({ from: Schema.String, to: Schema.String })
  ),
  walk: Schema.optionalKey(Walk),
});
export type Place = typeof Place.Type;

/** A ticket that changed, and what happened to it. */
export interface Changed extends Listed {
  readonly kind: TicketChanged["kind"];
}

export interface Look {
  /** Oldest first. */
  readonly changed: readonly Changed[];
  readonly more: boolean;
  readonly place: Place;
  readonly said: readonly string[];
  readonly unreadable: readonly string[];
}

/** The newest change of a page: no later than Zendesk's clock, or one dated ahead hides the rest. */
const newestOf = (page: TicketsPage) => {
  const [newest] = page.tickets
    .map(({ at }) => at)
    .toSorted((a, b) => (a > b ? -1 : 1));
  if (newest === undefined || page.answered === undefined) {
    return newest ?? page.answered;
  }
  return earlier(newest, page.answered);
};

/** The tickets that cannot be read, once per change: one nobody touches would be named at every look. */
const namesOf = (page: TicketsPage, from: string, seen: Map<string, Seen>) => {
  const named: string[] = [];
  for (const { at, id } of page.unreadable) {
    if (id === undefined || at === undefined) {
      named.push(id === undefined ? "a ticket" : String(id));
    } else if (at >= from && seen.get(String(id))?.at !== at) {
      named.push(String(id));
      seen.set(String(id), { at, status: "unreadable" });
    }
  }
  return named;
};

/** What a page tells that was not told before, and what is remembered after it. */
const newIn = (page: TicketsPage, place: Place, top: string) => {
  const { from, told } = place;
  const seen = new Map(Object.entries(place.seen));
  const solved = new Set(place.solved);
  const again = earlierBy(top, OVERLAP_MS);
  const changed: Changed[] = [];
  let fresh = place.walk?.fresh;
  // The last to change comes last, and so stays longest among those known to be solved.
  for (const ticket of page.tickets.toReversed()) {
    const { at, id, status } = ticket;
    const before = seen.get(String(id));
    const isTold =
      (before !== undefined && before.at >= at) ||
      (told !== undefined && at > told.from && at <= told.to);
    const isFresh =
      page.answered !== undefined && isWithin(at, page.answered, FRESH_MS);
    if (at < from || isTold) {
      continue;
    }
    if (isFresh) {
      fresh = earlier(fresh ?? at, at);
      continue;
    }
    changed.push({
      ...ticket,
      kind: kindOf(ticket, { before, from, wasSolved: solved.has(id) }),
    });
    solved.delete(id);
    if (status === "solved") {
      solved.add(id);
    }
    // Only what the next look reads again.
    if (at >= again) {
      seen.set(String(id), seenAs(ticket));
    }
  }
  const unreadable = namesOf(page, from, seen);
  return {
    changed: changed.toSorted((a, b) => (a.at < b.at ? -1 : 1)),
    fresh,
    seen: Object.fromEntries(seen),
    solved: [...solved].slice(-MOST_SOLVED),
    unreadable,
  };
};

/** A place whose next look reads back to `to`, or as far as before when that is later. */
const readBackTo = (
  { from, seen, solved }: Pick<Place, "from" | "seen" | "solved">,
  to: string
): Place => {
  const next = later(from, to);
  return {
    from: next,
    seen: Object.fromEntries(
      Object.entries(seen).filter(([, { at }]) => at >= next)
    ),
    solved,
  };
};

const saidOf = ({ answered, size }: TicketsPage, asked: number) => [
  ...(answered === undefined ? ["no_date"] : []),
  ...(size < asked ? ["smaller_page"] : []),
];

/** Where the list is now: nothing is told of what is there already. */
export const startNow = (account: string) =>
  Effect.gen(function* readWhereNowIs() {
    const page = yield* readPage(account, FIRST);
    const newest = newestOf(page);
    if (newest === undefined) {
      return;
    }
    const window = earlierBy(newest, OVERLAP_MS);
    // A page that does not go back so far: only what it showed is known.
    const from =
      page.next === null || page.last === undefined
        ? window
        : later(window, earlier(page.last, newest));
    return {
      from,
      seen: Object.fromEntries(
        page.tickets
          .filter(({ at }) => at >= from)
          .map((ticket) => [String(ticket.id), seenAs(ticket)])
      ),
      solved: page.tickets
        .filter(({ status }) => status === "solved")
        .map(({ id }) => id)
        .toReversed(),
    } satisfies Place;
  });

/** What a page leads to: the next one, or the end of what changed. */
const goOn = (
  page: TicketsPage,
  place: Place,
  { asked, top }: { readonly asked: number; readonly top: string }
): Look => {
  const { changed, fresh, seen, solved, unreadable } = newIn(page, place, top);
  const reached = page.last ?? place.walk?.reached ?? top;
  const read = { ...place, seen, solved };
  const isDone = page.next === null || reached < place.from;
  const walk = {
    page: page.next ?? "",
    reached,
    // Larger again step by step: near a ticket that breaks its page only small ones are read.
    size: stepUp(page.size),
    top,
  };
  return {
    changed,
    more: !isDone,
    place: isDone
      ? readBackTo(read, earlierBy(top, OVERLAP_MS))
      : { ...read, walk: fresh === undefined ? walk : { ...walk, fresh } },
    said: saidOf(page, asked),
    unreadable,
  };
};

/**
 * A walk whose next page failed, also one ticket at a time: tried again, then begun again once, then
 * given up below where it stopped. The next look reads back to just after that ticket, or it would
 * come to the same page again, and again.
 */
const afterFailure = (place: Place, walk: typeof Walk.Type): Look => {
  const failed = (walk.failed ?? 0) + 1;
  const nothing = { changed: [], more: false, unreadable: [] };
  if (failed < MOST_FAILED) {
    return {
      ...nothing,
      place: { ...place, walk: { ...walk, failed, size: FEW } },
      said: ["page_failed"],
    };
  }
  const { from, seen, solved, told } = place;
  const { fresh, reached, top } = walk;
  const again = earlierBy(top, OVERLAP_MS);
  if (told === undefined) {
    return {
      ...nothing,
      // Up to where `seen` begins, which knows what was told since; what was left for the next look
      // was not told, and is newer.
      place: { from, seen, solved, told: { from: reached, to: again } },
      said: ["page_failed", "began_again"],
    };
  }
  const past = later(again, secondAfter(reached));
  return {
    ...nothing,
    place: readBackTo(place, fresh === undefined ? past : earlier(past, fresh)),
    said: ["page_failed", "gave_up_reading"],
    unreadable: [
      `tickets that last changed from ${from} to ${reached > told.to ? reached : earlier(reached, told.from)}`,
    ],
  };
};

/** What changed since `place`, one page of it, and where to go on. */
export const changedSince = (account: string, place: Place) =>
  Effect.gen(function* lookAtTickets() {
    const { walk } = place;
    if (walk === undefined) {
      const page = yield* readPage(account, FIRST);
      return goOn(page, place, {
        asked: FIRST,
        top: newestOf(page) ?? place.from,
      });
    }
    yield* Effect.sleep(PAUSE);
    const answer = yield* readPage(account, walk.size, walk.page).pipe(
      Effect.result
    );
    if (Result.isSuccess(answer)) {
      return goOn(answer.success, place, {
        asked: walk.size,
        top: walk.top,
      });
    }
    if (!mayBeOfOnePage(answer.failure)) {
      return yield* answer.failure;
    }
    // The page's own fault only if the list answers: an outage gives nothing up.
    yield* readPage(account, 1);
    return afterFailure(place, walk);
  });
