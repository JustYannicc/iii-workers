// What a call that repeats (a poll, a cron's work, a sweep after every reconnect) says when it
// fails: a warning when it starts failing or fails otherwise, one line when it works again, and
// nothing while it goes on as it was. A failure is never swallowed unsaid, and one that lasts is
// not said on every repeat. Remembered by the call's name, for the worker it runs in (one per
// process; each worker a test builds has its own), in memory: a restart says a failure that is
// still there once more. `pnpm check:worker` holds a repeating call to it.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { failureIdentity } from "./errors.ts";
import { IIIWorker } from "./service.ts";

/** Outside any worker (a script, a test without one): one memory for the process. */
const PROCESS = { owner: "process" } as const;

/** Whose memory it is: the worker the call runs in, or the process. */
type Owner = IIIWorker["Service"] | typeof PROCESS;

/** What each call last said it failed with, while it fails, per worker. */
const failing = new WeakMap<Owner, Map<string, string>>();

const memoryOf = (owner: Owner): Map<string, string> => {
  const known = failing.get(owner);
  if (known !== undefined) {
    return known;
  }
  const made = new Map<string, string>();
  failing.set(owner, made);
  return made;
};

const Tagged = Schema.Struct({ _tag: Schema.String });
export const isTagged = Schema.is(Tagged);
const Answered = Schema.Struct({
  status: Schema.Int.check(Schema.isBetween({ maximum: 599, minimum: 100 })),
});

/**
 * A typed failure's name for a log line: its tag, with a `CallFailed`'s code or the HTTP status a
 * service answered (`CallFailed (TIMEOUT)`, `ServiceRefused (401)`). Never its message or another
 * field, which can hold a person's words.
 */
export const failureName = (failure: { readonly _tag: string }): string => {
  const { code, tag } = failureIdentity(failure);
  if (code !== tag) {
    return `${tag} (${code})`;
  }
  return Option.match(Schema.decodeUnknownOption(Answered)(failure), {
    onNone: () => tag,
    onSome: ({ status }) => `${tag} (${status})`,
  });
};

/** A cause for a log line: its typed failure's name, "failure", or "defect", never its message. */
export const failureKind = <E>(cause: Cause.Cause<E>): string => {
  const error = Cause.findErrorOption(cause);
  if (Option.isNone(error)) {
    return "defect";
  }
  return isTagged(error.value) ? failureName(error.value) : "failure";
};

/** How a failure is said: its name (the default), or its message, for one written by the worker. */
export interface Saying {
  readonly say?: "message" | "kind";
}

/** A cause in one line: the failure's own message, which stays the same while it lasts. */
export const failureText = <E>(cause: Cause.Cause<E>): string => {
  const failure = Cause.squash(cause);
  return failure instanceof Error ? failure.message : String(failure);
};

/**
 * Says what `what` found: a warning when it fails with something it did not say last time, a
 * line when it works again after failing, and nothing when nothing changed. `failure` is none
 * when it worked.
 */
export const sayOnChange = (
  what: string,
  failure: string | undefined
): Effect.Effect<void> =>
  Effect.serviceOption(IIIWorker).pipe(
    Effect.flatMap((worker) => {
      const memory = memoryOf(Option.getOrElse(worker, (): Owner => PROCESS));
      const before = memory.get(what);
      if (failure === before) {
        return Effect.void;
      }
      if (failure === undefined) {
        memory.delete(what);
        return Effect.logInfo(`${what} works again`);
      }
      memory.set(what, failure);
      return Effect.logWarning(`${what} failed: ${failure}`);
    })
  );

/**
 * `effect`, its failure said once per change and its recovery once, under `what`. The failure is
 * kept: for a call whose caller still decides what a failure means. Put it around the call alone,
 * before an `Effect.never` that follows it: only what ends is said to work again.
 */
export const sayingChanges =
  (what: string, saying: Saying = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      // An interruption says nothing: the call neither failed nor worked.
      Effect.onExit((exit) => {
        if (Exit.isSuccess(exit)) {
          return sayOnChange(what, undefined);
        }
        return Cause.hasInterruptsOnly(exit.cause)
          ? Effect.void
          : sayOnChange(
              what,
              saying.say === "message"
                ? failureText(exit.cause)
                : failureKind(exit.cause)
            );
      })
    );

/**
 * `effect`, its failure said once per change and its recovery once, under `what`, then answered
 * as none: for a repeating call whose loop goes on after a failure. A defect is said and answered
 * as none too, so it does not stop the loop for good; an interruption still passes.
 */
export const saidOnce =
  (what: string, saying: Saying = {}) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<Option.Option<A>, never, R> =>
    effect.pipe(
      sayingChanges(what, saying),
      Effect.map((value) => Option.some(value)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(Option.none<A>())
      )
    );
