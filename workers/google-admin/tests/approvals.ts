// The worker behind stand-ins for connect and approval-gate: a call the person allowed, one they
// said no to, one nobody was asked about, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { served } from "../src/served.ts";

type Json = typeof Schema.Json.Type;

/** What Google has, by method and path; anything else is a 404. */
export type There = Readonly<Record<string, Json>>;

const CUSTOMER = "/admin/directory/v1/customers/my_customer";
const isGet = ({ method }: Sent) => method === "GET";

/** Google, with these answers; the printing functions read the customer's id first. */
export const having =
  (there: There) =>
  (sent: Sent): Answer => {
    const key = `${sent.method} ${sent.path}`;
    if (key in there) {
      return { body: there[key], status: 200 };
    }
    return isGet(sent) && sent.path === CUSTOMER
      ? { body: { id: "C01abc" }, status: 200 }
      : { body: { error: { message: `no ${key}` } }, status: 404 };
  };

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
const gate = new GateStandIn();
const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
const fromSession = { metadata: { __harness_session: SESSION } };

type Options = NonNullable<Parameters<typeof withConnect>[2]>;

/** Who is signed in, unless a test says otherwise. */
const ROOT = { identity: { id: "1", name: "root@example.com" } };

const worker = (google: (sent: Sent) => Answer, options: Options = {}) =>
  withConnect(Layer.mergeAll(served, serve(gate.consume)), google, {
    account: ROOT,
    caller: { worker: "harness" },
    ...options,
  });

interface Failed extends Error {
  readonly _tag: string;
}

const calling =
  (way: "alone" | "allowed" | "denied") =>
  async <I, O, E extends Failed>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    google: (sent: Sent) => Answer = having({}),
    options: Options = {}
  ) => {
    gate.clear();
    if (way === "allowed") {
      gate.allowShownWhole(contract, input, SESSION);
    }
    if (way === "denied") {
      gate.decide("person_denies", SESSION, contract.id, input);
    }
    const { run, sent } = worker(google, options);
    const result = await run(
      way === "alone"
        ? call(contract, input)
        : call(contract, input, fromSession)
    );
    return {
      changes: sent.filter((one) => !isGet(one)),
      failure: result._tag === "Failure" ? result.failure : undefined,
      sent,
      success: result._tag === "Success" ? result.success : undefined,
    };
  };

/** A call nobody was asked about. */
export const alone = calling("alone");
/** A call the person allowed exactly as it is. */
export const allowed = calling("allowed");
/** A call the person said no to. */
export const denied = calling("denied");

/**
 * A contract as a caller without its types sees it, such as an agent: whatever fields it names
 * arrive, where a typed call leaves out what the contract does not have.
 */
export const untyped = <I, O, E>({
  description,
  error,
  id,
  output,
}: Pick<FunctionSpec<I, O, E>, "description" | "error" | "id" | "output">) =>
  defineFunction({
    description,
    error,
    id,
    input: Schema.Record(Schema.String, Schema.Json),
    output,
  });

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
  const { run } = worker(having({}));
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};
