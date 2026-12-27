// What a worker keeps of its reads for pages, in memory only: when a host last changed, and which account
// has to wait for its limit. One desk for each connection to the engine, so that every window, and the
// event of a change, share what was read.
import { Clock, Effect } from "effect";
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

export interface Desk {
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
    limited: new Map(),
    low: new Map(),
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
    const { limited, low, shelves } = yield* deskOf;
    for (const shelf of shelves) {
      for (const [key, { source }] of shelf) {
        if (!sources.has(source)) {
          shelf.delete(key);
        }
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
