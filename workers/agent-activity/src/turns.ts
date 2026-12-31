// When the turns of the agents' chats began and ended, and how. iii's chat list knows only a chat's
// latest state, so a chat that went on is gone from yesterday: each start and end is noted here as the
// harness reports it. Ids, times and outcomes only. Titles are read from iii when somebody asks.
import {
  Clock,
  Context,
  Effect,
  Layer,
  Ref,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
  reconnects,
  saidOnce,
} from "iii-effect";
import { privateState } from "iii-effect/private-state";

import manifest from "../package.json" with { type: "json" };
import { Id, Millis, onTurn, within } from "./contracts.ts";
import type { Turn, Window } from "./contracts.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The longest window (seven days), the day before it that says what ran as it began, and one to spare. */
const KEPT = 9 * DAY;
/** An hour's record is written whole each time. Past this many notes the hour says it was cut. */
const HOUR_ROWS = 2000;
const TURNS = "agent-activity.turns";
const HEARD = "agent-activity.heard";
export const STARTED = "agent-activity-turn-started";
export const ENDED = "agent-activity-turn-ended";

const RowSchema = Schema.Struct({
  session_id: Id,
  turn_id: Id,
  at: Millis,
  /** `running` for a start, which holds until an end is noted. */
  outcome: Schema.Literals([
    "running",
    "finished",
    "failed",
    "stopped",
    "asked",
    "continues",
    "unknown",
  ]),
});
export type Row = typeof RowSchema.Type;
const HourSchema = Schema.Struct({
  rows: Schema.Array(RowSchema),
  cut: Schema.Boolean,
});
const HeardSchema = Schema.Struct({
  /** When this worker first listened. */
  since: Millis,
  /** The last two signs that it listened. */
  before: Millis,
  alive: Millis,
  /** Stretches in which a turn may have begun or ended unheard. */
  gaps: Schema.Array(Schema.Struct({ from: Millis, to: Millis })),
});

const state = privateState(manifest.name, [TURNS, HEARD], {
  timeout: "5 seconds",
});
const hours = state.scope(TURNS, HourSchema);
const heard = state.scope(HEARD, HeardSchema);

/** What this process knows that the records don't yet. */
export class Unwritten extends Context.Service<
  Unwritten,
  {
    /**
     * Since when a note may be missing, or undefined where all is well. Infinity is a break whose
     * beginning the last sign of life tells.
     */
    readonly doubt: Ref.Ref<{ readonly since: number } | undefined>;
    /** One note at a time. Whoever reads waits for the one being written. */
    readonly writing: Semaphore.Semaphore;
  }
>()("agent-activity/Unwritten") {
  // In doubt until the first sign of life is written.
  static readonly make = Effect.all({
    doubt: Ref.make<{ readonly since: number } | undefined>({
      since: Number.POSITIVE_INFINITY,
    }),
    writing: Semaphore.make(1),
  });
  static readonly layer = Layer.effect(this, this.make);
}
const inDoubtSince = (since: number) =>
  Effect.gen(function* inDoubt() {
    yield* Ref.update((yield* Unwritten).doubt, (was) => ({
      since: Math.min(since, was?.since ?? since),
    }));
  });

const hourOf = (at: number) => new Date(at).toISOString().slice(0, 13);

const outcomeOf = (turn: Turn): Row["outcome"] => {
  if (turn.status === "failed") {
    return "failed";
  }
  if (turn.status === "cancelled") {
    return "stopped";
  }
  if (turn.status !== "completed") {
    return "unknown";
  }
  if ((turn.open_asks ?? 0) > 0) {
    return "asked";
  }
  return turn.terminal === false ? "continues" : "finished";
};

const contended = "another write came first" as const;
/** Read, change and write a record until nobody came between, for a few tries. */
const again = {
  schedule: Schedule.exponential("50 millis"),
  times: 5,
} as const;

