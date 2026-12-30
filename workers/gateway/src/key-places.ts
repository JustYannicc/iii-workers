// While a person is at their own limit, another request of theirs is of no use to
// the writer, and it costs both sides a check of who is there. A program that asks
// again the moment it is refused could keep the writer busy with that alone. The
// Gateway sees how many requests of a key are under way, so once the writer has
// refused one it knows how many are too many, and lets the next one in as soon as
// one of them ends.
//
// Only the writer decides. The person may have other keys, or a new limit by now,
// so one request a second gets through anyway, and each that is let through there
// is followed by more at once: twice as many while that is far below what ran
// lately, then one by one.
import { createHmac, randomBytes } from "node:crypto";

const askAgainMs = 1000;
// A key that was refused, here or by the writer, is known for so long after its
// last request. Any other is forgotten with its last one.
const keptMs = 60_000;
const pruneMs = 1000;
// An agent whose answer just ended asks again within milliseconds, the refused
// ones only once a second. So the same agents would keep all places. While
// somebody was refused so lately, every second place that comes free is held for
// a moment: who asks at once is refused too, and waits like the others.
const waitingMs = 1500;
const heldMs = 50;
/** So many more at once are no load, whatever ran before. */
const few = 8;

interface Key {
  /** Asked for a place, or has one, and has not ended. */
  open: number;
  running: number;
  /** The most that ran at once since the key is known. */
  peak: number;
  /** So many were open when the writer refused one more. */
  most?: number;
  /** What the writer said about waiting. */
  retryAfterSeconds: number;
  /** From then on the writer is asked again. */
  askAt: number;
  refused: number;
  /** The last time it was refused, here or by the writer. */
  refusedAt: number;
  /** Whether the last place that came free was held, and until when one is. */
  holds: boolean;
  heldUntil: number;
  seen: number;
}

/** One request that may go to the writer. */
export interface Place {
  readonly refused: false;
  /** How many of this key were refused here since the last one let in. */
  readonly before: number;
  /** The writer let it through, and it runs until it ends. */
  readonly admitted: () => void;
  /** The writer refused it because the key's owner has too many. */
  readonly tooMany: (retryAfterSeconds: number) => void;
  /** However it went. Only the first call counts. */
  readonly end: () => void;
  /** It is refused here after all, so it and `before` are still to be told. */
  readonly turnAway: () => void;
}
interface Refused {
  readonly refused: true;
  readonly retryAfterSeconds: number;
}

export const keyPlaces = () => {
  // Kept only while a key asks, and never readable.
  const secret = randomBytes(32);
  const keys = new Map<string, Key>();
  let prunedAt = 0;
  const prune = (now: number) => {
    if (now - prunedAt < pruneMs) {
      return;
    }
    prunedAt = now;
    for (const [id, { open, seen }] of keys) {
      if (open === 0 && now - seen >= keptMs) {
        keys.delete(id);
      }
    }
  };
  return {
    /** With `always` it only counts: what comes over an open WebSocket is the
     * writer's to decide, turn by turn. */
    enter: (text: string, always = false): Place | Refused => {
      const id = createHmac("sha256", secret).update(text).digest("base64");
      const now = performance.now();
      prune(now);
      const key: Key = keys.get(id) ?? {
        open: 0,
        running: 0,
        peak: 0,
        retryAfterSeconds: 1,
        askAt: 0,
        refused: 0,
        refusedAt: Number.NEGATIVE_INFINITY,
        holds: true,
        heldUntil: 0,
        seen: now,
      };
      keys.set(id, key);
      key.seen = now;
      if (!always && key.most !== undefined) {
        const full = key.open >= key.most;
        const held = now < key.heldUntil && key.open + 1 >= key.most;
        if (full ? now < key.askAt : held) {
          key.refused += 1;
          key.refusedAt = full ? now : key.refusedAt;
          return { refused: true, retryAfterSeconds: key.retryAfterSeconds };
        }
        if (full) {
          key.askAt = now + askAgainMs;
        }
      }
      const before = key.refused;
      key.refused = 0;
      key.open += 1;
      let state: "asking" | "ended" | "running" = "asking";
      const end = () => {
        if (state === "ended") {
          return;
        }
        if (state === "running") {
          key.running -= 1;
          const at = performance.now();
          if (at - key.refusedAt < waitingMs) {
            key.holds = !key.holds;
            key.heldUntil = key.holds ? at + heldMs : key.heldUntil;
          }
        }
        state = "ended";
        key.open -= 1;
        if (key.open === 0 && key.most === undefined && key.refused === 0) {
          keys.delete(id);
        }
      };
      return {
        refused: false,
        before,
        admitted: () => {
          if (state !== "asking") {
            return;
          }
          state = "running";
          key.running += 1;
          key.peak = Math.max(key.peak, key.running);
          if (key.most !== undefined && key.running > key.most) {
            // A place that a caller leaves is free here before it is there, so a
            // refusal can teach one too few. Doubling near the limit would then
            // send as many in vain.
            const far = key.running < Math.max(few, key.peak / 2);
            key.most = far ? 2 * key.running : key.running;
            key.askAt = 0;
          }
        },
        tooMany: (retryAfterSeconds) => {
          key.most = key.open - 1;
          key.retryAfterSeconds = retryAfterSeconds;
          key.refusedAt = performance.now();
          key.askAt = key.refusedAt + askAgainMs;
        },
        end,
        turnAway: () => {
          key.refused += before + 1;
          end();
        },
      };
    },
  };
};
export type KeyPlaces = ReturnType<typeof keyPlaces>;
