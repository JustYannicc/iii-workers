// approval-gate standing in, for the functions that ask: a call the person allowed, one they said
// no to, one made outside any session, and the line they read.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { answering, ok } from "./harness.ts";

export type Has = (sent: Sent) => Answer;
export type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

const SESSION = "s_1";
export const fromSession = { metadata: { __harness_session: SESSION } };
const gate = new GateStandIn();
/** The worker as the harness calls it, with the gate beside it. */
export const gated = { caller: "harness", others: serve(gate.consume) };

/** The call, allowed by the person exactly as it is. */
export const once = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    gate.clear();
    gate.allow(contract, input, SESSION);
    return call(contract, input, fromSession);
  });

const Named = Schema.Struct({
  _tag: Schema.String,
  reason: Schema.optionalKey(Schema.Unknown),
});
const REASONED = new Set(["NeedsPersonApproval", "NotWhatWasApproved"]);

/** Why it failed: the reason of a call not approved or read otherwise, else the failure's name. */
const nameOf = ({ _tag, reason }: typeof Named.Type) =>
  REASONED.has(_tag) ? String(reason) : _tag;

const failureOf = Schema.decodeUnknownSync(Named);

const isRead = ({ method }: Sent) => method === "GET";

const ran = async <O, E>(made: Effect.Effect<O, E, IIIWorker>, has: Has) => {
  const { run, sent } = answering(has, gated);
  const result = await run(made);
  return {
    answer: result._tag === "Success" ? result.success : undefined,
    changes: sent.filter((one) => !isRead(one)),
    failure:
      result._tag === "Failure" ? nameOf(failureOf(result.failure)) : undefined,
    said: result._tag === "Failure" ? JSON.stringify(result.failure) : "",
    paths: sent.map(wentTo),
    /** Whether each request takes a redirect as the answer. */
    stays: sent.every(({ redirects }) => redirects === "none"),
  };
};

export const allowed = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  has: Has
) => await ran(once(contract, input), has);

/** The key an engine's gate signs with; its public half is what a deployment gives the worker. */
const key = generateKeyPairSync("ed25519");
export const PUBLIC_KEY = key.publicKey
  .export({ format: "pem", type: "spki" })
  .toString();

/** Allowed by a person who was shown the call whole, or only what fits the gate's card. */
export const allowedSigned = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  has: Has,
  isShownWhole: boolean
) => {
  gate.clear();
  gate.signing = { key: key.privateKey };
  if (isShownWhole) {
    gate.allowShownWhole(contract, input, SESSION);
  } else {
    gate.allow(contract, input, SESSION);
  }
  return await ran(call(contract, input, fromSession), has);
};

export const denied = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  has: Has
) => {
  gate.clear();
  gate.decide("person_denies", SESSION, contract.id, input);
  return await ran(call(contract, input, fromSession), has);
};

/** Allowed in a session, and made outside it. */
export const unasked = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  has: Has
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  return await ran(call(contract, input), has);
};

/** What the person approving each of these calls reads. */
export const linesOf = async <I>(
  describe: Describe<I>,
  inputs: readonly I[]
) => {
  const { run } = answering(() => ok({}), gated);
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};

/** The contract as an agent sees it: whatever fields it names arrive. */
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

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};

/** The lines of inputs of any shape, without those the contract refuses before there is a line. */
export const linesOfAny = async <I>(
  describe: Describe<I>,
  inputs: readonly (typeof Schema.Json.Type)[]
) => {
  const { run } = answering(() => ok({}), gated);
  const result = await run(
    Effect.all(
      inputs.map((input) =>
        call(untyped(describe), { arguments: input }).pipe(
          Effect.map(({ summary }) => [summary]),
          Effect.orElseSucceed((): string[] => [])
        )
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.flat();
};

/** The same for a call an agent made with whatever fields. */
export const lineOfUntyped = async <I>(
  describe: Describe<I>,
  input: Readonly<Record<string, string>>
) => {
  const { run } = answering(() => ok({}), gated);
  const result = await run(call(untyped(describe), { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};
