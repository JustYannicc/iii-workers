import { Effect, Exit } from "effect";

// A write this owner cannot resolve: admission or the retry's first
// settlement may have committed, or a settlement failed or never returned.
// Each is named only by its phase, never by a ticket, caller or count.
export type Unresolved =
  | "admission_unknown"
  | "admission_deadline"
  | "retry_unknown"
  | "retry_deadline"
  | "settlement_failed"
  | "settlement_deadline";

// How long a possibly-writing phase may run before its owner stops.
export const unresolvedDeadlineMs = 15_000;

export type Fault = (phase: Unresolved) => Effect.Effect<void>;

// One possibly-writing phase. Its deadline reads only its own state.
export interface Phase {
  started: boolean;
  done: boolean;
}
export const phase = (): Phase => ({ started: false, done: false });

/**
 * Start a phase's deadline once. The timer runs in a fiber of its own, so
 * uninterruptible work it watches cannot hold it back.
 */
export const arm = (fault: Fault, state: Phase, label: Unresolved) =>
  Effect.suspend(() => {
    if (state.started) {
      return Effect.void;
    }
    state.started = true;
    return Effect.forkDetach(
      Effect.sleep(unresolvedDeadlineMs).pipe(
        Effect.andThen(
          Effect.suspend(() => (state.done ? Effect.void : fault(label)))
        )
      )
    ).pipe(Effect.asVoid);
  });

/**
 * End a phase however it exits. Any failure, a defect included, faults the
 * owner when `unknown()` says its write may have committed.
 */
export const close =
  (fault: Fault, state: Phase, label: Unresolved, unknown: () => boolean) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          state.done = true;
          return Exit.isFailure(exit) && unknown() ? fault(label) : Effect.void;
        })
      )
    );

// A write that is possibly committed from its start.
export const watched = <A, E, R>(
  fault: Fault,
  late: Unresolved,
  failed: Unresolved,
  effect: Effect.Effect<A, E, R>
) => {
  const state = phase();
  return arm(fault, state, late).pipe(
    Effect.andThen(effect),
    close(fault, state, failed, () => true)
  );
};
