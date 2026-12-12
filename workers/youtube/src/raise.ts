// Raising what a look found: one event per upload and per channel going live, each under an
// event_id that depends only on the change, within the bound on tries kept on the due list (cursor.ts). How a
// failed raise counts depends on what its failure proves: one the engine refused before it
// reached anyone (function_not_found, FORBIDDEN) never landed and stays due without bound; any
// other (TIMEOUT, interrupted, a crash, an answer lost) may have landed and counts. iii's SDK
// holds a raise made while the engine is unreachable and then fails it as TIMEOUT, which does
// not say whether it was sent, so that counts too. Events are raised through the engine
// (dispatch "remote"): this worker hosts them, and run in-process an answer would only say the
// handler ran, and a refusal would almost never come back.
import { Context, Effect, Result } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import type { Item } from "watching/backend";

import { MOST_TRIES } from "./cursor.ts";
import { onLive, onUpload } from "./events.contracts.ts";
import type { Happened } from "./events.contracts.ts";
import type { Retry } from "./found.ts";
import { videoIdOf } from "./shapes.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";

/** How an event is raised: by calling it, unless a test stands in. */
export const Raiser = Context.Reference<{
  readonly raise: (
    kind: "upload" | "live",
    event: Happened
  ) => Effect.Effect<Happened, CallFailed, IIIWorker>;
}>("youtube/Raiser", {
  defaultValue: () => ({
    raise: (kind, event) =>
      call(kind === "upload" ? onUpload : onLive, event, {
        dispatch: "remote",
      }),
  }),
});

const NEVER_LANDED = new Set(["function_not_found", "FORBIDDEN"]);

/** Whether a failed raise was refused before it reached anyone. */
export const neverLanded = (failure: CallFailed) =>
  NEVER_LANDED.has(failure.code);

/** The id an event keeps however often it is raised: one per account, kind and video. */
export const eventId = (
  account: string,
  kind: "upload" | "live",
  video: string
) => `youtube:${account}:${kind}:${video}`;

/** What a look will do with what it found, decided before it raises anything. */
export interface Plan {
  /** To raise this look, oldest first within each channel, each with the tries it had. */
  readonly raise: readonly Retry[];
  /** Which of those were due before: the rest are new. */
  readonly due: ReadonlySet<string>;
  /** Nothing to raise it with while a channel was skipped: kept due as it was. */
  readonly waiting: readonly Retry[];
  /** Tried the most times: given up for good, by event_id. */
  readonly givenUp: readonly string[];
  /** New, past the due list's room: left unseen for a later look. */
  readonly withheld: ReadonlySet<string>;
  /** Neither details nor an entry naming its channel: counted, recorded as seen. */
  readonly notRaised: number;
  /**
   * What was due and this look drops (given up, or nothing to raise it with): it stays due until
   * the look's record drops it, so a look stopped or refused before its record leaves it due for
   * the next look to drop and say again.
   */
  readonly dropped: readonly Retry[];
  /** Due, past `raises_per_look`: kept due as it was, unclaimed, for a later look. */
  readonly later: readonly Retry[];
  /** New, past `raises_per_look`: left unseen for a later look. */
  readonly deferred: ReadonlySet<string>;
}

/**
 * Of a look's `perLook` raises, how many are kept for new events while any wait: `percent` of them,
 * rounded up, but never all of them below 100 percent, so what is due always has one. A look of
 * one raise cannot share it: the one goes to what is new, as due events wait on the due list
 * without being lost, while a new one can leave its channel's newest 10.
 */
export const newShare = (perLook: number, percent: number) =>
  Math.min(
    Math.ceil((perLook * percent) / 100),
    percent < 100 && perLook > 1 ? perLook - 1 : perLook
  );

/**
 * Plan a look's raises. What is due comes first, then what is new in `rank`'s order (newOrder). A look raises at
 * most `perLook`, of which what is due takes all but `forNew` while new events wait, so due events
 * the engine keeps refusing never hold new ones off; the rest waits, due ones unclaimed. Every event raised takes a place on the due
 * list until it lands, so the list never holds more than `room`: when the room runs out, what a
 * channel holds back is newer than what it raised, so losing it means the channel's whole read is
 * new, which the look says as beyond_newest.
 */