/** Adds a note to its hour, once however often it is told. */
const note = (row: Row) =>
  Effect.gen(function* noteTurn() {
    const key = hourOf(row.at);
    const was = yield* hours.get(key);
    const rows = was?.rows ?? [];
    const isKnown = rows.some(
      (one) =>
        one.session_id === row.session_id &&
        one.turn_id === row.turn_id &&
        one.at === row.at &&
        one.outcome === row.outcome
    );
    if (isKnown || was?.cut === true) {
      return;
    }
    const next =
      rows.length >= HOUR_ROWS
        ? { rows, cut: true }
        : { rows: [...rows, row], cut: false };
    if (!(yield* hours.swap(key, next, was ?? undefined))) {
      return yield* Effect.fail(contended);
    }
  }).pipe(Effect.retry(again));

/** Removes what nobody can ask for any more, a month back for the time no worker ran. */
const forgetOld = Effect.gen(function* forgetHours() {
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    Array.from({ length: 30 * 24 }, (_, i) =>
      hourOf(now - KEPT - (i + 1) * HOUR)
    ),
    (key) =>
      hours
        .get(key)
        .pipe(
          Effect.flatMap((old) =>
            old === null || old === undefined
              ? Effect.void
              : hours.swap(key, null, old)
          )
        ),
    { concurrency: 4, discard: true }
  );
}).pipe(saidOnce("agent-activity forgetting old hours"));

export const onTurnLive = implement(onTurn, ({ output: turn }) =>
  Effect.gen(function* turnHeard() {
    const log = yield* EvlogLogger;
    const observer = (yield* CurrentInvocation)?.observer;
    const isOwn = observer === STARTED || observer === ENDED;
    // Another harness's helpers come without a parent: iii's chat list tells them apart later.
    const isSubAgent =
      (turn.parent ?? null) !== null ||
      (turn.parent_session_id ?? null) !== null;
    log.set({ turn: { own_observer: isOwn, sub_agent: isSubAgent } });
    if (!isOwn || isSubAgent) {
      return { noted: false };
    }
    const outcome = observer === STARTED ? "running" : outcomeOf(turn);
    const { writing } = yield* Unwritten;
    yield* note({
      session_id: turn.session_id,
      turn_id: turn.turn_id,
      at: turn.timestamp,
      outcome,
    }).pipe(
      Effect.tapError(() => inDoubtSince(turn.timestamp)),
      writing.withPermits(1)
    );
    log.set({ turn: { outcome } });
    return { noted: true };
  }).pipe(Effect.orDie)
);

const MINUTE = 60_000;
/** Longer without a sign of life than this, and nobody knows what was missed. */
const SILENCE = 2.5 * MINUTE;

/**
 * Writes that it listens, and the gap where it may not have. After a break the gap begins at the sign
 * of life before the last one: the last may have been written just after the break, before it was seen.
 */
const signOfLife = Effect.gen(function* stillListening() {
  const now = yield* Clock.currentTimeMillis;
  const { doubt } = yield* Unwritten;
  const inDoubt = yield* Ref.get(doubt);
  const was = yield* heard.get("listening");
  if (was === null || was === undefined) {
    const first = { since: now, before: now, alive: now, gaps: [] };
    if (!(yield* heard.swap("listening", first))) {
      return yield* Effect.fail(contended);
    }
  } else {
    if (inDoubt === undefined && now - was.alive < MINUTE) {
      return;
    }
    const isGap = inDoubt !== undefined || now - was.alive > SILENCE;
    const from = Math.min(was.before, inDoubt?.since ?? now, now);
    const gaps = was.gaps.filter((gap) => gap.to > now - KEPT);
    const last = gaps.at(-1);
    // One longer gap where they touch, so that a worker that keeps failing doesn't pile them up.
    const joined =
      last !== undefined && last.to >= from
        ? [...gaps.slice(0, -1), { from: Math.min(last.from, from), to: now }]
        : [...gaps, { from, to: now }];
    const next = {
      since: was.since,
      before: was.alive,
      alive: now,
      gaps: isGap ? joined : gaps,
    };
    if (!(yield* heard.swap("listening", next, was))) {
      return yield* Effect.fail(contended);
    }
  }
  // What came into doubt meanwhile stays for the next round.
  yield* Ref.update(doubt, (is) => (is === inDoubt ? undefined : is));
});

