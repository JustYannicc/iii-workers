// Who is there for each watch, and when each thing was last asked for. Whether somebody observes one
// watch is told from the observers' own filters: `isObserved` answers for every watch at once.
import { Effect, Schema } from "effect";
import { observerFilters } from "iii-effect";
import type { FunctionSpec, ObserverFilter } from "iii-effect";

const FIELDS = new Set(["input.watch_id", "output.watch_id"]);
const Clause = Schema.Record(Schema.String, Schema.Unknown);
const isClause = Schema.is(Clause);
const isClauses = Schema.is(Schema.Array(Clause));
type Condition = ObserverFilter[string];

// The operators a person picks ids with; any other one is left to the engine.
const Operators = Schema.Struct({
  $eq: Schema.optionalKey(Schema.Unknown),
  $exists: Schema.optionalKey(Schema.Boolean),
  $in: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  $ne: Schema.optionalKey(Schema.Unknown),
  $nin: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  $prefix: Schema.optionalKey(Schema.String),
});
const isOperators = Schema.is(Operators);

/** What a condition says of a call: it holds, it does not, or it hangs on another field. */
type Verdict = "maybe" | "no" | "yes";

const every = (verdicts: readonly Verdict[]): Verdict => {
  if (verdicts.includes("no")) {
    return "no";
  }
  return verdicts.includes("maybe") ? "maybe" : "yes";
};
const some = (verdicts: readonly Verdict[]): Verdict => {
  if (verdicts.includes("yes")) {
    return "yes";
  }
  return verdicts.includes("maybe") ? "maybe" : "no";
};
const verdictOf = (holds: boolean): Verdict => (holds ? "yes" : "no");

const operatorVerdict = (operators: typeof Operators.Type, id: string) => {
  const { $eq, $exists, $in, $ne, $nin, $prefix, ...others } = operators;
  return every([
    ...("$eq" in operators ? [verdictOf($eq === id)] : []),
    ...("$ne" in operators ? [verdictOf($ne !== id)] : []),
    ...($exists === undefined ? [] : [verdictOf($exists)]),
    ...($in === undefined ? [] : [verdictOf($in.includes(id))]),
    ...($nin === undefined ? [] : [verdictOf(!$nin.includes(id))]),
    ...($prefix === undefined ? [] : [verdictOf(id.startsWith($prefix))]),
    ...Object.keys(others).map(() => "maybe" as const),
  ]);
};

const fieldVerdict = (condition: Condition, id: string): Verdict => {
  if (!isClause(condition)) {
    return verdictOf(condition === id);
  }
  return isOperators(condition) ? operatorVerdict(condition, id) : "maybe";
};

const verdictFor = (filter: ObserverFilter, id: string): Verdict =>
  every(
    Object.entries(filter).map(([key, wanted]): Verdict => {
      if (key === "$and" || key === "$or") {
        const join = key === "$and" ? every : some;
        return isClauses(wanted)
          ? join(wanted.map((one) => verdictFor(one, id)))
          : "maybe";
      }
      if (key === "$not") {
        const inner = isClause(wanted) ? verdictFor(wanted, id) : "maybe";
        return inner === "maybe" ? "maybe" : verdictOf(inner === "no");
      }
      return FIELDS.has(key) ? fieldVerdict(wanted, id) : "maybe";
    })
  );

// No watch has an empty id, so an observer that would take this one asks for every watch.
const ANY_OTHER = "";

/**
 * Whether an observer with `filter` is there for `watchId`: it lets that watch through and not just
 * any. One that observes every watch gets its events too, but the chat that asked for this one has
 * not heard them. What else it filters on (a kind, the last event only) says which events it wants,
 * not which watch.
 */
export const isFor = (filter: ObserverFilter, watchId: string): boolean =>
  verdictFor(filter, watchId) !== "no" &&
  verdictFor(filter, ANY_OTHER) === "no";

/** What the worker's process knows of its watches beside their records; a restart starts afresh. */
export const attendance = <I, O, E>(
  event: FunctionSpec<I, O, E>,
  tickMs: number
) => {
  // By thing: however many chats watch it, it is asked for once, and left alone as long as asked.
  const asked = new Map<
    string,
    { at: number; failures: number; wait: number }
  >();
  // By watch: counted only while the worker runs, since a machine's sleep is no absence, and only
  // for the absence it is in.
  const away = new Map<string, { at: number; ms: number }>();
  const back = new Set<string>();
  const sends = new Map<string, number>();

  const observed = (watchId: string) =>
    observerFilters(event).pipe(
      Effect.map((filters) => filters.some((one) => isFor(one, watchId)))
    );

  return {
    /** How long nobody has observed the watch, in milliseconds. */
    awayMs: (id: string) => away.get(id)?.ms ?? 0,
    /** Counts a try to send the watch's event; how many there have been. */
    countSend: (id: string) => {
      const tries = (sends.get(id) ?? 0) + 1;
      sends.set(id, tries);
      return tries;
    },
    /** How many looks at the thing failed in a row, for whatever reason. */
    failuresOf: (thing: string) => asked.get(thing)?.failures ?? 0,
    forget: (id: string) => {
      away.delete(id);
      back.delete(id);
      sends.delete(id);
    },
    /** Whether the chat was away and its thing has not been looked at since. */
    isBack: (id: string) => back.has(id),
    /** Whether the thing is to be asked for: its interval is over, or a chat of it is just back. */
    isDue: (
      thing: string,
      at: {
        readonly every: number;
        readonly isBack: boolean;
        readonly now: number;
      }
    ) => {
      const last = asked.get(thing);
      if (last === undefined) {
        return true;
      }
      // Never before the service's own wait is over, also for a chat that is back.
      const wait = at.isBack ? last.wait : Math.max(at.every, last.wait);
      return at.now - last.at >= wait;
    },
    noteAsked: (
      thing: string,
      watches: readonly string[],
      at: {
        readonly failed: boolean;
        readonly now: number;
        readonly wait: number;
      }
    ) => {
      const failures = at.failed ? (asked.get(thing)?.failures ?? 0) + 1 : 0;
      asked.set(thing, { at: at.now, failures, wait: at.wait });
      for (const id of watches) {
        back.delete(id);
      }
    },
    /** Whether somebody observes the watch now; nobody there is added to the time it is alone. */
    noteObserved: (id: string, now: number) =>
      observed(id).pipe(
        Effect.tap((isHeard) =>
          Effect.sync(() => {
            const since = away.get(id);
            if (isHeard) {
              if (since !== undefined) {
                away.delete(id);
                back.add(id);
              }
              return;
            }
            const passed = since === undefined ? 0 : now - since.at;
            const ms = (since?.ms ?? 0) + Math.min(passed, 2 * tickMs);
            away.set(id, { at: now, ms });
          })
        )
      ),
    observed,
    sent: (id: string) => {
      sends.delete(id);
    },
  };
};
