// The worker behind stand-ins for connect and approval-gate, for the functions that ask: a call the
// person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { DOCUMENT, edited, functions } from "./fixture.ts";

interface Author {
  readonly anonymous?: boolean;
  readonly displayName?: string;
  readonly me?: boolean;
}
const ADA: Author = { displayName: "Ada" };
const post = (id: string, content: string, author = ADA) => ({
  author,
  content,
  postId: id,
});

const WORDS = "x".repeat(250);

/** The document with a thread of every kind these functions act on. */
export const THERE = {
  ...DOCUMENT,
  comments: [
    {
      commentId: "c1",
      headPost: post("p1", "Is this right?"),
      replies: [
        post("p2", "Yes", { displayName: "Bo", me: true }),
        { ...post("p3", "Gone"), deleted: true },
        post("p4", "No", { anonymous: true }),
      ],
      status: "OPEN",
    },
    { commentId: "c2", headPost: post("p5", WORDS), status: "OPEN" },
  ],
  suggestions: [
    {
      headPost: post("p6", ""),
      replies: [post("p7", "Why?", { displayName: "Bo" })],
      status: "OPEN",
      suggestionId: "s1",
      summaryText: "Add: tomatoes",
    },
  ],
};

/** A document as Google answers it. */
type There = Readonly<Record<string, Schema.Json>>;
const thereOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

/** Google answering every read with this document, and every edit with these replies. */
const google =
  (there: There, replies: unknown[]) =>
  ({ method }: Sent): Answer =>
    method === "GET" ? { body: there, status: 200 } : edited(replies);

const SESSION = "s_1";
const gate = new GateStandIn();
const worker = (there: There, replies: unknown[]) =>
  withConnect(
    Layer.mergeAll(functions(), serve(gate.consume)),
    google(there, replies),
    { caller: { worker: "harness" } }
  );
const fromSession = { metadata: { __harness_session: SESSION } };

/** A contract as a caller without its types sees it: whatever fields it names arrive. */
export const untyped = ({ id }: { readonly id: string }) =>
  defineFunction({
    description: "As the engine passes it on.",
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

/** What was sent to change something, and how the call the person allowed, or refused, ended. */
export const asked = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  options: {
    readonly allowed?: boolean;
    readonly replies?: unknown[];
    readonly there?: Parameters<typeof thereOf>[0];
  } = {}
) => {
  gate.clear();
  if (options.allowed !== false) {
    gate.allowShownWhole(contract, input, SESSION);
  }
  const { run, sent } = worker(
    thereOf(options.there ?? THERE),
    options.replies ?? [{}]
  );
  const result = await run(call(contract, input, fromSession));
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
    sent,
  };
};

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** The lines the person would read for these calls. */
export const linesOf = async <I>(
  describe: Describe<I>,
  inputs: readonly I[]
): Promise<readonly string[]> => {
  const { run } = worker(thereOf(THERE), []);
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};