/** Listens to the harness, and keeps saying so. */
export const turnsNoted = Layer.effectDiscard(
  Effect.gen(function* follow() {
    const event = { capture: ["output"], max_in_flight: 1 } as const;
    yield* observe(
      { capture: event.capture, function_id: "harness::on-turn-started" },
      onTurn,
      { id: STARTED, max_in_flight: event.max_in_flight }
    );
    yield* observe(
      { capture: event.capture, function_id: "harness::on-turn-completed" },
      onTurn,
      { id: ENDED, max_in_flight: event.max_in_flight }
    );
    const sign = signOfLife.pipe(
      saidOnce("agent-activity noting that it listens")
    );
    yield* sign;
    yield* sign.pipe(
      Effect.repeat(Schedule.spaced("5 seconds")),
      Effect.forkScoped
    );
    yield* reconnects.pipe(
      Stream.runForEach(() =>
        inDoubtSince(Number.POSITIVE_INFINITY).pipe(Effect.andThen(sign))
      ),
      Effect.forkScoped
    );
    yield* forgetOld.pipe(
      Effect.repeat(Schedule.spaced("1 day")),
      Effect.forkScoped
    );
  })
);

/** What was noted for the window, and whether that is all there was. */
export const noted = (window: Window) =>
  Effect.gen(function* notedTurns() {
    const { doubt, writing } = yield* Unwritten;
    // A turn that ended before the question may still be on its way into the record.
    yield* writing.withPermits(1)(Effect.void);
    const inDoubt = yield* Ref.get(doubt);
    const listened = yield* heard.get("listening");
    const now = yield* Clock.currentTimeMillis;
    // The day before says which turns were running as the window began.
    const from = window.from - DAY;
    const until = Math.min(window.to, now);
    const keys: string[] = [];
    for (let at = from - (from % HOUR); at < until; at += HOUR) {
      keys.push(hourOf(at));
    }
    const read = yield* Effect.forEach(keys, (key) => hours.get(key), {
      concurrency: 8,
    });
    const found = read.flatMap((hour) => hour ?? []);
    // Not written down yet: from the last sign of life on, a note may be missing.
    const open =
      listened !== null &&
      listened !== undefined &&
      (inDoubt !== undefined || now - listened.alive > SILENCE)
        ? [
            {
              from: Math.min(listened.before, inDoubt?.since ?? now),
              to: now,
            },
          ]
        : [];
    return {
      rows: found
        .flatMap((hour) => hour.rows)
        .filter((row) => row.at < window.to)
        .toSorted((a, b) => a.at - b.at),
      isCut: found.some((hour) => hour.cut),
      isBefore:
        from <
        Math.max(listened?.since ?? Number.POSITIVE_INFINITY, now - KEPT),
      gaps: [...(listened?.gaps ?? []), ...open].filter(
        (gap) => gap.from < window.to && gap.to > from
      ),
    };
  });

/** A chat's part in the window: its latest note there, and how many of its turns touched it. */
export const partOf = (rows: readonly Row[], window: Window) => {
  const inside = rows.filter((row) => within(window, row.at));
  // A turn that ran as the window began, unless a later note before it says that it ended.
  const earlier = rows.findLast((row) => row.at < window.from);
  const carried = earlier?.outcome === "running" ? [earlier] : [];
  const touching = [...carried, ...inside];
  const last = touching.at(-1);
  return last === undefined
    ? undefined
    : {
        at: Math.max(last.at, window.from),
        outcome: last.outcome,
        turn_id: last.turn_id,
        turns: new Set(touching.map((row) => row.turn_id)).size,
      };
};
