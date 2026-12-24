// One function, one request: what it asks connect to send, and what it makes of Google's answer.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { allowed, having, untyped } from "../approvals.ts";
import type { There } from "../approvals.ts";

type Json = typeof Schema.Json.Type;
interface Failed extends Error {
  readonly _tag: string;
}

/** A contract, as `google-admin/contracts` exports it, whatever its input. */
export type Contract = Pick<
  FunctionSpec<never, unknown, Failed>,
  | "approvalDescribe"
  | "description"
  | "error"
  | "id"
  | "output"
  | "returnsCredential"
>;
export type Input = Readonly<Record<string, Json>>;

export interface Case {
  readonly contract: Contract;
  readonly input: Input;
  /** Google's answer, in its documented shape; an empty answer unless given. */
  readonly answer?: There[string];
  /** The request it must send (query and body compared only when given). */
  readonly sent: {
    readonly method: string;
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
  };
  /** What Google has where the worker looks before it changes something. */
  readonly there?: There;
  /** What the function must answer; { done: true } for an empty answer unless given. */
  readonly output?: unknown;
}

/** Google as a case has it: where the worker looks, and what the change answers. */
export const googleOf = ({ answer, sent, there }: Case) =>
  having({ [`${sent.method} ${sent.path}`]: answer ?? null, ...there });

/** The call, approved by the person where it asks, against Google as the case has it. */
export const check = async (each: Case) => {
  const { failure, sent, success } = await allowed(
    untyped(each.contract),
    each.input,
    googleOf(each)
  );
  const label = each.contract.id;
  assert.equal(failure, undefined, `${label}: ${JSON.stringify(failure)}`);
  const last = sent.at(-1);
  assert.equal(last?.method, each.sent.method, label);
  assert.equal(last?.path, each.sent.path, label);
  if (each.sent.query !== undefined) {
    assert.deepEqual(last?.query ?? {}, each.sent.query, label);
  }
  if (each.sent.body !== undefined) {
    assert.deepEqual(last?.body, each.sent.body, label);
  }
  assert.deepEqual(success, each.output ?? { done: true }, label);
};
