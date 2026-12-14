// What one process keeps for one kind of session: an entry per stored session (who it is, when
// it was last touched, the touches not stored yet), the lanes that write them (session-lane.ts),
// the idle check, and the sweep that loads what a predecessor left. Only this process writes the
// scope, so once the first sweep has loaded it a key without an entry has no session stored.
import {
  Clock,
  Duration,
  Effect,
  FiberSet,
  Option,
  Schedule,
  Stream,
} from "effect";

import { engineName } from "./engine-name.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import { emitSession, reportDropped } from "./session-event.ts";
import { runLane } from "./session-lane.ts";
import type { Entry, LaneContext } from "./session-lane.ts";
import { checkFields, identOf, newIdent, parse } from "./session-record.ts";
import type { Amounts } from "./session-record.ts";
import { sessionStore } from "./session-store.ts";

/** Past this many touches waiting on one key, or on all keys, a touch is refused. */
export const MAX_QUEUED = 1000;
export const MAX_PENDING = 100_000;
/** Up to this many sessions, each keeps a copy of its stored value to swap against without a read. */
const CACHED = 1000;
const SWEEP_CONCURRENCY = 8;
/** How long the layer's start waits for the first sweep before it goes on without it. */
const FIRST_SWEEP = Duration.seconds(2);

/** What the invocation that touched a session learns, at once. */
export interface Outcome {
  readonly id?: string;
  readonly trace?: string;
  /** Its fields are not stored: `error` says why when it is not the size cap. */
  readonly dropped: boolean;
  /** Why it is not stored yet (it is kept and tried again), or why it never will be. */
  readonly error?: string;
}

