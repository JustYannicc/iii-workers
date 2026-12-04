// What one write or one idle check does to a session's stored value: the compare-and-set
// attempts, waiting out or taking over someone else's close, and trying again with backoff while
// the store fails. The lanes that order these per key are in session-writer.ts.
import { Cause, Clock, Deferred, Duration, Effect, Exit } from "effect";

import { messageOf } from "./errors.ts";
import { LEASE } from "./session-close.ts";
import type { Closer } from "./session-close.ts";
import { opened, parse, touched } from "./session-record.ts";
import type { Parsed, Stored, Touch } from "./session-record.ts";
import type { SessionStore } from "./session-store.ts";

/** What the invocation that touched a session learns. */
export interface Outcome {
  readonly id?: string;
  readonly trace?: string;
  readonly dropped: boolean;
  /** Not stored yet: why. The write is kept and tried again. */
  readonly error?: string;
}

/** A touch waiting to be written, and who waits for it. */
export interface PendingTouch {
  readonly touch: Touch;
  readonly close: boolean;
  readonly done: Deferred.Deferred<Outcome>;
}
type Closing = Extract<Parsed, { kind: "closing" | "gone" }>;

/** What one write learned across its attempts. */
interface Progress {
  /** The session a closing or gone record held: the one opened next continues it. */
  continues: string | undefined;
  misses: number;
  waits: number;
}

const MAX_BACKOFF = Duration.toMillis(Duration.seconds(30));

/** 50 ms, doubling, capped at 30 s, with up to half again of jitter so copies do not collide. */
const backoff = (attempt: number) =>
  Effect.sync(() => {
    const base = Math.min(MAX_BACKOFF, 50 * 2 ** Math.min(attempt, 20));
    return Duration.millis(base + Math.random() * base * 0.5);
  });

/** Tell every touch in `batch` how it went. */
const settle = (
  batch: readonly PendingTouch[],
  outcome: (index: number) => Outcome
) =>
  Effect.forEach(
    batch,
    (op, index) => Deferred.succeed(op.done, outcome(index)),
    { discard: true }
  );

export interface OpsOptions {
  readonly store: SessionStore;
  readonly closer: Closer;
  readonly idle: Duration.Duration;
  /** The last stored value of each key this process knows, `null` for none: what it swaps against. */
  readonly cache: {
    readonly get: (key: string) => unknown;
    readonly has: (key: string) => boolean;
    readonly set: (key: string, value: unknown) => void;
    readonly delete: (key: string) => void;
  };
  /** A session is stored open, last touched at `last`: keep its idle timer. */
  readonly onOpen: (key: string, last: number) => Effect.Effect<void>;
  /** No session is open under the key any more: stop following it. */
  readonly onGone: (key: string) => Effect.Effect<void>;
  /** Look at the key again later: the store failed, or someone else's close is under way. */
  readonly checkLater: (
    key: string,
    after?: Duration.Duration
  ) => Effect.Effect<void>;
}

