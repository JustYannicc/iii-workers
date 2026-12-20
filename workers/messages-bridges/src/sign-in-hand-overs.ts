// The browser sign-ins web-sessions holds for this worker, kept in iii's state by sign-in, so a
// worker that restarts mid-sign-in finds each one it left and lets go of it: cancelled at
// web-sessions, which closes its tab before it can send cookies to a login nobody holds any more,
// and that login stopped and ended by its id (sign-in.ts). The start time and ids only: which hand-over, which
// network, and the bridge's login process and cookies step, never a cookie or an answer.
import { Clock, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateList, stateSet, stateTake } from "iii-effect/state";

import type { Step } from "./bridges.ts";

const SCOPE = "messages-bridges-hand-overs";

/** One hand-over this worker started, and the bridge's step it hands cookies to. */
const Held = Schema.Struct({
  hand_over: Schema.String,
  kept_at: Schema.optionalKey(Schema.Int),
  login_id: Schema.String,
  network: Schema.String,
  sign_in: Schema.String,
  step_id: Schema.String,
  txn_id: Schema.optionalKey(Schema.String),
});
export type HeldHandOver = typeof Held.Type;

/** The cookies step a kept hand-over hands its cookies to, as the bridge answered it. */
export const stepOf = (held: HeldHandOver): Step =>
  held.txn_id === undefined
    ? { login_id: held.login_id, step_id: held.step_id, type: "cookies" }
    : {
        login_id: held.login_id,
        step_id: held.step_id,
        txn_id: held.txn_id,
        type: "cookies",
      };

const heldOf = (
  signIn: string,
  network: string,
  handOver: string,
  step: Step
): HeldHandOver => {
  const held = {
    hand_over: handOver,
    login_id: step.login_id,
    network,
    sign_in: signIn,
    step_id: step.step_id,
  };
  return step.txn_id === undefined ? held : { ...held, txn_id: step.txn_id };
};

/**
 * Keeps a hand-over by its sign-in. A write iii's state did not take is said: the sign-in goes on,
 * and only a restart in the middle of it would leave its tab open until web-sessions lets it go.
 */
export const keepHandOver = (
  signIn: string,
  network: string,
  handOver: string,
  step: Step
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      call(stateSet, {
        key: signIn,
        scope: SCOPE,
        value: { ...heldOf(signIn, network, handOver, step), kept_at: now },
      })
    ),
    Effect.asVoid,
    Effect.tapError(() =>
      Effect.logWarning(
        "A browser sign-in could not be kept in iii's state; a restart before it ends leaves its tab to web-sessions"
      )
    ),
    // Swallowed on purpose: said just above; the sign-in itself does not need the record.
    Effect.ignore
  );

/** Forgets a hand-over that is over. A forget iii's state did not take is tried again by the sweep. */
export const forgetHandOver = (signIn: string) =>
  call(stateTake, { key: signIn, scope: SCOPE }).pipe(
    Effect.asVoid,
    Effect.tapError(() =>
      Effect.logWarning(
        "A browser sign-in that ended could not be forgotten in iii's state; the sweep lets go of it again"
      )
    ),
    // Swallowed on purpose: said just above; letting go of a hand-over again does no harm.
    Effect.ignore
  );

/** Every hand-over kept, read whole: one that does not decode is left out. */
export const keptHandOvers = call(stateList, { scope: SCOPE }).pipe(
  Effect.map((all) =>
    all.flatMap((value) => {
      const decoded = Schema.decodeUnknownOption(Held)(value);
      return Option.isSome(decoded) ? [decoded.value] : [];
    })
  )
);
