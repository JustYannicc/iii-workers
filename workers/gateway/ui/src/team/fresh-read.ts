// A read for a panel that must never show a figure it did not just get. A failed, refused or late
// read clears the panel and keeps nothing from before; a read again (a refresh, Try again) shows
// nothing until its fresh answer; every read ends shown, unavailable or failed within 25 s.
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schedule from "effect/Schedule";
import { changes, consoleRuntime } from "iii-effect-ui";
import type { Source } from "iii-effect-ui";
import { call } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

/** How long a read may take before its panel says it failed. */
export const READ_TIMEOUT_MS = 25_000;

type FailureReason =
  | "busy"
  | "timeout"
  | { readonly maxAdded: number }
  | undefined;

export type Panel<A> =
  | { readonly kind: "reading" }
  | { readonly kind: "shown"; readonly value: A }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "failed";
      readonly timedOut: boolean;
      readonly busy?: true;
      readonly maxAdded?: number;
    };

/** What a panel shows for a read's state: only a settled success carries a value. */
export const panelOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  unavailable: (failure: E) => boolean,
  reason?: (failure: E) => FailureReason
): Panel<A> => {
  if (result.waiting || AsyncResult.isInitial(result)) {
    return { kind: "reading" };
  }
  if (AsyncResult.isSuccess(result)) {
    return { kind: "shown", value: result.value };
  }
  const failure = AsyncResult.error(result);
  if (failure._tag === "Some" && unavailable(failure.value)) {
    return { kind: "unavailable" };
  }
  const retry = failure._tag === "Some" ? reason?.(failure.value) : undefined;
  return {
    kind: "failed",
    ...(retry === "busy" && { busy: true }),
    ...(retry !== undefined &&
      retry !== "busy" &&
      retry !== "timeout" &&
      retry),
    timedOut:
      retry === "timeout" ||
      (failure._tag === "Some" && Cause.isTimeoutError(failure.value)),
  };
};

/**
 * `contract` read with `input`, again whenever one of `refreshOn` runs (or the person comes back
 * to the tab) and whenever `retry` is set. `unavailable` picks the failure that means there is
 * nothing to show here at all. Manual reads skip tab returns. A reason can distinguish a busy
 * source from a read that took too long, without passing through its error text.
 */
export const freshRead = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  unavailable: (failure: E | CallFailed | Cause.TimeoutError) => boolean,
  refreshOn: readonly Source[] | "manual" = [],
  reason?: (failure: E | CallFailed | Cause.TimeoutError) => FailureReason,
  legacyInput?: I
) => {
  const changed =
    refreshOn === "manual"
      ? null
      : consoleRuntime.atom(changes(refreshOn, { paced: false }));
  const read = (value: I) =>
    call(contract, value, { timeout: READ_TIMEOUT_MS });
  const request =
    legacyInput === undefined
      ? read(input)
      : read(input).pipe(
          Effect.catchIf(
            (failure) =>
              failure instanceof CallFailed && failure.code === "invalid_input",
            () => read(legacyInput)
          )
        );
  const result = consoleRuntime.atom((get) => {
    if (changed) {
      get(changed);
    }
    return request.pipe(
      Effect.retry({
        while: (failure) => reason?.(failure) === "busy",
        times: 1,
        schedule: Schedule.spaced("10 seconds"),
      }),
      Effect.timeout(Duration.millis(READ_TIMEOUT_MS))
    );
  });
  const panel = Atom.make((get) => panelOf(get(result), unavailable, reason));
  const retry = Atom.fnSync<undefined>()((_input, get) => {
    get.refresh(result);
  });
  return { panel, retry };
};
