// A lost answer: the store applies a call, then the caller sees it fail as a timeout, as when the
// connection drops after the write. `loseFirst` does that once, to the first call a test picks.
import { Effect, Predicate } from "effect";
import { constUndefined } from "effect/Function";
import { CallFailed } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";

/** One call the worker sent, with the fields a test picks a write by. */
export interface Sent {
  readonly functionId: string;
  readonly key: string;
  readonly payload: unknown;
}

/** A field of a call's payload or of a stored record. */
export const field = (value: unknown, name: string): unknown =>
  Predicate.hasProperty(value, name) ? value[name] : undefined;

/** A set-if-absent of `key`, optionally only of a value `value` accepts. */
export const creating =
  (
    key: (key: string) => boolean,
    value: (value: unknown) => boolean = () => true
  ) =>
  (sent: Sent) =>
    sent.functionId === "state::compare-and-set" &&
    field(sent.payload, "expected") === undefined &&
    key(sent.key) &&
    value(field(sent.payload, "value"));

/** A compare-and-set of `key` against a stored record, optionally only of a value `value` accepts. */
export const swapping =
  (
    key: (key: string) => boolean,
    value: (value: unknown) => boolean = () => true
  ) =>
  (sent: Sent) =>
    sent.functionId === "state::compare-and-set" &&
    field(sent.payload, "expected") !== undefined &&
    key(sent.key) &&
    value(field(sent.payload, "value"));

/** A delete of `key`. */
export const deleting = (key: (key: string) => boolean) => (sent: Sent) =>
  sent.functionId === "state::delete" && key(sent.key);

/** What `loseFirst` saw. */
export interface Loss {
  readonly intercept: NonNullable<TestLayerOptions["intercept"]>;
  /** Whether the answer was lost: the test reached the write it meant. */
  readonly lost: () => boolean;
  /** The answers of every matching call, the lost one first: the retries' answers follow it. */
  readonly answers: unknown[];
  /** The payloads of every matching call, in the same order. */
  readonly sent: unknown[];
}

/**
 * Apply the first call `matches` picks, then fail it with `TIMEOUT`; every other call goes
 * through. `answer` serves calls the in-memory state worker does not know (the flush accessor).
 */
export const loseFirst = (
  matches: (sent: Sent) => boolean,
  answer: (sent: Sent) => unknown = constUndefined
): Loss => {
  const seen = { lost: false };
  const answers: unknown[] = [];
  const payloads: unknown[] = [];
  return {
    answers,
    intercept: (made, proceed) =>
      Effect.gen(function* loseAnswer() {
        const sent = {
          functionId: made.functionId,
          key: String(field(made.payload, "key")),
          payload: made.payload,
        };
        const served = answer(sent);
        const result = served === undefined ? yield* proceed : served;
        if (!matches(sent)) {
          return result;
        }
        answers.push(result);
        payloads.push(made.payload);
        if (seen.lost) {
          return result;
        }
        seen.lost = true;
        return yield* new CallFailed({
          code: "TIMEOUT",
          functionId: made.functionId,
          message: "the answer was lost after the store applied the call",
        });
      }),
    lost: () => seen.lost,
    sent: payloads,
  };
};
