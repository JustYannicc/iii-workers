// One function, one request: what it asks connect to send, and what it makes of Google's answer.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";

import { served } from "../../src/served.ts";

export interface Case {
  /** The contract, as `google-admin/contracts` exports it. */
  readonly contract: {
    readonly id: string;
    readonly returnsCredential?: string | undefined;
  };
  readonly input: object;
  /** Google's answer, in its documented shape; an empty answer unless given. */
  readonly answer?: unknown;
  /** The request it must send (query and body compared only when given). */
  readonly sent: {
    readonly method: string;
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
  };
  /** What the function must answer; { done: true } for an empty answer unless given. */
  readonly output?: unknown;
}

const CUSTOMER = "/admin/directory/v1/customers/my_customer";

export const check = async (each: Case) => {
  const { run, sent } = withConnect(served, (request) =>
    // The printing functions read the customer's id first.
    request.path === CUSTOMER && each.sent.path !== CUSTOMER
      ? { body: { id: "C01abc" }, status: 200 }
      : { body: each.answer ?? null, status: 200 }
  );
  const result = await run(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each case pairs a contract with its own input, which the table's type cannot say
    call(each.contract as never, each.input as never)
  );
  const label = each.contract.id;
  assert.ok(
    result._tag === "Success",
    `${label}: ${JSON.stringify(result._tag === "Failure" ? result.failure : null)}`
  );
  const last = sent.at(-1);
  assert.equal(last?.method, each.sent.method, label);
  assert.equal(last?.path, each.sent.path, label);
  if (each.sent.query !== undefined) {
    assert.deepEqual(last?.query ?? {}, each.sent.query, label);
  }
  if (each.sent.body !== undefined) {
    assert.deepEqual(last?.body, each.sent.body, label);
  }
  assert.deepEqual(result.success, each.output ?? { done: true }, label);
};
