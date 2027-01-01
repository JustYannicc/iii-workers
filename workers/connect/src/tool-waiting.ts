// A run is one invocation of the function that called Connect. Its next question carries a
// snapshot of earlier steps so the person can continue without repeating an approved change.
// A change with an uncertain outcome stays marked even after its result is gone.
import { createHash, randomUUID } from "node:crypto";

import { Clock, Context, Effect, Option, Semaphore } from "effect";
import type * as Schema from "effect/Schema";

import type { ToolForm } from "./tool-question.ts";
import type { OpenQuestion, Questions, Taken } from "./tool-questions.ts";

/** A tool's answer, as connect::call-tool gives it. */
export interface ToolResult {
  readonly content: readonly Schema.Json[];
  readonly structured?: Schema.Json;
}

/** Whose call it is, and which: what a question and a kept result are found again by. */
export interface Asking {
  readonly accountId: string;
  /** The SHA-256 of the tool and its arguments (tool-question.ts). */
  readonly digest: string;
  readonly function: string;
  /** The function's invocation, as the engine names it. */
  readonly invocation: string;
  /** Whether it has to be asked for now, as a look right before a send: its answer is not kept. */
  readonly fresh: boolean;
  /** Whether the tool only reads: such a step can be asked for again without doing it twice. */
  readonly reads: boolean;
  readonly service: string;
  readonly signIn: string;
}

/** Shared results let one eviction release a step from every run and question. */
interface Step {
  readonly accountId: string;
  bytes: number;
  /** In the order results arrived, including those in the same millisecond. */
  order: number;
  /** Random: a question that a step hangs on is this step's own, and never anybody else's too. */
  readonly id: string;
  readonly key: string;
  readonly reads: boolean;
  /**
   * `open`: it went out, and nothing says what came of it. `lost`: done, its answer not kept.
   * `undone`: the service did nothing of it.
   */
  result: ToolResult | "lost" | "open" | "undone";
}

/** What is needed to answer a form: nothing of what it says. */
type Answerable = Pick<ToolForm, "field" | "key" | "state">;

/** A choice the gate handed out in this run, for the call it was made about. */
interface Answer {
  readonly accountId: string;
  readonly form: Answerable;
  readonly key: string;
  readonly value: string;
}

interface Waiting extends OpenQuestion {
  readonly requestDigest: string;
  readonly accountId: string;
  readonly form: Answerable;
  /** The values that let the call go on. */
  readonly allows: readonly string[];
  readonly key: string;
  readonly steps: readonly Step[];
}

interface Run {
  /** Answers taken for this run and not used yet. */
  answers: Answer[];
  /** The earliest expiry among the answers this run took. */
  until: number;
  /** One call at a time decides, so that two of one run do not ask the gate for one answer. */
  readonly deciding: Semaphore.Semaphore;
  /** Steps of the run before this one, each handed out once. */
  ready: Step[];
  /** What this run did or was handed, for the question that may come next. */
  steps: Step[];
  /** Calls that change something and went out without a question. */
  others: number;
  touched: number;
  /** Questions the gate gave this run no answer to. */
  readonly without: Set<string>;
}

/** How a call goes on. */
export type Next =
  | { readonly _tag: "plain" }
  | { readonly _tag: "unanswered" }
  | {
      readonly _tag: "answer";
      readonly form: Answerable;
      readonly until: number;
      readonly value: string;
    }
  | { readonly _tag: "kept"; readonly result: ToolResult }
  /** It was done, or may have been, in the run before: it is not sent again. */
  | { readonly _tag: "may_be_done" }
  | { readonly _tag: "said_no"; readonly partDone: boolean };

/** A call, as far as what is kept says something of it. */
interface Called {
  readonly fresh: boolean;
  readonly key: string;
}

const PLAIN: Next = { _tag: "plain" };
const UNANSWERED: Next = { _tag: "unanswered" };

const MINUTE = 60_000;
/** How long after its last call a run is taken for over: what it holds of answers goes. */
const RUN_LASTS = 2 * MINUTE;
/** How long it is remembered after that what a run changed, should it go on all the same. */
const RUN_NOTED = 30 * MINUTE;
/** How long kept results outlive a gate that does not say which questions are over. */
const UNSAID_LASTS = 10 * MINUTE;
const MOST_WAITING = 200;
const MOST_RUNS = 1000;

export interface WaitingLimits {
  /** All results kept together, in bytes; the oldest go first. */
  readonly all: number;
  /** One result, in bytes. */
  readonly one: number;
}
const LIMITS: WaitingLimits = { all: 8 * 1024 * 1024, one: 256 * 1024 };

