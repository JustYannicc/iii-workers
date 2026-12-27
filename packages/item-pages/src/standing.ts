// What pages with lists are told when the service stops answering and when it answers again: each once,
// however long it lasts.
import { Clock, Effect } from "effect";

import { tellPages } from "./announce.ts";
import type { ChangeEvent } from "./announce.ts";
import type { ItemsChanged } from "./change.ts";
import { ACCOUNTS, changedOn, deskOf } from "./desk.ts";
import type { Kept } from "./desk.ts";
import type { ItemsFailed } from "./format.ts";
import { willPass } from "./kept.ts";
import type { Got } from "./kept.ts";

/** The usual time between two looks. A list that goes on failing is told of after twice that, and so on. */
const LEAST = 120_000;
/** And at least this often. */
const SELDOM = 15 * 60_000;
/** Lists that are remembered for having failed. */
const MOST_OWED = 200;

/**
 * Remembers that a page was given no new list for this question, for as long as that passes by itself. When
 * its pages were told that the source answers again, and it failed once more, they are not told so soon.
 */
export const owes = ({ source }: Kept, question = "") =>
  Effect.gen(function* noteOwed() {
    const { owed } = yield* deskOf;
    const key = `${source}\n${question}`;
    const last = owed.get(key);
    if (last?.isOwed === true) {
      return;
    }
    const wait =
      last === undefined ? 0 : Math.min(SELDOM, 2 * Math.max(LEAST, last.wait));
    const toldAt = last?.toldAt ?? 0;
    // The newest last.
    owed.delete(key);
    owed.set(key, { from: toldAt + wait, isOwed: true, source, toldAt, wait });
    for (const old of [...owed.keys()].slice(0, owed.size - MOST_OWED)) {
      owed.delete(old);
    }
  });
/** An answer that worked. Other pages may still have an older one, and are told at the next look. */
const settles = ({ source }: Kept, question: string) =>
  Effect.gen(function* noteAnswer() {
    const { owed } = yield* deskOf;
    const key = `${source}\n${question}`;
    const last = owed.get(key);
    if (last?.isOwed === true) {
      owed.set(key, { ...last, from: 0, wait: 0 });
    } else {
      owed.delete(key);
    }
  });
/** A list as a page gets it. When it is an older one, or none, the page is told once there is a new one. */
export const owing =
  (who: Kept, question: string) =>
  <A, R>(read: Effect.Effect<Got<A>, ItemsFailed, R>) =>
    read.pipe(
      Effect.tap(({ late }) =>
        late === undefined ? settles(who, question) : owes(who, question)
      ),
      Effect.tapError((failure) =>
        willPass(failure) ? owes(who, question) : Effect.void
      )
    );
/** Those of the sources that answer again, of which a page was given no new list, once each. */
const takeOwed = (answered: ReadonlySet<string>) =>
  Effect.gen(function* takeDue() {
    const { owed } = yield* deskOf;
    const now = yield* Clock.currentTimeMillis;
    const waiting = [...owed].filter(
      ([, { isOwed, source }]) => isOwed && answered.has(source)
    );
    const due = new Set(
      waiting.flatMap(([, { from, source }]) => (from <= now ? [source] : []))
    );
    for (const [key, one] of waiting) {
      // All pages of the source read again then, whichever question it was.
      if (due.has(one.source)) {
        owed.set(key, { ...one, isOwed: false, toldAt: now });
      }
    }
    return due;
  });

type Places = ItemsChanged["places"];

/** Where a list that is observed is, and who may be asked for it. */
export interface Listed {
  /** Missing for what concerns the accounts. */
  readonly places: Places | undefined;
  readonly sources: readonly string[];
}
/** What came of one look. */
export interface Looked {
  /** The sources that answered. */
  readonly answered: ReadonlySet<string>;
  /** Those that did not, and may a while later, or have to wait. */
  readonly failed: ReadonlySet<string>;
  /** A list was given out that did not know of a change yet, and one that is read now does. */
  readonly isSettled?: boolean;
  /** One more question about lists that are looked at by themselves. */
  readonly isExtra?: boolean;
  readonly key: string;
  readonly places: Places | undefined;
}

/** Tells the pages with lists of these places to read them again, and that nothing read before counts. */
const tellLists = (
  event: ChangeEvent,
  host: string,
  lists: readonly { readonly places: Places | undefined }[]
) =>
  Effect.gen(function* tellOnce() {
    if (lists.length === 0) {
      return;
    }
    yield* changedOn(host);
    const isAnywhere = lists.some(({ places }) => places === undefined);
    const all = lists.flatMap(({ places = [] }) => places);
    yield* tellPages(event, {
      by: "service",
      items: [],
      places: isAnywhere
        ? []
        : [...new Map(all.map((one) => [one.scope, one])).values()],
    });
  });

/**
 * Tells the pages of a host, after a round there, that the service stopped answering for their lists, and
 * that it answers again: each once, however long it lasts and however many lists there are. `given` are the
 * sources a list was given out of: whoever got none knows it already.
 */
export const tellStanding = (
  event: ChangeEvent,
  host: string,
  looks: readonly Looked[],
  { given, lists }: { given: ReadonlySet<string>; lists: readonly Listed[] }
) =>
  Effect.gen(function* tellIfTurned() {
    const { stopped } = (yield* deskOf).rounds;
    const stops: Looked[] = [];
    const backs: Pick<Looked, "places">[] = [];
    for (const look of looks) {
      const { answered, failed, isSettled, key } = look;
      if (failed.size > 0) {
        // One nobody was told of is not told to be back either.
        if (!stopped.has(key) && [...failed].some((one) => given.has(one))) {
          stopped.add(key);
          stops.push(look);
        }
      } else if (answered.size > 0) {
        const isBack = stopped.delete(key);
        if (isBack || isSettled === true) {
          backs.push(look);
        }
      }
    }
    // Of these a page was given an older list, or none, whichever it was.
    const own = looks.filter(({ isExtra }) => isExtra !== true);
    const failing = new Set(own.flatMap(({ failed }) => [...failed]));
    const answering = own.flatMap(({ answered }) =>
      [...answered].filter((source) => !failing.has(source))
    );
    for (const source of yield* takeOwed(new Set(answering))) {
      backs.push(...lists.filter(({ sources }) => sources.includes(source)));
    }
    yield* tellLists(event, host, stops);
    yield* tellLists(event, host, backs);
  });

/**
 * The same for the accounts themselves, which every list needs: undefined when they could not be read. When
 * they are others than at the last round, as after a person signed in again, the lists are too.
 */
export const tellAccounts = (
  event: ChangeEvent,
  sources: readonly string[] | undefined,
  given: ReadonlySet<string>
) =>
  Effect.gen(function* tellIfOther() {
    const { rounds } = yield* deskOf;
    const { source: key } = ACCOUNTS;
    if (sources === undefined) {
      if (!rounds.stopped.has(key) && given.size > 0) {
        rounds.stopped.add(key);
        yield* tellLists(event, "", [{ places: undefined }]);
      }
      return;
    }
    const now = JSON.stringify(sources.toSorted());
    const isOther = rounds.sources !== undefined && rounds.sources !== now;
    rounds.sources = now;
    const isBack = rounds.stopped.delete(key);
    const isOwed = (yield* takeOwed(new Set([key]))).size > 0;
    yield* tellLists(
      event,
      "",
      isOther || isBack || isOwed ? [{ places: undefined }] : []
    );
    yield* settles(ACCOUNTS, "");
  });
