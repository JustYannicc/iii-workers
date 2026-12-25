// One call of a function against a stand-in for connect: the request it asked connect to send,
// and what it made of Drive's answer.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

export const served = functions.pipe(
  Layer.provide(
    settings.of({
      dueLimit: 1000,
      eventAccounts: [],
      eventAttempts: 5,
      maxChars: 100_000,
      pollSeconds: 60,
    })
  )
);

/** A Google user as Drive answers one. */
export const USER = {
  displayName: "Ada Lovelace",
  emailAddress: "ada@example.com",
  kind: "drive#user",
  me: true,
  permissionId: "0123",
};
export const ADA = { email: "ada@example.com", me: true, name: "Ada Lovelace" };

export interface Expected {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** Call `spec` with `input` while Drive answers `answer`; check the request, return the output. */
export const expectCall = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  answer: unknown,
  expected: Expected
): Promise<O> => {
  const { run, sent } = withConnect(
    served,
    { body: answer, status: 200 },
    { service: service.service }
  );
  const result = await run(call(spec, input));
  assert.ok(
    result._tag === "Success",
    `${spec.id} failed: ${result._tag === "Failure" ? String(result.failure) : ""}`
  );
  assert.equal(sent.length, 1, spec.id);
  const [request] = sent;
  assert.equal(request?.method, expected.method, spec.id);
  assert.equal(request?.path, expected.path, spec.id);
  if (expected.query !== undefined) {
    assert.deepEqual(request?.query ?? {}, expected.query, spec.id);
  }
  if ("body" in expected) {
    assert.deepEqual(request?.body, expected.body, spec.id);
  }
  return result.success;
};