const keyOf = (asking: Asking): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        asking.function,
        asking.service,
        asking.accountId,
        asking.signIn,
        asking.digest,
      ])
    )
    .digest("hex");

const isResult = (result: Step["result"]): result is ToolResult =>
  typeof result !== "string";

/**
 * Whether a step of the run before says how the same call goes on: with what it came to, or that it
 * may have been done. A read whose answer was not kept says nothing, and neither does a step the
 * service did nothing of: that call goes out like any other.
 */
const saysOf =
  ({ fresh, key }: Called) =>
  (step: Step): boolean =>
    step.key === key &&
    step.result !== "undone" &&
    (step.reads ? isResult(step.result) && !fresh : true);

/** Whether a step changed something, or may have. */
const isChange = ({ reads, result }: Step): boolean =>
  !reads && result !== "undone";

/** The oldest entry goes when there are too many. */
const atMost = (map: Map<string, unknown>, most: number) => {
  const [oldest] = map.keys();
  if (map.size > most && oldest !== undefined) {
    map.delete(oldest);
  }
};

/** What belongs to other accounts than this one. */
const notOf = <T extends { readonly accountId: string }>(
  all: readonly T[],
  accountId: string
): T[] => all.filter((each) => each.accountId !== accountId);

/** A change still in flight counts as uncertain. Its eventual result belongs to a later snapshot. */
const snapshotOf = (asking: Asking, run: Run | undefined) => {
  const steps =
    run === undefined
      ? []
      : [...run.steps, ...run.ready].flatMap((step) => {
          if (!isChange(step) && !isResult(step.result)) {
            return [];
          }
          return [step.result === "open" ? { ...step } : step];
        });
  const ids = steps.map(({ id }) => id);
  const key = keyOf(asking);
  return {
    digest:
      ids.length === 0
        ? key
        : createHash("sha256")
            .update(JSON.stringify([key, ids]))
            .digest("hex"),
    doneBefore: (run?.others ?? 0) + steps.filter(isChange).length,
    steps,
  };
};

