// What the worker keeps of its reads for pages, in memory only: when a GitLab last changed, which
// account has to wait for its limit, and what each GitLab does not know. One desk for each connection
// to the engine, so that every window, and the event of a change, share what was read.
import { Clock, Effect, Queue } from "effect";
import { IIIWorker } from "iii-effect/client";

import type { Place } from "../changed-since.ts";
import type { News } from "../contracts/items-change.ts";
import type { ItemsFailed } from "../contracts/items-format.ts";

/** Something kept for a source, by the question it answers. */
export interface Kept {
  readonly source: string;
}

interface Hold {
  readonly failure: ItemsFailed;
  readonly until: number;
}

export interface Desk {
  /** By host, and under no name for all of them: when something there was last known to have changed. */
  readonly changed: Map<string, number>;
  /** Where each list that is looked at was read to, the one looked at last at the end (looks.ts). */
  readonly looked: Map<string, Place>;
  /** By source and size of the question: how much less than all of it is asked (list-read.ts). */
  readonly lighter: Map<string, number>;
  /** By source: GitLab answers nothing until then. */
  readonly limited: Map<string, Hold>;
  /** By source: less than a tenth of the limit is left, which is for what a person does. */
  readonly low: Map<string, Hold>;
  /** By source: the parts of a query this GitLab does not know. */
  readonly missing: Map<string, Set<string>>;
  /** Changes nobody was told of yet; the oldest go where nobody takes them. */
  readonly news: Queue.Queue<News>;
  /** When each list that is observed was last looked at (looks.ts). */
  readonly turns: Map<string, number>;
  readonly shelves: Set<Map<string, Kept>>;
}

/** Changes that wait to be told. */
const WAITING = 200;
const desks = new WeakMap<IIIWorker["Service"], Desk>();

export const deskOf = Effect.gen(function* findDesk() {
  const worker = yield* IIIWorker;
  const known = desks.get(worker);
  if (known !== undefined) {
    return known;
  }
  const news = yield* Queue.sliding<News>(WAITING);
  const desk: Desk = {
    changed: new Map(),
    lighter: new Map(),
    limited: new Map(),
    looked: new Map(),
    low: new Map(),
    missing: new Map(),
    news,
    shelves: new Set(),
    turns: new Map(),
  };
  desks.set(worker, desk);
  return desk;
});

/** What was read of a host before now is no longer how it is. */
export const changedOn = (host: string) =>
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
    const desk = yield* deskOf;
    for (const shelf of desk.shelves) {
      for (const [key, { source }] of shelf) {
        if (!sources.has(source)) {
          shelf.delete(key);
        }
      }
    }
    for (const map of [desk.lighter, desk.limited, desk.low, desk.missing]) {
      for (const key of map.keys()) {
        if (!sources.has(key.split(" ")[0] ?? "")) {
          map.delete(key);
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
