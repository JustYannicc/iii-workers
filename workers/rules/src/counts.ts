// How often the two rules that look something up stop an agent, per day, so that a person can see
// whether the limits fit. Numbers only: no address, no document, no chat and no function is kept.
import {
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  CurrentInvocation,
  implement,
  observe,
  saidOnce,
  sayingChanges,
} from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { countAnswer, counts, DaySchema } from "./contracts.ts";
import type { Looked } from "./rule.ts";

type Day = typeof DaySchema.Type;
type About = keyof Day;

/** Days kept: long enough to compare a month with the one before. */
const KEPT_DAYS = 60;
/** Held calls remembered until the person answers; the oldest go first. */
const KEPT_CALLS = 1000;
/** Numbers waiting for iii's state; while it hangs, what comes after these is not counted. */
const KEPT_CHANGES = 1000;
/** This worker's observer of the gate's answers: the engine names it on what it delivers. */
const OBSERVER = "rules-count-answers";

type Change = (of: Day) => Day;

const looksInto = (looked: Looked): readonly (readonly [About, string])[] => [
  ...(looked.address === undefined
    ? []
    : [["addresses", looked.address] as const]),
  ...(looked.document === undefined
    ? []
    : [["documents", looked.document] as const]),
];

const adding =
  (about: About, change: (of: Day[About]) => Day[About]): Change =>
  (of) => ({ ...of, [about]: change(of[about]) });

const looking = (looked: Looked): Change[] =>
  looksInto(looked).map(([about, finding]) =>
    adding(about, (of) => ({
      ...of,
      looked: of.looked + 1,
      stopped:
        finding === "fine"
          ? of.stopped
          : { ...of.stopped, [finding]: (of.stopped[finding] ?? 0) + 1 },
    }))
  );

interface Call {
  readonly function_id: string;
  readonly session_id: string;
}
/** A call that waits for the person, with what speaks against it and the day it counts on. */
interface Waiting extends Call {
  readonly about: readonly About[];
  readonly day: string;
}

export class Counts extends Context.Service<
  Counts,
  {
    /** One judged call: what was found, and whether it now waits for the person. */
    readonly looked: (
      call: Call,
      looked: Looked,
      isHeld: boolean
    ) => Effect.Effect<void>;
    /** The person's answer to a call that waited; none when nobody gave one. */
    readonly answered: (
      call: Call,
      outcome: "allowed" | "denied" | undefined
    ) => Effect.Effect<void>;
    readonly days: Effect.Effect<
      readonly { readonly day: string; readonly counts: Day }[]
    >;
  }
>()("rules/Counts") {}

const none = { allowed: 0, denied: 0, looked: 0, stopped: {} };
const nothing: Day = { addresses: none, documents: none };
const DayText = Schema.fromJsonString(DaySchema);
const read = Schema.decodeUnknownOption(DayText);
const written = Schema.encodeSync(DayText);
const today = DateTime.now.pipe(Effect.map(DateTime.formatIsoDateUtc));
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export const countsKept = Layer.effect(
  Counts,
  Effect.gen(function* keepCounts() {
    const kv = yield* KeyValueStore.KeyValueStore;
    // Nobody waits for a number: a call is answered first, and counted after.
    const changes = yield* Queue.dropping<{ change: Change; day: string }>(
      KEPT_CHANGES
    );
    let waiting: readonly Waiting[] = [];
    let newest = "";

    const daysKept = kv.keys.pipe(
      Effect.map((keys) => keys.filter((key) => DAY.test(key)).toSorted())
    );
    const write = Effect.fn("rules.count")(function* write(
      day: string,
      change: Change
    ) {
      // A day that cannot be read, such as one from another version, starts anew.
      const counted = (text: string) =>
        written(change(Option.getOrElse(read(text), () => nothing)));
      if ((yield* kv.modify(day, counted)) === undefined) {
        yield* kv.set(day, written(change(nothing)));
      }
      if (day > newest) {
        const days = yield* daysKept;
        yield* Effect.forEach(
          days.slice(0, Math.max(0, days.length - KEPT_DAYS)),
          (each) => kv.remove(each)
        );
        newest = day;
      }
    });
    yield* Stream.fromQueue(changes).pipe(
      Stream.runForEach(({ change, day }) =>
        write(day, change).pipe(saidOnce("rules counting what it looked up"))
      ),
      Effect.forkScoped
    );

    return {
      answered: ({ function_id, session_id }, outcome) => {
        // The newest: an older one may be a question that never became a call, which nobody answers.
        const answered = waiting.findLast(
          (each) =>
            each.function_id === function_id && each.session_id === session_id
        );
        if (answered === undefined) {
          return Effect.void;
        }
        waiting = waiting.filter((each) => each !== answered);
        return outcome === undefined
          ? Effect.void
          : Queue.offerAll(
              changes,
              answered.about.map((about) => ({
                change: adding(about, (of) => ({
                  ...of,
                  [outcome]: of[outcome] + 1,
                })),
                day: answered.day,
              }))
            ).pipe(Effect.asVoid);
      },
      days: Effect.gen(function* days() {
        const all: { counts: Day; day: string }[] = [];
        for (const day of yield* daysKept) {
          const kept = read(yield* kv.get(day));
          if (Option.isSome(kept)) {
            all.push({ counts: kept.value, day });
          }
        }
        return all;
      }).pipe(Effect.orDie),
      looked: ({ function_id, session_id }, looked, isHeld) =>
        Effect.gen(function* lookedAt() {
          const day = yield* today;
          yield* Queue.offerAll(
            changes,
            looking(looked).map((change) => ({ change, day }))
          );
          const about = looksInto(looked).flatMap(([each, finding]) =>
            finding === "fine" ? [] : [each]
          );
          if (isHeld && about.length > 0) {
            waiting = [
              ...waiting.slice(1 - KEPT_CALLS),
              { about, day, function_id, session_id },
            ];
          }
        }),
    };
  })
).pipe(Layer.provide(keyValueStore({ scope: "rules-counts" })));

export const countsLive = implement(counts, () =>
  Effect.gen(function* countsHandler() {
    return { days: yield* (yield* Counts).days };
  })
);

/** The gate's words for an answer. `aborted`, the third, is none. */
const ANSWERS = new Map<string, "allowed" | "denied">([
  ["allow", "allowed"],
  ["deny", "denied"],
]);

export const countAnswerLive = implement(
  countAnswer,
  ({ input: { function_id, outcome, session_id } }) =>
    Effect.gen(function* countAnswerHandler() {
      // Anyone else could make the numbers say anything.
      const isHeard = (yield* CurrentInvocation)?.observer === OBSERVER;
      if (isHeard) {
        yield* (yield* Counts).answered(
          { function_id, session_id },
          ANSWERS.get(outcome)
        );
      }
      return {};
    })
);

/** Hears of every answer the person gives, once the gate is there to say so. */
export const hearingAnswers = Layer.effectDiscard(
  Effect.gen(function* hearing() {
    const scope = yield* Effect.scope;
    // Each attempt in its own scope: one that failed would keep the observer's id.
    const attempt = Effect.gen(function* observeOnce() {
      const own = yield* Scope.fork(scope);
      yield* observe(
        { capture: ["input"], function_id: "approval::on-pending-resolved" },
        countAnswer,
        { id: OBSERVER }
      ).pipe(
        Scope.provide(own),
        Effect.onError(() => Scope.close(own, Exit.void))
      );
    });
    yield* attempt.pipe(
      sayingChanges("rules hearing how a person answered"),
      Effect.retry(Schedule.spaced("1 minute")),
      Effect.forkIn(scope)
    );
  })
);