export const makeOps = (options: OpsOptions) => {
  const { cache, closer, store } = options;
  const idleMillis = Duration.toMillis(options.idle);

  const remember = (key: string, current: unknown) => {
    if (
      parse(current).kind === "open" ||
      current === null ||
      current === undefined
    ) {
      cache.set(key, current ?? null);
    } else {
      cache.delete(key);
    }
  };
  const read = (key: string) =>
    cache.has(key) ? Effect.succeed(cache.get(key)) : store.get(key);

  /**
   * Someone is emitting the last session under `key`: wait for it, or take it over if its
   * owner is gone. The session written next continues it.
   */
  const awaitClose = (key: string, found: Closing, progress: Progress) =>
    Effect.gen(function* waitForClose() {
      cache.delete(key);
      const at = found.kind === "closing" ? found.claim.at : found.gone.at;
      progress.continues =
        found.kind === "closing" ? found.session.id : found.gone.id;
      let delay = Duration.millis(Math.min(500, 10 * 2 ** progress.waits));
      if (yield* closer.stale(at)) {
        const step =
          found.kind === "closing"
            ? yield* closer.recoverClosing(found.session, found.claim)
            : yield* closer.recoverGone(found.gone);
        delay =
          step === "retry" ? yield* backoff(progress.waits + 3) : Duration.zero;
      }
      progress.waits += 1;
      yield* Effect.sleep(delay);
    });

  /** One compare-and-set of `batch` on what is stored: whether it landed. */
  const attempt = (
    key: string,
    batch: readonly PendingTouch[],
    progress: Progress
  ) =>
    Effect.gen(function* attemptWrite() {
      const raw = yield* read(key);
      const found = parse(raw);
      if (found.kind === "unknown") {
        yield* settle(batch, () => ({
          dropped: false,
          error: `${store.scope}/${key} holds something that is not a session`,
        }));
        return true;
      }
      if (found.kind === "closing" || found.kind === "gone") {
        yield* awaitClose(key, found, progress);
        return false;
      }
      const now = yield* Clock.currentTimeMillis;
      let next: Stored =
        found.kind === "open"
          ? { ...found.session, phase: "open" }
          : opened(key, now, progress.continues);
      const dropped: boolean[] = [];
      for (const op of batch) {
        const result = touched(next, op.touch);
        ({ next } = result);
        dropped.push(result.dropped);
      }
      const expected = found.kind === "open" ? raw : undefined;
      const close = batch.at(-1)?.close === true;
      const result = close
        ? yield* closer.claim(next, expected, "closed")
        : yield* store.swap(key, expected, next);
      if (!result.swapped) {
        remember(key, result.current);
        progress.misses += 1;
        if (progress.misses > 2) {
          yield* Effect.sleep(yield* backoff(progress.misses - 3));
        }
        return false;
      }
      if (close) {
        cache.delete(key);
        yield* options.onGone(key);
        if ("step" in result && result.step === "retry") {
          yield* options.checkLater(key);
        }
      } else {
        cache.set(key, next);
        yield* options.onOpen(key, next.last);
      }
      const { id, trace } = next;
      yield* settle(batch, (index) => ({
        dropped: dropped[index] === true,
        id,
        trace,
      }));
      return true;
    });

  /** Write `batch` (touches, the last one maybe a close) until it lands. */
  const write = (key: string, batch: readonly PendingTouch[]) =>
    Effect.gen(function* writeBatch() {
      const progress: Progress = {
        continues: undefined,
        misses: 0,
        waits: 0,
      };
      for (let failures = 0; ; failures += 1) {
        const exit = yield* Effect.exit(attempt(key, batch, progress));
        if (Exit.isSuccess(exit)) {
          if (exit.value) {
            return;
          }
          continue;
        }
        // The store failed (or anything else did): whoever waits is told now; the write is
        // tried again.
        cache.delete(key);
        const why = messageOf(Cause.squash(exit.cause));
        yield* settle(batch, () => ({ dropped: false, error: why }));
        yield* Effect.sleep(yield* backoff(failures + 3));
      }
    });

  /** Emit the session under `key` if nobody touched it for `idle`; recover a stale close. */
  const expire = (key: string) =>
    Effect.gen(function* expireSession() {
      while (true) {
        const raw = yield* read(key);
        const found = parse(raw);
        if (found.kind === "absent" || found.kind === "unknown") {
          cache.delete(key);
          return yield* options.onGone(key);
        }
        if (found.kind === "closing" || found.kind === "gone") {
          cache.delete(key);
          const at = found.kind === "closing" ? found.claim.at : found.gone.at;
          if (!(yield* closer.stale(at))) {
            // Someone else is closing it: look again once their lease would have run out.
            return yield* options.checkLater(
              key,
              Duration.millis(Duration.toMillis(LEASE) + 1000)
            );
          }
          const step =
            found.kind === "closing"
              ? yield* closer.recoverClosing(found.session, found.claim)
              : yield* closer.recoverGone(found.gone);
          return yield* step === "retry"
            ? options.checkLater(key)
            : options.onGone(key);
        }
        const quiet = (yield* Clock.currentTimeMillis) - found.session.last;
        if (quiet < idleMillis) {
          // Touched meanwhile (here or by another copy): wait the rest.
          return yield* options.onOpen(key, found.session.last);
        }
        const claimed = yield* closer.claim(found.session, raw, "idle");
        if (claimed.swapped) {
          cache.delete(key);
          yield* options.onGone(key);
          return yield* claimed.step === "retry"
            ? options.checkLater(key)
            : Effect.void;
        }
        remember(key, claimed.current);
      }
    }).pipe(
      Effect.catch(() => {
        cache.delete(key);
        return options.checkLater(key);
      })
    );

  return { expire, write };
};