export const makeWaiting = (limits: WaitingLimits = LIMITS) => {
  const waiting = new Map<string, Waiting>();
  const runs = new Map<string, Run>();
  // A late reply for a replaced question must not displace its replacement.
  const replaced = new Map<string, number>();
  /** When an account was forgotten, for a question that was on its way to the gate meanwhile. */
  const forgotten = new Map<string, number>();
  let silentSince: number | undefined;
  let order = 0;

  const steps = () =>
    new Set([
      ...[...waiting.values()].flatMap((each) => each.steps),
      ...[...runs.values()].flatMap((run) => [...run.ready, ...run.steps]),
    ]);

  /** Drops what is over by its time, then the oldest results past the size limit. */
  const tidy = (now: number) => {
    for (const [number, { until }] of waiting) {
      if (until <= now) {
        waiting.delete(number);
      }
    }
    for (const [number, until] of replaced) {
      if (until <= now) {
        replaced.delete(number);
      }
    }
    const held = new Set([...waiting.values()].flatMap((each) => each.steps));
    for (const [id, run] of runs) {
      if (run.touched + RUN_NOTED <= now) {
        runs.delete(id);
      } else if (run.touched + RUN_LASTS <= now) {
        run.answers = [];
        for (const step of [...run.ready, ...run.steps]) {
          if (!held.has(step) && isResult(step.result)) {
            step.result = "lost";
          }
        }
      }
    }
    const kept = [...steps()].filter(({ result }) => isResult(result));
    let total = kept.reduce((sum, { bytes }) => sum + bytes, 0);
    if (total <= limits.all) {
      return;
    }
    for (const step of kept.toSorted((a, b) => a.order - b.order)) {
      if (total <= limits.all) {
        break;
      }
      step.result = "lost";
      total -= step.bytes;
    }
  };

  const runOf = ({ invocation }: Asking, now: number): Run => {
    tidy(now);
    const found = runs.get(invocation) ?? {
      answers: [],
      deciding: Semaphore.makeUnsafe(1),
      others: 0,
      ready: [],
      steps: [],
      touched: now,
      until: Number.POSITIVE_INFINITY,
      without: new Set<string>(),
    };
    found.touched = now;
    runs.set(invocation, found);
    atMost(runs, MOST_RUNS);
    return found;
  };

  /** What this run already holds for a call: a kept step first, as it came first. */
  const held = (run: Run, call: Called): Next | undefined => {
    const step = run.ready.find(saysOf(call));
    if (step !== undefined) {
      run.ready = run.ready.filter((each) => each !== step);
      // It hangs on the next question too, should there be one.
      run.steps.push(step);
      return isResult(step.result)
        ? { _tag: "kept", result: step.result }
        : { _tag: "may_be_done" };
    }
    const answer = run.answers.find((each) => each.key === call.key);
    run.answers = run.answers.filter((each) => each !== answer);
    return answer === undefined
      ? undefined
      : {
          _tag: "answer",
          form: answer.form,
          until: run.until,
          value: answer.value,
        };
  };

  /** Takes over what an answer opens: the question's own, and the steps that hang on it. */
  const taken = (run: Run, question: Waiting, answer: Taken): void => {
    if (answer._tag === "none") {
      run.without.add(question.number);
      return;
    }
    waiting.delete(question.number);
    if (answer._tag === "chose" && question.allows.includes(answer.value)) {
      const { accountId, form, key } = question;
      run.until = Math.min(run.until, answer.until);
      run.answers.push({ accountId, form, key, value: answer.value });
      run.ready.push(...question.steps);
    }
  };

  /** How a call goes on: asked of the gate where a question or a kept result waits for it. */
  const next = Effect.fnUntraced(function* next<R = never>(
    asking: Asking,
    take: Questions["Service"]["take"],
    stillOn: Effect.Effect<boolean, never, R> = Effect.succeed(true)
  ) {
    const called = { fresh: asking.fresh, key: keyOf(asking) };
    const run = runOf(asking, yield* Clock.currentTimeMillis);
    return yield* Effect.gen(function* decide() {
      const { answers, ready } = run;
      if (
        (answers.length > 0 || ready.length > 0) &&
        (!(yield* stillOn) ||
          (yield* Clock.currentTimeMillis) >= run.until ||
          runs.get(asking.invocation) !== run ||
          answers !== run.answers ||
          ready !== run.ready)
      ) {
        return UNANSWERED;
      }
      const here = held(run, called);
      if (here !== undefined) {
        return here;
      }
      // A question is opened only for what it says of this call, its own first: whatever else hangs on
      // it is taken with it, and an answer nobody comes to stays with the gate.
      const all = [...waiting.values()].filter(
        ({ number }) => !run.without.has(number)
      );
      const about = [
        ...all.filter(({ key }) => key === called.key),
        ...all.filter(
          (each) => each.key !== called.key && each.steps.some(saysOf(called))
        ),
      ];
      for (const question of about) {
        const answer = yield* take(question);
        // The account, this entry or the run itself can disappear while we wait.
        const valid = yield* stillOn;
        const now = yield* Clock.currentTimeMillis;
        if (
          !valid ||
          answer._tag === "invalid" ||
          (answer._tag === "chose" &&
            (now >= answer.until || !question.allows.includes(answer.value))) ||
          now >= question.until ||
          waiting.get(question.number) !== question ||
          runs.get(asking.invocation) !== run
        ) {
          return UNANSWERED;
        }
        taken(run, question, answer);
        if (answer._tag === "said_no") {
          // Also where the no was to a later step: this one is not done again on the way there.
          return {
            _tag: "said_no",
            partDone: question.steps.some(isChange),
          } satisfies Next;
        }
        const found = held(run, called);
        if (found !== undefined) {
          return found;
        }
      }
      return PLAIN;
    }).pipe(run.deciding.withPermits(1));
  });

  /**
   * Notes that a call goes out now, before it does. `answered`: with the person's answer, so that
   * what comes of it is kept for the run after the next question. Another call that changes
   * something is only counted.
   */
  const goesOut = Effect.fnUntraced(function* goesOut(
    asking: Asking,
    answered: boolean
  ) {
    const run = runOf(asking, yield* Clock.currentTimeMillis);
    const { accountId, fresh, reads } = asking;
    if (!answered) {
      const count = reads ? 0 : 1;
      run.others += count;
      return {
        done: () => Effect.void,
        undone: Effect.sync(() => {
          run.others -= count;
        }),
      };
    }
    const step: Step = {
      accountId,
      bytes: 0,
      order: 0,
      id: randomUUID(),
      key: keyOf(asking),
      reads,
      result: "open",
    };
    run.steps.push(step);
    return {
      /** It came to this. */
      done: Effect.fnUntraced(function* done(result: ToolResult) {
        const bytes = Buffer.byteLength(JSON.stringify(result), "utf-8");
        const isKept = !fresh && bytes <= limits.one;
        order += 1;
        step.order = order;
        step.bytes = isKept ? bytes : 0;
        step.result = isKept ? result : "lost";
        tidy(yield* Clock.currentTimeMillis);
      }),
      /** Nothing of it was done. */
      undone: Effect.sync(() => {
        step.result = "undone";
      }),
    };
  });

  return {
    /** Keeps an open question, with what its run did before it. The first of one number stays. */
    asked: Effect.fnUntraced(function* asked(
      asking: Asking,
      { choices, field, key, state }: ToolForm,
      open: OpenQuestion,
      snapshot: ReturnType<typeof snapshotOf>,
      /** When the gate was asked: an account forgotten since keeps no question. */
      since: number
    ) {
      const now = yield* Clock.currentTimeMillis;
      const { accountId } = asking;
      const gone = (id: string) => (forgotten.get(id) ?? -1) >= since;
      if (
        open.until <= now ||
        gone(accountId) ||
        snapshot.steps.some((step) => gone(step.accountId))
      ) {
        return false;
      }
      if (replaced.has(open.number)) {
        return false;
      }
      const previous = waiting.get(open.number);
      if (previous !== undefined) {
        return (
          previous.askedDigest === open.askedDigest &&
          previous.requestDigest === snapshot.digest
        );
      }
      for (const [number, earlier] of waiting) {
        if (earlier.requestDigest === snapshot.digest) {
          waiting.delete(number);
          replaced.set(number, earlier.until);
          atMost(replaced, MOST_WAITING);
        }
      }
      waiting.set(open.number, {
        ...open,
        accountId,
        allows: choices.flatMap(({ allows, value }) => (allows ? [value] : [])),
        form: { field, key, state },
        key: keyOf(asking),
        steps: snapshot.steps,
        requestDigest: snapshot.digest,
      });
      atMost(waiting, MOST_WAITING);
      tidy(now);
      return true;
    }),
    /** How many steps of this call went through at the service, as far as this process knows. */
    before: ({ invocation }: Pick<Asking, "invocation">): number => {
      const run = runs.get(invocation);
      return run === undefined
        ? 0
        : run.others + [...run.steps, ...run.ready].filter(isChange).length;
    },
    /** Everything of an account goes: it was removed, or its sign-in for agents ended. */
    forget: Effect.fnUntraced(function* forget(accountId: string | undefined) {
      if (accountId === undefined) {
        return;
      }
      forgotten.set(accountId, yield* Clock.currentTimeMillis);
      atMost(forgotten, MOST_WAITING);
      for (const [number, question] of waiting) {
        if (
          question.accountId === accountId ||
          question.steps.some((step) => step.accountId === accountId)
        ) {
          waiting.delete(number);
        }
      }
      for (const run of runs.values()) {
        run.ready = notOf(run.ready, accountId);
        run.steps = notOf(run.steps, accountId);
        run.answers = notOf(run.answers, accountId);
      }
    }),
    /** Take this once, before asking. The count, digest and retained steps must agree. */
    snapshot: (asking: Asking) =>
      snapshotOf(asking, runs.get(asking.invocation)),
    goesOut,
    /** Whether something is kept that may answer a call, so that it need not go out. */
    mayHold: (asking: Asking): boolean => {
      const says = saysOf({ fresh: asking.fresh, key: keyOf(asking) });
      return (
        runs.get(asking.invocation)?.ready.some(says) === true ||
        [...waiting.values()].some(({ steps: before }) => before.some(says))
      );
    },
    next,
    /** Each minute: what is over goes, asked of the gate only while something waits. */
    sweep: Effect.fnUntraced(function* sweep(
      over: Questions["Service"]["over"]
    ) {
      const now = yield* Clock.currentTimeMillis;
      tidy(now);
      if (waiting.size === 0) {
        silentSince = undefined;
        return;
      }
      const checked = new Map(waiting);
      const said = yield* over([...checked.keys()]);
      if (Option.isSome(said)) {
        silentSince = undefined;
        for (const number of said.value) {
          if (waiting.get(number) === checked.get(number)) {
            waiting.delete(number);
          }
        }
        return;
      }
      silentSince ??= now;
      if (now - silentSince >= UNSAID_LASTS) {
        for (const [number, entry] of checked) {
          if (waiting.get(number) === entry) {
            waiting.delete(number);
          }
        }
      }
    }),
  };
};

/** This process's memory of open questions: one, wherever an account is removed or a tool called. */
export const ToolWaiting = Context.Reference("connect/ToolWaiting", {
  defaultValue: () => makeWaiting(),
});
