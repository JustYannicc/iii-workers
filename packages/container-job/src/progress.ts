import { Effect } from "effect";
import type { Context } from "effect";

interface Step {
  readonly ms: number;
  readonly note: string;
  readonly ok: boolean;
  readonly step: string;
}

export interface ProgressState {
  stage: string;
  /** When the current stage is expected to end, in epoch milliseconds. */
  expectedEnd: number | null;
  readonly steps: Step[];
  /** Called with each new stage; it must not fail. */
  readonly onStage: (stage: string) => Effect.Effect<void>;
}

export const newProgress = (
  onStage: (stage: string) => Effect.Effect<void> = () => Effect.void
): ProgressState => ({
  expectedEnd: null,
  onStage,
  stage: "starting",
  steps: [],
});

export const reporting = <R>(Progress: Context.Key<R, ProgressState>) => {
  /** Say what the job is doing now, and for how many seconds when that can be told. */
  const stage = (name: string, expectedSeconds?: number) =>
    Effect.gen(function* setStage() {
      const progress = yield* Progress;
      progress.stage = name;
      progress.expectedEnd =
        expectedSeconds === undefined
          ? null
          : Date.now() + expectedSeconds * 1000;
      yield* progress.onStage(name);
    });

  /**
   * Run one step and record it: its name, how long it took, and a note saying what it gave or why
   * it failed. The step's failure passes through, so the caller decides what to try next.
   */
  const step = <A, E extends { readonly message: string }, Env>(
    name: string,
    effect: Effect.Effect<A, E, Env>,
    note: (value: A) => string
  ): Effect.Effect<A, E, Env | R> =>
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

  return { stage, step };
};
