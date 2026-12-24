// The worker behind stand-ins for connect and approval-gate, for the functions that ask: a call
// the person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { createAnyEvent, updateAnyEvent } from "../src/contracts.ts";
import { fingerprintOf } from "../src/fingerprint.ts";
import { service } from "../src/service.ts";
import { functions, google } from "./harness.ts";

/** What Google has at a path; undefined for nothing there (404). */
export type Route = (sent: Sent) => typeof Schema.Json.Type | undefined;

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

/** In a call's `version`: the one the event has at Google when the person approves. */
export const AS_IT_IS = "00000000000000000000000000000000";

const isVersioned = Schema.is(
  Schema.Struct({
    calendar_id: Schema.optionalKey(Schema.String),
    id: Schema.String,
    version: Schema.Literal(AS_IT_IS),
  })
);
const isEvent = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** The call with the version `events::get` would have answered just before. */
const versioned = <I>(input: I, route: Route): I => {
  if (!isVersioned(input)) {
    return input;
  }
  const event = route({
    account: "work",
    method: "GET",
    path: `/calendar/v3/calendars/${encodeURIComponent(input.calendar_id ?? "primary")}/events/${input.id}`,
    service: "google-calendar",
  });
  return isEvent(event) ? { ...input, version: fingerprintOf(event) } : input;
};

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

/** What runs only once the person was shown the whole call, since its line may only count the guests. */
const NEEDS_WHOLE: ReadonlySet<string> = new Set([
  createAnyEvent.id,
  updateAnyEvent.id,
]);

let key: KeyObject | undefined;
/** The gate signs its answers, and for the rest of the test the worker has the key to check them. */
const signingGate = () => {
  if (key === undefined) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
    const file = path.join(folder, "approval-receipt.pub");
    writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
    process.env.APPROVAL_RECEIPT_KEY_FILE = file;
    key = privateKey;
    onTestFinished(() => {
      Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
      key = undefined;
      rmSync(folder, { force: true, recursive: true });
    });
  }
  gate.signing = { key };
};

/** The call, allowed by the person exactly as it is, where they were shown as much as it needs. */
export const once = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    gate.clear();
    signingGate();
    if (NEEDS_WHOLE.has(contract.id)) {
      gate.allowShownWhole(contract, input, SESSION);
    } else {
      gate.allow(contract, input, SESSION);
    }
    return call(contract, input, fromSession);
  });

const worker = (route: Route) =>
  withConnect(Layer.mergeAll(functions(), gated), google(route), {
    ...FROM_HARNESS,
    // Holds each request, its headers too, to what the service declares.
    service: service.service,
  });

/** What was changed at Google, and why it failed, if it did. */
export const allowed = async <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  route: Route
) => {
  const { run, sent } = worker(route);
  const result = await run(once(contract, versioned(input, route)));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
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
  const { run, sent } = worker(route);
  const asked = versioned(input, route);
  gate.allow(contract, asked, SESSION);
  const result = await run(call(contract, asked, fromSession));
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

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
