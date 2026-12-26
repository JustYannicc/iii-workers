// The worker behind stand-ins for connect and approval-gate, for the functions that ask: a call
// the person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { asTheGateAsks } from "person-approval/testing";

import {
  FROM_HARNESS,
  fromSession,
  gate,
  gated,
  once,
  SESSION,
  signingGate,
} from "./gate.ts";
import { functions } from "./support.ts";

/** What Google has at a path; undefined for nothing there (404). */
export type Route = (sent: Sent) => typeof Schema.Json.Type | undefined;

const google =
  (route: Route) =>
  (sent: Sent): Answer => {
    const body = route(sent);
    return body === undefined
      ? {
          body: { error: { code: 404, message: "Not Found" } },
          status: 404,
        }
      : { body, status: 200 };
  };

/**
 * The contract as a caller without its types sees it, such as an agent: whatever fields it names
 * arrive, where a typed call leaves out what the contract does not have.
 */
export const untyped = <I, O, E>({
  description,
  error,
  id,
  output,
}: FunctionSpec<I, O, E>) =>
  defineFunction({
    description,
    error,
    id,
    input: Schema.Record(Schema.String, Schema.Json),
    output,
  });

interface Failed extends Error {
  readonly _tag: string;
}

const worker = (route: Route) =>
  withConnect(Layer.mergeAll(functions(), gated), google(route), {
    ...FROM_HARNESS,
  });

/** What was changed at Google, all that was sent, and why it failed, if it did. */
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
    sent,
  };
};

/** The same where the person allowed it on a card that need not have shown all of it. */
export const allowedUnseen = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  gate.clear();
  signingGate();
  gate.allow(contract, input, SESSION);
  const { run, sent } = worker(route);
  const result = await run(call(contract, input, fromSession));
  return {
    failure: result._tag === "Failure" ? result.failure : undefined,
    sent,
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
    sent,
  };
};

/** The call the person said no to: why it failed, and all that was sent. */
export const denied = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  gate.clear();
  signingGate();
  gate.decide("person_denies", SESSION, contract.id, input);
  const { run, sent } = worker(route);
  const result = await run(call(contract, input, fromSession));
  return {
    failure: result._tag === "Failure" ? result.failure : undefined,
    sent,
  };
};

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** What the person approving each of these calls reads, all from one worker. */
export const linesOf = async <I>(
  describe: Describe<I>,
  inputs: readonly I[]
) => {
  const { run } = worker(() => ({}));
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};

/** The same of calls as the gate sends them, whatever they hold. */
export const linesAsAsked = async (
  describe: { readonly id: string },
  calls: readonly (typeof Schema.Json.Type)[]
) => {
  const asked = asTheGateAsks(describe);
  const result = await worker(() => ({})).run(
    Effect.all(calls.map((each) => call(asked, { arguments: each })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
