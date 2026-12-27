// What the worker keeps for pages of Jira alone, beside what every such worker keeps (item-pages): how far
// each site was read, and changes on their way. In memory only.
import { Clock, Effect, Queue } from "effect";
import { IIIWorker } from "iii-effect/client";
import { lookSooner } from "item-pages";

import type { Place } from "../changed-issues.ts";
import type { News } from "../contracts/items-change.ts";

interface Desk {
  /** By source: where each site that is looked at was read to (looks.ts). */
  readonly looked: Map<string, Place>;
  /** Changes nobody was told of yet; the oldest go where nobody takes them. */
  readonly news: Queue.Queue<News>;
  /**
   * By host of which a list was given out that Jira's search may not have known all of: from when on it is
   * taken to know what the first of them missed. Later changes don't put that off.
   */
  readonly unsettled: Map<string, number>;
  /** By host: when an issue there was last changed from here, or was seen to be other than by the search. */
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
  const desk: Desk = {
    looked: new Map(),
    news,
    unsettled: new Map(),
    written: new Map(),
  };
  desks.set(worker, desk);
  return desk;
});

/**
 * How long Jira's search may still give the state before a change. Atlassian says "a few seconds to
 * minutes": https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/
 */
const BEHIND = 60_000;
/** From when on a search of this site is taken to know every change that was made from here. */
export const settledOn = (host: string) =>
  deskOf.pipe(
    Effect.map(({ written }) => {
      const at = written.get(host);
      return at === undefined ? 0 : at + BEHIND;
    })
  );
/** An issue on this site changed, and Jira's search may not know it yet: its lists are looked at when it does. */
export const wroteOn = (host: string) =>
  Effect.gen(function* noteWritten() {
    const { written } = yield* deskOf;
    written.set(host, yield* Clock.currentTimeMillis);
    yield* lookSooner(host, BEHIND);
  });
