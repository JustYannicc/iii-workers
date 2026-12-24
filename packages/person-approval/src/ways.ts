// The two ways a call a person decided reaches a function, each told by two things together: the
// name the engine gives the calling worker, and the session that worker stamps on the call. The
// name alone is a claim a worker makes when it connects, and a stamp alone is metadata any caller
// can write; neither approves anything. What approves is the receipt, asked for with that session,
// and for approval-gate's own way only one it signed.
import { Predicate } from "effect";
import type { Invocation } from "iii-effect";

/** A worker that runs calls a person decided, and the metadata key it puts their session under. */
export interface Way {
  readonly stamp: string;
  readonly worker: string;
}

/** The agent harness: it releases a call held in one of iii's chats, with the chat's session. */
export const HARNESS_WAY: Way = {
  stamp: "__harness_session",
  worker: "harness",
};

/**
 * approval-gate itself: it keeps a call from a client outside iii's chats and runs it once after
 * the person's yes, with a session of its own for that one call.
 */
export const GATE_WAY: Way = {
  stamp: "__approval_session",
  worker: "approval-gate",
};

const WAYS: readonly Way[] = [HARNESS_WAY, GATE_WAY];

/**
 * The way a call's metadata says it came, with its session. `undefined` without a stamp, with an
 * empty one, and with both: no call comes both ways, so one that says so is neither's. Whether the
 * caller is that way's worker is for whoever asks to check.
 */
export const wayOf = (
  metadata: Invocation["metadata"]
): { readonly session: string; readonly way: Way } | undefined => {
  const [stamped, ...others] = WAYS.flatMap((way) =>
    Predicate.hasProperty(metadata, way.stamp)
      ? [{ session: metadata[way.stamp], way }]
      : []
  );
  if (stamped === undefined || others.length > 0) {
    return undefined;
  }
  const { session, way } = stamped;
  return Predicate.isString(session) && session !== ""
    ? { session, way }
    : undefined;
};
