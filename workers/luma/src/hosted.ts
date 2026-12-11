// A look at a hosted calendar, through Luma's API: its events' changes, then the guests of those
// that have not ended, soonest first. Events are listed from a day back, so one that has started
// stays in view (its check-ins come then), and paged; Luma's 429 stops the calendar's look at once.
import { Effect, Option, Predicate } from "effect";

import {
  byId,
  guestChanges,
  markOf,
  seenOfEvent,
  seenOfGuest,
} from "./changes.ts";
import type { Mark } from "./changes.ts";
import type { Seen } from "./contracts.ts";
import type { PageOf } from "./contracts/shapes.ts";
import { eventsPage, guestsPage } from "./host.ts";
import {
  compareSource,
  keep,
  raiseAll,
  skip,
  skipUnless,
  sourceKey,
  stores,
} from "./record.ts";
import type { Look, Marks, Source } from "./record.ts";
import { service } from "./service.ts";

/** How far back the list starts: events running longer than this drop out once a day has passed. */
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MOST_EVENT_PAGES = 5;
const MOST_GUEST_PAGES = 10;

const tooFast = (problem: unknown) =>
  Predicate.isTagged(problem, "ServiceRefused") &&
  Predicate.hasProperty(problem, "status") &&
  problem.status === 429;

/** Up to `most` pages of a list, and whether it stopped before the end. */
const pages = <A, E, R>(
  most: number,
  page: (cursor: string | undefined) => Effect.Effect<PageOf<A>, E, R>
) =>
  Effect.gen(function* paging() {
    const all: A[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < most; n += 1) {
      const answer = yield* page(cursor);
      all.push(...answer.entries);
      if (
        !answer.has_more ||
        answer.next_cursor === undefined ||
        answer.next_cursor === null
      ) {
        return { all, cut: false };
      }
      cursor = answer.next_cursor;
    }
    return { all, cut: true };
  });

/** One event's guests compared with their marks; the marks to keep for it. */
const lookAtGuests = (
  look: Look,
  source: Source & { readonly account: string },
  event: Seen,
  before: Readonly<Record<string, Mark>> | undefined
) =>
  Effect.gen(function* guests() {
    const listed = yield* pages(MOST_GUEST_PAGES, (cursor) =>
      guestsPage(source.account, { cursor, event_id: event.id, limit: 100 })
    );
    const read = byId(listed.all.map(seenOfGuest));
    const marks = Object.fromEntries(
      Object.entries(read).map(([id, g]) => [id, markOf(g)])
    );
    if (before === undefined) {
      return marks;
    }
    // Not all raised: keep the old marks, so the next look finds the same changes.
    return (yield* raiseAll(look, source, guestChanges(event, before, read)))
      ? marks
      : before;
  });

/** A hosted calendar: its events' changes, then the guests of the soonest `most` not ended. */
export const lookAtHosted = (
  look: Look,
  named: string | undefined,
  most: number
) =>
  Effect.gen(function* hosted() {
    const { account } = yield* service.find(named);
    const source = { account, id: account, kind: "hosted" } as const;
    // Kept even if what follows fails, so a bad look does not forget what was seen.
    look.looked.add(sourceKey(source));
    const listed = yield* pages(MOST_EVENT_PAGES, (cursor) =>
      eventsPage(account, {
        after: new Date(look.now.getTime() - LOOKBACK_MS).toISOString(),
        cursor,
        limit: 100,
      })
    );
    const seens = listed.all.map(seenOfEvent);
    const added = yield* compareSource(look, source, byId(seens), {
      horizon: listed.cut ? (seens.at(-1)?.start_at ?? null) : null,
    });
    const { marks } = yield* stores;
    const kept = yield* marks.get(account);
    const window = seens
      .filter((s) => Date.parse(s.end_at ?? s.start_at) > look.now.getTime())
      .slice(0, most);
    const next: Record<string, Marks[string]> = {};
    for (const event of window) {
      // Never seen before: remember its guests. Newly added in this look: every guest is new.
      const before = Option.isNone(kept)
        ? undefined
        : (kept.value[event.id] ?? (added.has(event.id) ? {} : undefined));
      const result: Marks[string] | undefined = yield* lookAtGuests(
        look,
        source,
        event,
        before
      ).pipe(
        Effect.catch((error) =>
          tooFast(error)
            ? Effect.fail(error)
            : skip(
                look,
                `guests:${account}/${event.id}`
              )(error).pipe(Effect.as(before))
        )
      );
      if (result !== undefined) {
        next[event.id] = result;
      }
    }
    // Events that left the window take their guests' marks with them.
    yield* keep(marks, account, kept, next);
  }).pipe(
    Effect.catch(
      skipUnless(look, `hosted:${named ?? "default"}`, named === undefined)
    )
  );