export const planRaises = (input: {
  readonly label: string;
  readonly found: {
    readonly due: readonly Retry[];
    readonly uploads: readonly string[];
    readonly lives: readonly string[];
  };
  readonly room: number;
  readonly perLook: number;
  /** Of `perLook`, the raises kept for new events while any wait: what is due takes the rest. */
  readonly forNew: number;
  /** A video's place in the order new events are raised in: lower goes first. */
  readonly rank: (id: string) => number;
  readonly itemOf: (id: string) => Item | undefined;
  readonly canWait: (id: string) => boolean;
}): Plan => {
  const raise: Retry[] = [];
  const waiting: Retry[] = [];
  const givenUp: string[] = [];
  const withheld = new Set<string>();
  const dropped: Retry[] = [];
  const later: Retry[] = [];
  const deferred = new Set<string>();
  let notRaised = 0;
  const due = new Set(input.found.due.map(({ id }) => id));
  const order: readonly Retry[] = [
    ...input.found.due,
    ...[
      ...input.found.uploads.map((id) => ({ id, kind: "upload" as const })),
      ...input.found.lives.map((id) => ({ id, kind: "live" as const })),
    ].toSorted((a, b) => input.rank(a.id) - input.rank(b.id)),
  ];
  const taken = () =>
    raise.length + waiting.length + dropped.length + later.length;
  for (const entry of order) {
    const { id, kind, tries = 0 } = entry;
    const item = input.itemOf(id);
    if (!due.has(id) && taken() >= input.room) {
      withheld.add(id);
    } else if (item === undefined && due.has(id) && input.canWait(id)) {
      // Only what is due waits: it is on the due list already, so the look's record adds nothing to it.
      waiting.push({ id, kind, tries });
    } else if (item === undefined) {
      notRaised += 1;
      dropped.push(...(due.has(id) ? [entry] : []));
    } else if (tries >= MOST_TRIES) {
      givenUp.push(eventId(input.label, kind, id));
      dropped.push(entry);
    } else if (due.has(id) && raise.length >= input.perLook - input.forNew) {
      later.push({ id, kind, tries });
    } else if (raise.length >= input.perLook) {
      deferred.add(id);
    } else {
      raise.push({ id, kind, tries });
    }
  }
  // Raises new events left unused go to what is due, in its order.
  while (raise.length < input.perLook && later.length > 0) {
    raise.push(...later.splice(0, 1));
  }
  return {
    deferred,
    dropped,
    due,
    givenUp,
    later,
    notRaised,
    raise,
    waiting,
    withheld,
  };
};

/**
 * Raise what the look planned, each after its own claim: `claim` takes the event's try on the
 * due list by compare-and-set, and only a claim that holds is followed by the raise, so a look
 * stopped part way leaves at most the one raise in flight counted. A claim that does not hold
 * stops the look's raising; what is left is unclaimed and stays as it was. A raise that fails
 * does not stop the others: one the engine refused before it reached anyone gets its try back in
 * the record; one that may have landed keeps it.
 */
export const raisePlanned = <R>(input: {
  readonly label: string;
  readonly plan: Plan;
  readonly itemOf: (id: string) => Item | undefined;
  readonly fromEntry: (id: string) => boolean;
  readonly claim: (entry: Retry) => Effect.Effect<boolean, never, R>;
}) =>
  Effect.gen(function* raising() {
    const { label, plan } = input;
    const raiser = yield* Raiser;
    const raised = {
      live: 0,
      missing_details: 0,
      raise_failed: 0,
      uploads: 0,
    };
    const again: Retry[] = [...plan.waiting, ...plan.later];
    // New ones the look did not get to claim: left unseen for a later look.
    const unclaimed = new Set<string>();
    let claiming = true;
    for (const entry of plan.raise) {
      const { id, kind, tries = 0 } = entry;
      const item = input.itemOf(id);
      claiming &&= yield* input.claim(entry);
      if (!claiming || item === undefined) {
        if (plan.due.has(id)) {
          again.push(entry);
        } else {
          unclaimed.add(id);
        }
      } else {
        const event_id = eventId(label, kind, id);
        const result = yield* Effect.result(
          raiser.raise(kind, { account: label, event_id, item })
        );
        if (Result.isFailure(result)) {
          const counted = neverLanded(result.failure) ? tries : tries + 1;
          again.push({ id, kind, tries: counted });
          raised.raise_failed += 1;
        } else {
          raised[kind === "upload" ? "uploads" : "live"] += 1;
          raised.missing_details += input.fromEntry(id) ? 1 : 0;
        }
      }
    }
    return { again, raised, unclaimed };
  });

/**
 * The order new events are raised in: each channel's in the order it lists them, oldest place
 * first, and between channels the one whose next video came out first goes next, so no channel
 * waits on its place in the walk. Within a channel nothing is raised before what it lists below
 * it, so what a look holds back is always listed above what it raised: if the channel pushes it
 * out of the read, the whole read is new, which the look says as beyond_newest. What the read
 * no longer shows goes first.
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
