// For a worker's tests, through `person-approval/testing`: whether each of its writes refuses a call with a
// field it does not take, by that field's name. It goes by what the contracts read, so a new write without a
// call to try is named too.
import { Result, Schema } from "effect";
import type { AnySpec } from "iii-effect/contract";

/** A field no function takes. */
const STRANGER = "not_a_field";
const REFUSES = new RegExp(`it takes no field ${STRANGER}`, "u");

const isWrite = Schema.is(
  Schema.declare(
    (given): given is AnySpec =>
      typeof given === "object" &&
      given !== null &&
      "id" in given &&
      "onBehalf" in given &&
      given.onBehalf !== undefined &&
      !("private" in given && given.private === true)
  )
);

export interface Writes {
  /** For each write, by its id, one call it takes, as it is sent. */
  readonly calls: Readonly<Record<string, Schema.JsonObject>>;
  /** What the worker's `src/contracts.ts` exports: `Object.values(contracts)` of `import * as contracts`. */
  readonly exported: readonly unknown[];
  /** The writes that take more than they name, each with why. */
  readonly takesMore?: Readonly<Record<string, string>>;
}

const problemOf = (
  { input }: AnySpec,
  sent: Schema.JsonObject | undefined,
  takesMore: string | undefined
) => {
  if (sent === undefined) {
    return "has no call to try: give one in calls";
  }
  const take = Schema.decodeUnknownResult(input);
  if (Result.isFailure(take(sent))) {
    return "does not take the call given for it";
  }
  const more = take(
    Object.fromEntries([...Object.entries(sent), [STRANGER, "x"]])
  );
  const isRefused =
    Result.isFailure(more) && REFUSES.test(String(more.failure));
  if (takesMore === undefined) {
    return isRefused
      ? undefined
      : "takes a field it does not know without a word: input: takesOnly(…)";
  }
  return isRefused ? "refuses such a field: take it off takesMore" : undefined;
};

/**
 * What is wrong with a worker's writes: one that drops a field it does not know, one without a call to try,
 * and a call or a reason for one that is not there. A test asserts there is nothing.
 */
export const droppedByWrites = ({
  calls,
  exported,
  takesMore = {},
}: Writes): readonly string[] => {
  const writes = exported.filter(isWrite);
  const ids = new Set(writes.map(({ id }) => id));
  return [
    ...writes.flatMap((write) => {
      const problem = problemOf(write, calls[write.id], takesMore[write.id]);
      return problem === undefined ? [] : [`${write.id} ${problem}`];
    }),
    ...Object.keys({ ...calls, ...takesMore })
      .filter((id) => !ids.has(id))
      .map((id) => `${id} is no write of these contracts`),
  ];
};
