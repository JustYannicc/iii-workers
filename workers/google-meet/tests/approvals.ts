// The worker behind stand-ins for connect and approval-gate, for the functions that ask: a call
// the person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

/** What Google has at a path; undefined for nothing there (404). */
export type Route = (sent: Sent) => typeof Schema.Json.Type | undefined;

/** Google's answer: 200 with the body, or 404 as Google words it for a route not given. */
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

const served = functions.pipe(
  Layer.provide(settings.of({ entryTextLimit: 5000 }))
);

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

/** The worker, and what it logs of its calls: an event may come after the call's answer. */
const worker = (route: Route) => {
  const events: WideEvent[] = [];
  const { run, sent } = withConnect(
    Layer.mergeAll(served, gated),
    google(route),
    {
      ...FROM_HARNESS,
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  return { events, run, sent };
};

/** What was changed at Google, and why it failed, if it did. */
export const allowed = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  const { events, run, sent } = worker(route);
  const result = await run(once(contract, input));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    events,
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
    sent,
  };
};

/** The same for a call that asks nobody. */
export const runs = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  const { events, run, sent } = worker(route);
  const result = await run(call(contract, input));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    events,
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

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
