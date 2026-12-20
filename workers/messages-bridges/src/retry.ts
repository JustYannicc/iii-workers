import type { Effect } from "effect";

import type { takeBatch } from "./look-batch.ts";
import { accept, newsOf } from "./record.ts";
import type { FollowedRecord } from "./record.ts";

/** A main look can finish while a retry waits for the bridge. Preserve its
 * progress. If it passed the retry's answer, keep that answer's cursor until
 * the network catches up. Matrix cursors are opaque, only equality is safe. */
export const mergeRetry = (
  before: FollowedRecord,
  current: FollowedRecord,
  retry: Effect.Success<ReturnType<typeof takeBatch>>,
  space: number
) => {
  if (current.seq === before.seq) {
    return retry.next;
  }
  const original = new Map(before.held?.map((each) => [each.network, each]));
  const held = [...(retry.next.held ?? [])];
  const pending = new Set(held.map((each) => each.network));
  for (const each of current.held ?? []) {
    const old = original.get(each.network);
    if (old === undefined) {
      held.push(each);
      continue;
    }
    if (old.since !== each.since || old.retry_at !== each.retry_at) {
      return;
    }
    original.delete(each.network);
    const end = retry.answers.get(each.since)?.next_batch;
    if (
      !pending.has(each.network) &&
      end !== undefined &&
      retry.retryAt !== undefined &&
      before.since !== current.since &&
      end !== current.since
    ) {
      held.push({ network: each.network, since: end, retry_at: retry.retryAt });
    }
  }
  const added = newsOf(
    current,
    retry.next.waiting.slice(before.waiting.length)
  );
  if (original.size > 0 || added.length > space) {
    return;
  }
  return accept(current, added, current.since, held);
};
