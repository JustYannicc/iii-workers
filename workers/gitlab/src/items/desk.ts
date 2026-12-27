// What the worker keeps for pages of GitLab alone, beside what every such worker keeps (item-pages): what
// each GitLab does not know, how far the lists were read, and changes on their way. In memory only.
import { Effect, Queue } from "effect";
import { IIIWorker } from "iii-effect/client";
import { keepOnly as keepReadsOf } from "item-pages";

import type { Place } from "../changed-since.ts";
import type { News } from "../contracts/items-change.ts";
import type { Shown } from "./shown.ts";

interface Desk {
  /** Where each list that is looked at was read to, the one looked at last at the end (looks.ts). */
  readonly looked: Map<string, Place>;
  /** By source and size of the question: how much less than all of it is asked (list-read.ts). */
  readonly lighter: Map<string, number>;
  /** By source: the parts of a query this GitLab does not know. */
  readonly missing: Map<string, Set<string>>;
  /** Changes nobody was told of yet; the oldest go where nobody takes them. */
  readonly news: Queue.Queue<News>;
  /** The merge requests on the lists that were given out, by id, the newest last (shown.ts). */
  readonly shown: Map<string, Shown>;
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
    lighter: new Map(),
    looked: new Map(),
    missing: new Map(),
    news,
    shown: new Map(),
  };
  desks.set(worker, desk);
  return desk;
});

/** Forgets what was read as accounts that are no longer connected. */
export const keepOnly = (sources: ReadonlySet<string>) =>
  Effect.gen(function* forgetOthers() {
    yield* keepReadsOf(sources);
    const { lighter, missing, shown } = yield* deskOf;
    for (const [id, { source }] of shown) {
      if (!sources.has(source)) {
        shown.delete(id);
      }
    }
    for (const map of [lighter, missing]) {
      for (const key of map.keys()) {
        if (!sources.has(key.split(" ")[0] ?? "")) {
          map.delete(key);
        }
      }
    }
  });
