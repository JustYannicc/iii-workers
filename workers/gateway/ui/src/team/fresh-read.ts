// A read for a panel that must never show a figure it did not just get. A failed, refused or late
// read clears the panel and keeps nothing from before; a read again (a refresh, Try again) shows
// nothing until its fresh answer; every read ends shown, unavailable or failed within 25 s.
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { changes, consoleRuntime } from "iii-effect-ui";
import type { Source } from "iii-effect-ui";
import { call, reconnects } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

/** How long a read may take before its panel says it failed. */
export const READ_TIMEOUT_MS = 25_000;

/** How long after a failed read it is made again: twice as long each time, up to the most. */
export const RECOVERY_MS = 10_000;
export const RECOVERY_MOST_MS = 300_000;
/** A connection that lasted this long is back. While the pool is away the console drops each new one. */
export const SETTLED_MS = 2000;

/** How often the tab's connection came back: a replaced pool answers on a new one. */
const returned = consoleRuntime.atom(
  reconnects.pipe(
    Stream.debounce(SETTLED_MS),
    Stream.zipWithIndex,
    Stream.map(([, index]) => index + 1)
  )
);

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

/** A panel, and where its reads stand on the tab's connection. */
interface Followed<A> {
  readonly panel: Panel<A>;
  /** Which of the tab's connections it was, counted by `returned`. */
  readonly connection: number;
  /** The last connection a read was answered on. */
  readonly answered: number;
  /** How many reads in a row failed on this one. */
  readonly missed: number;
}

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
 *
 * Every read is made again when the tab's connection comes back. The pool may still be starting
 * then, so a failed one is repeated until the first answer while the panel is on the page, less and less often. A refusal of what
 * was asked is an answer. Without a reconnect nothing repeats: some reads are costly to answer.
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
    get(returned);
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
  // Kept in the atom's own value: one that nothing subscribes to is dropped within a second.
  const followed = Atom.make((get): Followed<O> => {
    const before = Option.getOrUndefined(get.self<Followed<O>>());
    const panel = panelOf(get(result), unavailable, reason);
    const connection = AsyncResult.getOrElse(get(returned), () => 0);
    const { answered, missed } =
      before?.connection === connection
        ? before
        : { answered: before?.answered ?? connection, missed: 0 };
    // Only a read that has just ended says something about this connection.
    if (before?.panel.kind !== "reading" || panel.kind === "reading") {
      return { answered, connection, missed, panel };
    }
    if (panel.kind !== "failed" || panel.maxAdded !== undefined) {
      return { answered: connection, connection, missed: 0, panel };
    }
    if (answered !== connection) {
      const timer = setTimeout(
        () => {
          get.refresh(result);
        },
        Math.min(RECOVERY_MS * 2 ** missed, RECOVERY_MOST_MS)
      );
      get.addFinalizer(() => {
        clearTimeout(timer);
      });
    }
    return { answered, connection, missed: missed + 1, panel };
  });
  const panel = Atom.make((get) => get(followed).panel);
  const retry = Atom.fnSync<undefined>()((_input, get) => {
    get.refresh(result);
  });
  return { panel, retry };
};
