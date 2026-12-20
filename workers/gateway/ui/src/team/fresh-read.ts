// A read for a panel that must never show a figure it did not just get. A failed, refused or late
// read clears the panel and keeps nothing from before; a read again (a refresh, Try again) shows
// nothing until its fresh answer; every read ends shown, unavailable or failed within 25 s.
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { changes, consoleRuntime } from "iii-effect-ui";
import type { Source } from "iii-effect-ui";
import { call } from "iii-effect/client";
import type { CallFailed, FunctionSpec } from "iii-effect/contract";

/** How long a read may take before its panel says it failed. */
export const READ_TIMEOUT_MS = 25_000;

export type Panel<A> =
  | { readonly kind: "reading" }
  | { readonly kind: "shown"; readonly value: A }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed"; readonly timedOut: boolean };

/** What a panel shows for a read's state: only a settled success carries a value. */
export const panelOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  unavailable: (failure: E) => boolean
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
  return {
    kind: "failed",
    timedOut: failure._tag === "Some" && Cause.isTimeoutError(failure.value),
  };
};

/**
 * `contract` read with `input`, again whenever one of `refreshOn` runs (or the person comes back
 * to the tab) and whenever `retry` is set. `unavailable` picks the failure that means there is
 * nothing to show here at all, which hides the panel instead of failing it.
 */
export const freshRead = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  unavailable: (failure: E | CallFailed | Cause.TimeoutError) => boolean,
  refreshOn: readonly Source[] = []
) => {
  const changed = consoleRuntime.atom(changes(refreshOn));
  const result = consoleRuntime.atom((get) => {
    get(changed);
    return call(contract, input, { timeout: READ_TIMEOUT_MS }).pipe(
      Effect.timeout(Duration.millis(READ_TIMEOUT_MS))
    );
  });
  const panel = Atom.make((get) => panelOf(get(result), unavailable));
  const retry = Atom.fnSync<undefined>()((_input, get) => {
    get.refresh(result);
  });
  return { panel, retry };
};
