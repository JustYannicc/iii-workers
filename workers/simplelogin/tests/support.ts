// What the test files share: the functions on a test worker with connect standing in and the
// small SimpleLogin behind it, approval-gate with receipts standing in for the person, and a
// check that a call succeeded.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { StandInOptions } from "connect/testing";
import { Layer, Result } from "effect";
import { serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { fakeSimpleLogin } from "./fake.ts";

/** A person's allow leaves a receipt for exactly the arguments of one call, as the gate keeps it. */
export const gate = new GateStandIn();

/** A call made from the test stands for the agent harness releasing a held call of session s_1. */
export const fromSession = { metadata: { __harness_session: "s_1" } };

export const standIn = (options: Pick<StandInOptions, "onEvent"> = {}) => {
  const fake = fakeSimpleLogin();
  return {
    ...withConnect(
      Layer.mergeAll(functions, serve(gate.consume)),
      fake.answer,
      {
        ...options,
        caller: { worker: "harness" },
        service: service.service,
      }
    ),
    fake,
  };
};

export const success = <A, E>(result: Result.Result<A, E>): A => {
  assert.ok(Result.isSuccess(result), JSON.stringify(result));
  return result.success;
};
