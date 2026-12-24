// What a page's reads last answered, kept in the tab's memory while nobody looks at the page, so the
// page shows it at once when the person comes back. Only answers are kept: the page's registry, and
// with it everything typed, a sign-in under way and every timer, still ends when the page closes.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { CallFailed } from "iii-effect/contract";

import { randomId } from "./random-id.ts";

/** How long answers are kept once the last page of the script has closed. */
const KEPT_FOR_MS = 60 * 60 * 1000;
/** The most answers kept; the one used longest ago goes first. */
const MOST_ANSWERS = 200;

/** An answer a memory holds on to until it drops it. */
interface Held {
  readonly drop: () => void;
  /** The atom it belongs to: an `Atom.family` keeps its members only while something holds them. */
  readonly owner: Atom.Atom<unknown>;
}

/** What makes a page's answers another thing's: see `ConsolePage`'s `forgetOn`. */
export interface Watch {
  readonly functions: readonly string[];
  readonly iii: ExtensionIii;
}

/** Which answers one page script keeps for one engine client, and until when. */
export interface Memory {
  /** A call of `functionId` began: what depends on it is outdated. */
  readonly changed: (functionId: string) => void;
  /**
   * It ended. An open page hears of it as an observer, and reads again; what no page heard, or what
   * failed and may have changed something all the same, outdates what was read during the call.
   */
  readonly ended: (functionId: string, answered: boolean) => void;
  readonly forget: (held: Held) => void;
  /**
   * A page is open: nothing expires until the returned function says it closed. What `watch` names
   * is observed for as long as anything is kept, so its call clears everything, page open or not.
   */
  readonly hold: (watch?: Watch) => () => void;
  /** Keeps `held`, as the one used last. */
  readonly keep: (held: Held) => void;
  /** Rises when one of `functionIds` changed something. An answer with a lower one is outdated. */
  readonly stamp: (functionIds: readonly string[]) => number;
}

/**
 * Runs `clear` on every call of `functions`, and `missed` when the connection is lost: the engine
 * tells an observer that is away nothing, then or later. Undefined where the console cannot say.
 */
const observing = (
  { functions, iii }: Watch,
  clear: () => void,
  missed: () => void
): (() => void) | undefined => {
  const id = `iii-effect-ui::forget::${randomId()}`;
  const ends: (() => void)[] = [];
  const end = () => {
    for (const stop of ends) {
      stop();
    }
  };
  try {
    ends.push(
      iii.addConnectionStateListener((state) => {
        if (state !== "connected") {
          missed();
        }
      }),
      iii.on(id, clear)
    );
    for (const functionId of functions) {
      ends.push(iii.observe(functionId, `${id}::${iii.browserId}`, {}));
    }
    return end;
  } catch {
    end();
    return undefined;
  }
};

export const makeMemory = (): Memory => {
  // A Set keeps the order of insertion, so adding one again makes it the last to go.
  const kept = new Set<Held>();
  const calls = new Map<string, number>();
  /** Rises when everything kept may be outdated. */
  let everything = 0;
  let open = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  const changed = (functionId: string) => {
    calls.set(functionId, (calls.get(functionId) ?? 0) + 1);
  };
  const forget = (held: Held) => {
    kept.delete(held);
    held.drop();
  };
  const outdate = () => {
    everything += 1;
  };
  const clear = () => {
    outdate();
    for (const held of kept) {
      forget(held);
    }
  };
  const expire = () => {
    clear();
    unwatch?.();
    unwatch = undefined;
  };
  return {
    changed,
    ended: (functionId, answered) => {
      if (open === 0 || !answered) {
        changed(functionId);
      }
    },
    forget,
    hold: (watch) => {
      open += 1;
      clearTimeout(expiry);
      if (watch !== undefined) {
        unwatch ??= observing(watch, clear, outdate);
      }
      return () => {
        open -= 1;
        if (open > 0) {
          return;
        }
        if (watch !== undefined && unwatch === undefined) {
          // Nobody would say that these became another thing's.
          clear();
          return;
        }
        expiry = setTimeout(expire, KEPT_FOR_MS);
      };
    },
    keep: (held) => {
      kept.delete(held);
      kept.add(held);
      const [oldest] = kept;
      if (kept.size > MOST_ANSWERS && oldest !== undefined) {
        forget(oldest);
      }
    },
    stamp: (functionIds) => {
      let stamp = everything;
      for (const functionId of functionIds) {
        stamp += calls.get(functionId) ?? 0;
      }
      return stamp;
    },
  };
};

