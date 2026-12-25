// approval-gate with receipts, standing in: only a person's allow of a call lets it run.
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { functions } from "./support.ts";

export const gate = new GateStandIn();
export const gated = serve(gate.consume);
export const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: SESSION } };
export const FROM_HARNESS = { caller: { worker: "harness" } };

/** The call, allowed by the person exactly as it is. */
export const once = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    gate.clear();
    gate.allow(contract, input, SESSION);
    return call(contract, input, fromSession);
  });

/** The worker with the gate, called by the agent harness, as a call the person allowed is. */
export const asking = (
  answer: Parameters<typeof withConnect>[1],
  accounts: Parameters<typeof functions>[0] = []
) =>
  withConnect(Layer.mergeAll(functions(accounts), gated), answer, {
    ...FROM_HARNESS,
  });
