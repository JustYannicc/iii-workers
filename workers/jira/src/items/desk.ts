// What the worker keeps for pages of Jira alone, beside what every such worker keeps (item-pages): how far
// each site was read, and changes on their way. In memory only.
import { Effect, Queue } from "effect";
import { IIIWorker } from "iii-effect/client";

import type { Place } from "../changed-issues.ts";
import type { News } from "../contracts/items-change.ts";

interface Desk {
  /** By source: where each site that is looked at was read to (looks.ts). */
  readonly looked: Map<string, Place>;
  /** Changes nobody was told of yet; the oldest go where nobody takes them. */
  readonly news: Queue.Queue<News>;
  /** By host: when an issue there was last changed from here, or a watch saw that it was. */
  readonly written: Map<string, number>;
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
  const desk: Desk = { looked: new Map(), news, written: new Map() };
  desks.set(worker, desk);
  return desk;
});

/**
 * How long Jira's search may still give the state before a change. Atlassian says "a few seconds to
 * minutes": https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/
 */
export const BEHIND = 60_000;
/** From when on a search of this site is taken to know every change that was made from here. */
export const settledOn = (host: string) =>
  deskOf.pipe(
    Effect.map(({ written }) => {
      const at = written.get(host);
      return at === undefined ? 0 : at + BEHIND;
    })
  );
