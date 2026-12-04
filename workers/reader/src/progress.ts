// What one read has done so far: the steps it tried, what it is doing now, how long that may
// take. A read that outlives the call that started it is followed through this.
import { Context, Effect } from "effect";

import type { Kind, Step } from "./contracts.ts";

export interface ProgressState {
  stage: string;
  kind: Kind | null;
  /** When the current stage is expected to end, in epoch milliseconds. */
  expectedEnd: number | null;
  readonly steps: Step[];
}

export const newProgress = (kind: Kind | null): ProgressState => ({
  expectedEnd: null,
  kind,
  stage: "starting",
  steps: [],
});

/** The progress of the read this fiber belongs to. */
export class Progress extends Context.Service<Progress, ProgressState>()(
  "signalbox-reader/Progress"
) {}

/** Say what the read is doing now, and for how many seconds when that can be told. */
export const stage = (name: string, expectedSeconds?: number) =>
  Effect.gen(function* setStage() {
    const progress = yield* Progress;
    progress.stage = name;
    progress.expectedEnd =
      expectedSeconds === undefined
        ? null
        : Date.now() + expectedSeconds * 1000;
  });

export const setKind = (kind: Kind) =>
  Effect.gen(function* setProgressKind() {
    const progress = yield* Progress;
    progress.kind = kind;
  });

/**
 * Run one step and record it: its name, how long it took, and a note saying what it gave or why
 * it failed. The step's failure passes through, so the caller decides what to try next.
 */
export const step = <A, E extends { readonly message: string }, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
  note: (value: A) => string
): Effect.Effect<A, E, R | Progress> =>
  Effect.gen(function* recordStep() {
    const progress = yield* Progress;
    const started = Date.now();
    const record = (ok: boolean, says: string) => {
      progress.steps.push({
        ms: Date.now() - started,
        note: says.slice(0, 400),
        ok,
        step: name,
      });
    };
    return yield* effect.pipe(
      Effect.tap((value) =>
        Effect.sync(() => {
          record(true, note(value));
        })
      ),
      Effect.tapError((trouble) =>
        Effect.sync(() => {
          record(false, trouble.message);
        })
      ),
      Effect.withSpan(name)
    );
  });