/**
 * Each page bundles its own copy of this module, and the console hands a tab's pages one client, so
 * a memory is one script's, on one engine connection, and goes with the client.
 */
const memories = new WeakMap<ExtensionIii, Memory>();

export const memoryOf = (iii: ExtensionIii): Memory => {
  const existing = memories.get(iii);
  if (existing !== undefined) {
    return existing;
  }
  const made = makeMemory();
  memories.set(iii, made);
  return made;
};

/** One time the page is open. */
export interface Visit {
  /** In epoch milliseconds. */
  readonly began: number;
}

/** An answer, the visit it was read in, and when, in epoch milliseconds. */
interface Answer<A> {
  readonly at: number;
  /** The read's stamp when it began: once it has risen, the answer is from before a change. */
  readonly stamp: number;
  readonly value: A;
  readonly visit: Visit;
}

/** One read's answers, by the key that names what each depends on. */
export interface Answers<A> {
  /** The read heard that something it depends on ran. */
  readonly changed: (memory: Memory) => void;
  readonly forget: (memory: Memory, key: string) => void;
  /** The answer under `key`; one from before a change only in the visit `now` that it was read in. */
  readonly recall: (
    memory: Memory,
    key: string,
    now: Visit
  ) => Answer<A> | undefined;
  readonly remember: (
    memory: Memory,
    key: string,
    answer: Answer<A>,
    owner: Atom.Atom<unknown>
  ) => void;
  readonly stamp: (memory: Memory) => number;
}

/** The answers of a read that depends on `functionIds`. */
export const makeAnswers = <A>(functionIds: readonly string[]): Answers<A> => {
  const byMemory = new WeakMap<Memory, Map<string, Answer<A> & Held>>();
  const heard = new WeakMap<Memory, number>();
  const held = (memory: Memory, key: string) => byMemory.get(memory)?.get(key);
  const stamp = (memory: Memory) =>
    memory.stamp(functionIds) + (heard.get(memory) ?? 0);
  return {
    changed: (memory) => {
      heard.set(memory, (heard.get(memory) ?? 0) + 1);
    },
    forget: (memory, key) => {
      const answer = held(memory, key);
      if (answer !== undefined) {
        memory.forget(answer);
      }
    },
    recall: (memory, key, now) => {
      const answer = held(memory, key);
      if (
        answer === undefined ||
        (answer.visit !== now && answer.stamp !== stamp(memory))
      ) {
        return;
      }
      memory.keep(answer);
      return answer;
    },
    remember: (memory, key, answer, owner) => {
      const before = held(memory, key);
      if (before !== undefined) {
        memory.forget(before);
      }
      const mine = byMemory.get(memory) ?? new Map<string, Answer<A> & Held>();
      byMemory.set(memory, mine);
      const kept = { ...answer, drop: () => mine.delete(key), owner };
      mine.set(key, kept);
      memory.keep(kept);
    },
    stamp,
  };
};

/** The page's memory; none on a page that opts out, and outside `ConsolePage`. */
export const pageMemory = Atom.make<Memory | undefined>(undefined).pipe(
  Atom.keepAlive
);

/**
 * This visit: it begins when the page first reads anything, since every read asks for it before its
 * first answer. An answer dated before it began was read on an earlier one.
 */
export const visit = Atom.make((): Visit => ({ began: Date.now() })).pipe(
  Atom.keepAlive
);

/**
 * The codes of a call that got no answer: too slow, its worker away or gone meanwhile, or crashed.
 * Any other code, one this list does not know included, counts as a refusal.
 */
const NO_ANSWER: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "function_not_found",
  "interrupted",
  "invocation_failed",
  "invocation_stopped",
]);

