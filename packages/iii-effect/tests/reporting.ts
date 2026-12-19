// A served function whose handler fails in the way a test picks, with error reporters provided
// around `serve`: what `serve-reports*.test.ts` read a reporter's view of a failed invocation from.
import { inspect } from "node:util";

import { Effect, ErrorReporter, Layer, Schema } from "effect";
import type { Cause, Result } from "effect";
import * as Option from "effect/Option";

import {
  CallFailed,
  call,
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";

export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {}

/** What the handler does with the input's `how`. */
const How = Schema.Literals([
  "succeed",
  "fail",
  "die",
  "bad-output",
  "self-report",
  "nested",
]);

export const probe = defineFunction({
  description: "Fails the way its input says.",
  error: Refused,
  id: "test::probe",
  input: Schema.Struct({ how: How, secret: Schema.String }),
  // At most two characters, with a message that quotes the value, as a worker's own check may:
  // an echoed secret breaks it.
  output: Schema.Struct({
    echoed: Schema.String.check(
      Schema.makeFilter((value: string) =>
        value.length <= 2 ? true : `"${value}" is longer than two characters`
      )
    ),
  }),
});

/** The same function as a caller with an outdated contract sees it: `how` is a number there. */
const outdated = defineFunction({
  ...probe,
  input: Schema.Struct({ how: Schema.Int, secret: Schema.String }),
});

const probeLive = implement(probe, ({ how, secret }) => {
  const refused = Effect.fail(new Refused({ reason: "no" }));
  const handlers = {
    // An output that breaks the output schema, holding the input's secret.
    "bad-output": Effect.succeed({ echoed: secret }),
    die: Effect.die(new Error("broken")),
    // A nested call whose callee's output broke the caller's contract, its issue quoting the value.
    nested: Effect.die(
      new CallFailed({
        code: "invalid_output",
        functionId: "test::callee",
        message: `"${secret}" is longer than two characters`,
      })
    ),
    fail: refused,
    "self-report": Effect.withErrorReporting(refused),
    succeed: Effect.succeed({ echoed: "ok" }),
  };
  return handlers[how];
});

const SECRET = "s3cret";

/** Whether `needle` is anywhere in `cause`, as a reporter that prints it in full would see. */
const holds = (cause: Cause.Cause<unknown>, needle: string): boolean =>
  inspect(cause, {
    customInspect: false,
    depth: null,
    showHidden: true,
  }).includes(needle);

export interface Report {
  /** Whether `secret` is anywhere in the cause the reporter was handed, as a reporter could look. */
  readonly holdsSecret: boolean;
  readonly code: string | undefined;
  readonly message: string;
  readonly name: string;
  /** The invocation in the reporter's fiber, where a reporter could read the payload from. */
  readonly invocation: unknown;
}

/** Call `effect` against the probe served with one recording reporter; what it was handed. */
export const reportsOf = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>
): Promise<readonly Report[]> => {
  const seen: Report[] = [];
  const reporter = ErrorReporter.make(({ cause, error, fiber }) => {
    const fields = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))(error)
    );
    seen.push({
      holdsSecret: holds(cause, SECRET),
      code: fields?.code,
      invocation: fiber.getRef(CurrentInvocation),
      message: error.message,
      name: error.name,
    });
  });
  await resultWith([reporter], effect);
  return seen;
};

/** `effect`'s result against the probe served with `reporters` around it. */
export const resultWith = async <A, E>(
  reporters: readonly ErrorReporter.ErrorReporter[],
  effect: Effect.Effect<A, E, IIIWorker>
): Promise<Result.Result<A, E>> => {
  const live = serve(probeLive).pipe(
    Layer.provide(ErrorReporter.layer(reporters)),
    Layer.provideMerge(testLayer())
  );
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(live))
  );
};

/** The names of the errors reported for `effect`. */
export const reportedNames = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>
): Promise<readonly string[]> => {
  const reports = await reportsOf(effect);
  return reports.map(({ name }) => name);
};

/** Call the probe with `how` and a secret. */
export const probing = (how: typeof How.Type) =>
  call(probe, { how, secret: SECRET });

/** The probe as a caller with an outdated contract calls it, with the secret: invalid input. */
export const outdatedCall = call(outdated, { how: 1, secret: SECRET });
