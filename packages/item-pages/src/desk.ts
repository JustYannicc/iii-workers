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

/** What a page was last given of an item, as one account or as whichever can see it. */
export interface Given {
  readonly at: number;
  /** Its answer, as a hash. Missing while nobody has a good one, or was told that it is old. */
  readonly said: string | undefined;
  /** Whose eyes it was read with. */
  readonly source: string | undefined;
  /** How long it is good for, in milliseconds. */
  readonly wait: number;
}

/** An item somebody read, and may have open (open.ts). */
export interface Open {
  /** By the account that was asked for; none is the empty one. */
  readonly given: Map<string, Given>;
  isBeingRead: boolean;
  /** The service gave no new answer: whoever has it open is told once it does. */
  isOwed: boolean;
}

/** How far the lists that are observed were looked at (rounds.ts). */
export interface Rounds {
  /** No round before this time. */
  notBefore: number;
  /** What the observers asked for at the last one. */
  asks: string;
  /** By list: when it was looked at, and how long that is good for. */
  readonly turns: Map<string, { readonly at: number; readonly wait: number }>;
}

/** What is owed a list when the accounts themselves could not be read. */
export const ACCOUNTS: Kept = { source: "accounts" };

export interface Desk {
  /** By host: how many open items are read there at once. */
  readonly doors: Map<string, Semaphore.Semaphore>;
  /** By id, the one read last at the end. */
  readonly open: Map<string, Open>;
  /** The sources of which a list came late or not at all: its pages are told once they answer. */
  readonly owed: Set<string>;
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
    limited: new Map(),
    low: new Map(),
    open: new Map(),
    owed: new Set(),
    rounds: { asks: "", notBefore: 0, turns: new Map() },
    shelves: new Set(),
  };
  desks.set(worker, desk);
  return desk;
});

/** What was read of a host before now is no longer how it is; without a host, of every one. */
export const changedOn = (host = "") =>
  Effect.gen(function* markChanged() {
    const desk = yield* deskOf;
    desk.changed.set(host.toLowerCase(), (yield* Clock.currentTimeMillis) + 1);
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
    for (const kept of [limited, low, owed]) {
      for (const source of kept.keys()) {
        if (!sources.has(source) && source !== ACCOUNTS.source) {
          kept.delete(source);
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