/** The sessions of kind `name` for as long as the scope lives: touch them, end them when idle. */
export const keepSessions = (options: {
  readonly name: string;
  readonly idle: Duration.Duration;
}) =>
  Effect.gen(function* keeper() {
    const { idle, name } = options;
    const idleMillis = Duration.toMillis(idle);
    const worker = yield* IIIWorker;
    const self = yield* engineName(worker);
    // The scope keeps the package name: renaming it would orphan the sessions already open.
    const store = sessionStore(worker, `sessions.${worker.name}.${name}`);
    const entries = new Map<string, Entry>();
    // Keys in the scope that hold no session: not read again.
    const foreign = new Set<string>();
    let loaded = false;
    let pending = 0;
    let failing: string | undefined;
    const lanes = yield* FiberSet.make();

    const lane: LaneContext = {
      dequeued: (count) => {
        pending -= count;
      },
      emit: (session, end) => emitSession(name, self, session, end),
      health: (why) => {
        failing = why;
      },
      idle,
      report: (entry, why, touches, what) =>
        reportDropped(name, self, entry.key, why, touches, what),
      settled: (entry) => {
        // Kept while a record may be left (an end that failed): it knows what was emitted.
        if (
          entry.next === null &&
          entry.queue.length === 0 &&
          entry.stored === null
        ) {
          entries.delete(entry.key);
        } else if (entries.size > CACHED) {
          entry.stored = undefined;
        }
      },
      store,
    };

    const entryFor = (key: string): Entry => {
      const known = entries.get(key);
      if (known !== undefined) {
        return known;
      }
      const created: Entry = {
        closing: undefined,
        emitted: undefined,
        expire: false,
        failing: undefined,
        key,
        last: 0,
        next: loaded ? null : undefined,
        queue: [],
        running: false,
        stored: loaded ? null : undefined,
      };
      entries.set(key, created);
      return created;
    };
    const start = (entry: Entry) =>
      Effect.suspend(() => {
        if (entry.running) {
          return Effect.void;
        }
        entry.running = true;
        return FiberSet.run(lanes, runLane(lane, entry)).pipe(Effect.asVoid);
      });

    /**
     * One stored key not known here: resume it, or finish the close it holds. A known key whose
     * end failed (nothing next, nothing waiting, what is stored unknown) is tried again.
     */
    const load = (key: string) =>
      Effect.gen(function* loadKey() {
        const known = entries.get(key);
        if (
          known !== undefined &&
          !known.running &&
          known.next === null &&
          known.queue.length === 0 &&
          known.stored === undefined
        ) {
          known.expire = true;
          yield* start(known);
          return;
        }
        if (known !== undefined || foreign.has(key)) {
          return;
        }
        const raw = yield* store.get(key);
        const found = parse(raw);
        if (entries.has(key) || found.kind === "absent") {
          return;
        }
        if (found.kind === "unknown") {
          foreign.add(key);
          return;
        }
        const entry = entryFor(key);
        entry.stored = entries.size <= CACHED ? raw : undefined;
        if (found.kind === "open") {
          entry.next = identOf(found.session);
          entry.last = found.session.last;
        } else {
          entry.next = null;
          entry.expire = true;
          yield* start(entry);
        }
      });
    // Every key, then each record not loaded yet on its own.
    const sweep = store.keys.pipe(
      Effect.flatMap((keys) =>
        Effect.forEach(keys, load, {
          concurrency: SWEEP_CONCURRENCY,
          discard: true,
        })
      ),
      Effect.tap(() =>
        Effect.sync(() => {
          loaded = true;
        })
      )
    );
    const sweepOrWarn = sweep.pipe(
      Effect.catch(({ message }) =>
        Effect.logWarning(`${name} sessions not swept: ${message}`)
      )
    );
    // At start until it works once (the engine may be away), then after every reconnect.
    const first = yield* Effect.exit(sweep.pipe(Effect.timeout(FIRST_SWEEP)));
    if (first._tag === "Failure") {
      yield* sweep.pipe(
        Effect.tapError(({ message }) =>
          Effect.logWarning(`${name} sessions not swept yet: ${message}`)
        ),
        Effect.retry(
          Schedule.min([
            Schedule.exponential("1 second"),
            Schedule.spaced("1 minute"),
          ])
        ),
        Effect.ignore,
        Effect.forkScoped
      );
    }
    yield* worker.reconnects.pipe(
      Stream.runForEach(() => sweepOrWarn),
      Effect.forkScoped
    );

    // The idle check: every twentieth of `idle` (at least a second, at most a minute).
    const every = Duration.clamp(Duration.millis(idleMillis / 20), {
      maximum: Duration.minutes(1),
      minimum: Duration.seconds(1),
    });
    const checkIdle = Effect.gen(function* checkIdle() {
      const now = yield* Clock.currentTimeMillis;
      for (const entry of entries.values()) {
        const quiet = now - Math.min(entry.last, now);
        if (
          !entry.running &&
          entry.next !== null &&
          entry.queue.length === 0 &&
          quiet >= idleMillis
        ) {
          entry.expire = true;
          yield* start(entry);
        }
      }
    });
    yield* checkIdle.pipe(
      Effect.delay(every),
      Effect.forever,
      Effect.forkScoped
    );

    // At a clean stop, writes still waiting get a moment to land.
    const busy = () =>
      [...entries.values()].filter((entry) => entry.running).length;
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* flushWrites() {
        yield* Effect.void.pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(20)),
            until: () => busy() === 0,
          }),
          Effect.timeoutOption(Duration.seconds(2))
        );
        if (busy() > 0) {
          yield* Effect.logWarning(
            `${name} sessions: writes to ${busy()} keys not stored at shutdown`
          );
        }
      })
    );

    const touch = (
      key: string,
      fields: Record<string, unknown>,
      amounts: Amounts,
      close: boolean
    ) =>
      Effect.gen(function* touchSession() {
        const invocation = yield* CurrentInvocation;
        const span = Option.getOrUndefined(
          yield* Effect.option(Effect.currentSpan)
        );
        const at = yield* Clock.currentTimeMillis;
        const checked = checkFields(fields);
        const error = "error" in checked ? checked.error : undefined;
        // The caps first: a refused touch leaves no entry behind.
        const waiting = entries.get(key)?.queue.length ?? 0;
        if (waiting >= MAX_QUEUED || pending >= MAX_PENDING) {
          return {
            dropped: true,
            error: `not stored: ${waiting} touches already wait for this key, ${pending} for all`,
          } satisfies Outcome;
        }
        const entry = entryFor(key);
        const session =
          entry.next === null ? newIdent(key, at, entry.closing) : entry.next;
        entry.queue.push({
          close,
          session,
          touch: {
            amounts,
            at,
            fields: "fields" in checked ? checked.fields : undefined,
            invocation: invocation?.invocationId,
            link:
              span === undefined
                ? undefined
                : { spanId: span.spanId, traceId: span.traceId },
          },
        });
        pending += 1;
        entry.last = at;
        if (session !== undefined) {
          entry.next = close ? null : session;
          if (close) {
            entry.closing = session.id;
          }
        }
        yield* start(entry);
        const why = error ?? entry.failing ?? failing;
        return {
          dropped: error !== undefined,
          ...(session === undefined
            ? {}
            : { id: session.id, trace: session.trace }),
          ...(why === undefined ? {} : { error: why }),
        } satisfies Outcome;
      });

    /** How many keys this process keeps an entry for (tests check it stays bounded). */
    const known = () => entries.size;

    return { known, sweep: sweepOrWarn, touch };
  });
