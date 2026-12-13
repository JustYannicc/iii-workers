// What a look's changes are called and the order they go in: one event per upload and per
// channel going live, each under an event_id that depends only on the change, so a held look that
// asks again from the same cursor finds the same change under the same id.
import { videoIdOf } from "./shapes.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";

export type Kind = "upload" | "live";

/** The id an event keeps however often it is raised: one per account, kind and video. */
export const eventId = (account: string, kind: Kind, video: string) =>
  `youtube:${account}:${kind}:${video}`;

/**
 * The order a look's changes are raised in: each channel's in the order it lists them, oldest
 * place first, and between channels the one whose next video came out first goes next, so no
 * channel waits on its place in the walk. Within a channel nothing is raised before what it lists
 * below it. What the read no longer shows goes first.
 */
export const newOrder = (
  read: ReadonlyMap<string, readonly PlaylistItemAnswer[]>,
  publishedOf: (entry: PlaylistItemAnswer) => number
): ReadonlyMap<string, number> => {
  const queues = [...read].map(([playlist, items]) => ({
    at: 0,
    items: items.toReversed(),
    playlist,
  }));
  type Queue = (typeof queues)[number];
  // Ties go by channel, then by video, never by which read finished first.
  const first = (a: Queue, b: Queue) => {
    const [headA, headB] = [a.items[a.at], b.items[b.at]];
    if (headA === undefined || headB === undefined) {
      return headA !== undefined;
    }
    const [atA, atB] = [publishedOf(headA), publishedOf(headB)];
    if (atA !== atB) {
      return atA < atB;
    }
    if (a.playlist !== b.playlist) {
      return a.playlist < b.playlist;
    }
    return (videoIdOf(headA) ?? "") < (videoIdOf(headB) ?? "");
  };
  const total = queues.reduce((sum, queue) => sum + queue.items.length, 0);
  const rank = new Map<string, number>();
  for (let n = 0; n < total; n += 1) {
    let pick: Queue | undefined;
    for (const queue of queues) {
      if (pick === undefined || first(queue, pick)) {
        pick = queue;
      }
    }
    const head = pick?.items[pick.at];
    if (pick !== undefined) {
      pick.at += 1;
    }
    const id = head === undefined ? undefined : videoIdOf(head);
    if (id !== undefined && !rank.has(id)) {
      rank.set(id, rank.size);
    }
  }
  return rank;
};
