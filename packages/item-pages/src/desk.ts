// What a worker keeps of its reads for pages, in memory only: when a host last changed, and which account
// has to wait for its limit. One desk for each connection to the engine, so that every window, and the
// event of a change, share what was read.
import { Clock, Effect } from "effect";
import type { Semaphore } from "effect";
import { IIIWorker } from "iii-effect/client";

import type { ItemsFailed } from "./format.ts";

/** Something kept for a source, by the question it answers. */
export interface Kept {
  readonly source: string;
}

export interface Hold {
  readonly failure: ItemsFailed;
  readonly until: number;
}

/** An answer to compare the next one with, as hashes. */
export interface Said {
  /** Without whether it can be merged, and what can be done with it. */
  readonly rest: string;
  /** All of it. While the service works out whether it can be merged, of the last answer that knew. */
  readonly whole: string | undefined;
}

/** What a page was last given of an item, as one account or as whichever can see it. */
export interface Given {
  readonly at: number;
  /** The service gave no new answer: whoever has it open was told, and is told again once it does. */
  readonly isOwed: boolean;
  /** How long it is good for is a pace, which many open items stretch, and no wait for the service. */
  readonly isPaced: boolean;
  /** Its answer. Missing while nobody has a good one, or was told that it is old. */
  readonly said: Said | undefined;
  /** A page shows that the service is still working out whether it can be merged. */
  readonly showsUnsettled: boolean;
  /** How long it is good for, in milliseconds. */
  readonly wait: number;
}

/** An item somebody read, and may have open (open.ts). */
export interface Open {
  /** By the account that was asked for; none is the empty one. */
  readonly given: Map<string, Given>;
  isBeingRead: boolean;
  /** The accounts it is being read as by the worker itself, and not for a page. */
  readonly looks: Set<string>;
}

/** When a list was looked at, and how long that is good for. */
export interface Turn {
  readonly at: number;
  /** As in Given. */
  readonly isPaced: boolean;
  readonly wait: number;
}

/** How far the lists that are observed were looked at (rounds.ts). */
export interface Rounds {
  /** No round before this time. */
  notBefore: number;
  /** What the observers asked for at the last one. */
  asks: string;
  /** The accounts there were at the last one. */
  sources: string | undefined;
  /** The lists that can't be looked at now, by key, of which their pages were told. */
  readonly stopped: Set<string>;
  /** By list. */
  readonly turns: Map<string, Turn>;
}

/** A page's list that came late or not at all. */
export interface Owed extends Kept {
  /** Not told of before this time. */
  readonly from: number;
  /** Its pages are not told yet that the service answers again. */
  readonly isOwed: boolean;
  readonly toldAt: number;
  /** How long it waits after it was told of, since that did not help the last time. */
  readonly wait: number;
}

/** What is owed a list when the accounts themselves could not be read. */
export const ACCOUNTS: Kept = { source: "accounts" };

export interface Desk {
  /** By host: how many open items are read there at once. */
  readonly doors: Map<string, Semaphore.Semaphore>;
  /** By host: when an open item there was last asked for in vain. Not there once one got an answer. */
  readonly down: Map<string, number>;
  /** By id, the one read last at the end. */
  readonly open: Map<string, Open>;
  /** By source and question: its pages are told once the source answers. */
  readonly owed: Map<string, Owed>;
  readonly rounds: Rounds;
  /** By host, and under no name for all of them: when something there was last known to have changed. */
  readonly changed: Map<string, number>;
  /** By source: the service answers nothing until then. */
  readonly limited: Map<string, Hold>;
  /** By source: less than a tenth of the limit is left, which is for what a person does. */
  readonly low: Map<string, Hold>;
  readonly shelves: Set<Map<string, Kept>>;
}

const desks = new WeakMap<IIIWorker["Service"], Desk>();

export const deskOf = Effect.gen(function* findDesk() {
  const worker = yield* IIIWorker;
  const known = desks.get(worker);
  if (known !== undefined) {
    return known;
  }
  const desk: Desk = {
    changed: new Map(),
    doors: new Map(),
    down: new Map(),
    limited: new Map(),
    low: new Map(),
    open: new Map(),
    owed: new Map(),
    rounds: {
      asks: "",
      notBefore: 0,
      sources: undefined,
      stopped: new Set(),
      turns: new Map(),
    },
    shelves: new Set(),
  };
  desks.set(worker, desk);
  return desk;
});

/**
 * What was read of a host before now is no longer how it is; without a host, of every one. Answers the time
 * from which on an answer knows of it.
 */
export const changedOn = (host = "") =>
  Effect.gen(function* markChanged() {
    const desk = yield* deskOf;
    const from = (yield* Clock.currentTimeMillis) + 1;
    desk.changed.set(host.toLowerCase(), from);
    return from;
  });

/** When something on a host was last known to have changed. */
export const changedAt = ({ changed }: Desk, host: string) =>
  Math.max(changed.get("") ?? 0, changed.get(host) ?? 0);

/** Forgets what was read as accounts that are no longer connected. */
export const keepOnly = (sources: ReadonlySet<string>) =>
  Effect.gen(function* forgetOthers() {
    const { limited, low, owed, shelves } = yield* deskOf;
    for (const shelf of shelves) {
      for (const [key, { source }] of shelf) {
        if (!sources.has(source)) {
          shelf.delete(key);
        }
      }
    }
    for (const [key, { source }] of owed) {
      if (!sources.has(source) && source !== ACCOUNTS.source) {
        owed.delete(key);
      }
    }
    for (const holds of [limited, low]) {
      for (const source of holds.keys()) {
        if (!sources.has(source)) {
          holds.delete(source);
        }
      }
    }
  });

/** Why this source is not asked now, if it has to wait: a list waits sooner than a person does. */
export const holdOf = (source: string, isList: boolean) =>
  Effect.gen(function* findHold() {
    const desk = yield* deskOf;
    const now = yield* Clock.currentTimeMillis;
    return [desk.limited.get(source), isList ? desk.low.get(source) : undefined]
      .filter((hold) => hold !== undefined && hold.until > now)
      .toSorted((a, b) => (b?.until ?? 0) - (a?.until ?? 0))[0];
  });

/** When it makes sense to ask again: not before a limit is over. */
export const refreshAfter = (
  sources: readonly Kept[],
  usual: number,
  isList: boolean
) =>
  Effect.gen(function* findWait() {
    const now = yield* Clock.currentTimeMillis;
    const holds = yield* Effect.all(
      sources.map(({ source }) => holdOf(source, isList))
    );
    // With several, the ones that answer are not kept waiting for the one that does not.
    const waits = holds.map((hold) =>
      hold === undefined ? usual : Math.max(usual, hold.until - now)
    );
    return Math.ceil(waits.length === 0 ? usual : Math.min(...waits));
  });
