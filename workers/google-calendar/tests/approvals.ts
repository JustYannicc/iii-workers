// The worker behind stand-ins for connect and approval-gate, for the functions that ask: a call
// the person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { functions, google } from "./harness.ts";

/** What Google has at a path; undefined for nothing there (404). */
export type Route = (sent: Sent) => typeof Schema.Json.Type | undefined;

interface Failed extends Error {
  readonly _tag: string;
}

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
const gate = new GateStandIn();
export const gated = serve(gate.consume);
const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
const fromSession = { metadata: { __harness_session: SESSION } };
export const FROM_HARNESS = { caller: { worker: "harness" } };

/** The call, allowed by the person exactly as it is. */
export const once = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    gate.clear();
    gate.allow(contract, input, SESSION);
    return call(contract, input, fromSession);
  });

const worker = (route: Route) =>
  withConnect(Layer.mergeAll(functions(), gated), google(route), FROM_HARNESS);

/** What was changed at Google, and why it failed, if it did. */
export const allowed = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  const { run, sent } = worker(route);
  const result = await run(once(contract, input));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
  };
};

/** The same for a call that asks nobody. */
export const runs = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  const { run, sent } = worker(route);
  const result = await run(call(contract, input));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
  };
};

/** The call the person said no to: why it failed, and all that was sent. */
export const denied = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  gate.clear();
  gate.decide("person_denies", SESSION, contract.id, input);
  const { run, sent } = worker(route);
  const result = await run(call(contract, input, fromSession));
  return {
    failure: result._tag === "Failure" ? result.failure : undefined,
    sent,
  };
};

/** What the person approving the call reads. */
export const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = worker(() => ({}));
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};
