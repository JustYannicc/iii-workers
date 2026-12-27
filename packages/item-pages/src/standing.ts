// What pages with lists are told when the service stops answering and when it answers again: each once,
// however long it lasts.
import { Clock, Effect } from "effect";

import { tellPages } from "./announce.ts";
import type { ChangeEvent } from "./announce.ts";
import type { ItemsChanged } from "./change.ts";
import { ACCOUNTS, changedOn, deskOf, holdOf } from "./desk.ts";
import type { Kept } from "./desk.ts";
import type { ItemsFailed } from "./format.ts";
import { willPass } from "./kept.ts";
import type { Got, Known } from "./kept.ts";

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
  /** Who may see it. Not everybody is asked once somebody did. */
  readonly there: readonly string[];
}

/** Those that answered, and those nobody had to ask, unless they have to wait. */
const answeringIn = ({ answered, failed, there }: Looked) =>
  Effect.gen(function* findAnswering() {
    const sources = [...answered];
    for (const source of answered.size === 0 ? [] : there) {
      const isAsked = answered.has(source) || failed.has(source);
      if (!isAsked && (yield* holdOf(source, true)) === undefined) {
        sources.push(source);
      }
    }
    return sources;
  });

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
      const isBack =
        failed.size === 0 && answered.size > 0 && stopped.delete(key);
      // One nobody was told of is not told to be back either.
      if (!stopped.has(key) && [...failed].some((one) => given.has(one))) {
        stopped.add(key);
        stops.push(look);
      } else if (isBack || isSettled === true) {
        backs.push(look);
      }
    }
    // Of these a page was given an older list, or none, whichever it was.
    const own = looks.filter(({ isExtra }) => isExtra !== true);
    const failing = new Set(own.flatMap(({ failed }) => [...failed]));
    const answering = (yield* Effect.all(own.map(answeringIn)))
      .flat()
      .filter((source) => !failing.has(source));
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
const tellAccounts = <R>(
  event: ChangeEvent,
  sources: readonly string[] | undefined,
  given: Effect.Effect<ReadonlySet<string>, never, R>
) =>
  Effect.gen(function* tellIfOther() {
    const { rounds } = yield* deskOf;
    const { source: key } = ACCOUNTS;
    if (sources === undefined) {
      if (!rounds.stopped.has(key) && (yield* given).size > 0) {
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

/** The sources a page was given a list of, of all lists that are kept. */
export const sourcesOf = <R>(
  lists: Effect.Effect<readonly Known<unknown>[], never, R>
) => lists.pipe(Effect.map((all) => new Set(all.map(({ source }) => source))));

/**
 * Reads the accounts for a round, and tells the pages with lists when that stops working, works again, or
 * they are others. `named` are their sources; undefined while nobody knows whether these are all.
 */
export const tellingAccounts =
  <A, R1>(
    event: ChangeEvent,
    given: Effect.Effect<ReadonlySet<string>, never, R1>,
    named: (found: A) => readonly string[] | undefined
  ) =>
  <E, R2>(read: Effect.Effect<A, E, R2>) =>
    read.pipe(
      Effect.tapError(() => tellAccounts(event, undefined, given)),
      Effect.tap((found) => {
        const sources = named(found);
        return sources === undefined
          ? Effect.void
          : tellAccounts(event, sources, given);
      })
    );