/** Whether `failure` says that a call got no answer, so what was read before may still be true. */
export const noAnswer = (failure: Error): boolean =>
  failure instanceof CallFailed && NO_ANSWER.has(failure.code);

/** Whether `cause` leaves what was read before standing. */
const leavesStanding = <E>(
  cause: Cause.Cause<E>,
  unavailable: (failure: E) => boolean
): boolean =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => Cause.hasInterruptsOnly(cause),
    onSome: unavailable,
  });

/** One read, for the memory: which read's answers, under which key, and as of when. */
export interface Reading<A, E> {
  readonly answers: Answers<A>;
  readonly key: string;
  readonly memory: Memory;
  /** The atom the answers belong to. */
  readonly owner: Atom.Atom<unknown>;
  readonly unavailable: (failure: E) => boolean;
  readonly visit: Visit;
}

/**
 * `read`, its answer remembered when it ends. A failure that reached no answer changes nothing; any
 * other forgets what was there, for this visit and the next.
 */
export const remembering = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  { answers, key, memory, owner, unavailable, visit: now }: Reading<A, E>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const stamp = answers.stamp(memory);
    return read.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit)) {
            const at = Math.max(Date.now(), now.began);
            const answer = { at, stamp, value: exit.value, visit: now };
            answers.remember(memory, key, answer, owner);
          } else if (!leavesStanding(exit.cause, unavailable)) {
            answers.forget(memory, key);
          }
        })
      )
    );
  });

/**
 * `result` with the read's memory behind it: without an answer yet, the remembered one is shown as
 * `waiting`, dated when it was read; behind a failure it is the previous success. What the memory
 * no longer has, a refusal cleared, so a later failure does not bring it back.
 */
export const withMemory = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  {
    answers,
    key,
    memory,
    visit: now,
  }: Pick<Reading<A, E>, "answers" | "key" | "memory" | "visit">
): AsyncResult.AsyncResult<A, E> => {
  if (AsyncResult.isSuccess(result)) {
    // Read in this visit, so never dated before it, even when the computer's clock was set back.
    return result.timestamp >= now.began
      ? result
      : AsyncResult.success(result.value, {
          timestamp: now.began,
          waiting: result.waiting,
        });
  }
  const failed = AsyncResult.isFailure(result);
  const answer = answers.recall(memory, key, now);
  if (answer === undefined) {
    return failed
      ? AsyncResult.failure(result.cause, { waiting: result.waiting })
      : result;
  }
  // Told apart by the visit, not by the clock alone, which may have been set back since.
  const timestamp =
    answer.visit === now ? answer.at : Math.min(answer.at, now.began - 1);
  const last = (waiting: boolean) =>
    AsyncResult.success<A, E>(answer.value, { timestamp, waiting });
  return failed
    ? AsyncResult.failure(result.cause, {
        previousSuccess: Option.some(last(false)),
        waiting: result.waiting,
      })
    : last(true);
};

/** How what is shown stands: from this visit, or from before it, and whether a read is under way. */
export type Standing =
  | { readonly kind: "nothing" }
  | { readonly kind: "fresh" }
  | { readonly at: number; readonly kind: "updating" }
  | { readonly at: number; readonly kind: "not_updated" };

/**
 * How `result` stands in the visit `now`. Only `fresh` may be acted on: data from an
 * earlier visit, and data whose last read failed, says how old it is instead.
 */
export const standingOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  now: Visit
): Standing => {
  if (AsyncResult.isInitial(result)) {
    return { kind: "nothing" };
  }
  if (AsyncResult.isSuccess(result)) {
    if (result.timestamp >= now.began) {
      return { kind: "fresh" };
    }
    return {
      at: result.timestamp,
      kind: result.waiting ? "updating" : "not_updated",
    };
  }
  return Option.match(result.previousSuccess, {
    onNone: (): Standing => ({ kind: "nothing" }),
    onSome: ({ timestamp }): Standing => ({
      at: timestamp,
      kind: result.waiting ? "updating" : "not_updated",
    }),
  });
};
