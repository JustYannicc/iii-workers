// One change that asks the person first, as the tests put it through its paces: without the person's approval,
// approved for something else than the id names, refused by the service, and approved. The table in
// changes.ts holds one per function.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Answer, Refusal, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  fromSession,
  gate,
  NOTHING,
  ok,
  SESSION,
  standIn,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

/** What a run of the change came to: why it failed, if it did, and what was sent. */
interface Ran {
  readonly failure: string;
  readonly sent: readonly Sent[];
}

export interface Change {
  readonly id: string;
  readonly expected: {
    readonly answer: Json;
    /** What the person approving it reads. */
    readonly line: string;
    /** Every request, in order, as wentTo writes it. */
    readonly paths: readonly string[];
    /** The body of the change itself. */
    readonly body?: Json;
  };
  /** The call the person said no to. */
  readonly denied: () => Promise<Ran>;
  /** The call approved, while the id names something else than the person read. */
  readonly elsewhere: () => Promise<Ran>;
  /** The call approved, and the change itself refused with words of the service's own. */
  readonly refused: () => Promise<Refusal | undefined>;
  /** The call approved, then made again: its answer, and why the second did not run. */
  readonly approved: () => Promise<Ran & { readonly answer: Json }>;
  readonly line: () => Promise<string>;
}

const reads = ({ method }: Sent) => method === "GET";
const toJson = Schema.decodeUnknownSync(Schema.Json);
const toFields = (failure: { readonly _tag: string }) =>
  Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))({
    ...failure,
  });
const Reason = Schema.Struct({ reason: Schema.String });
const isReason = Schema.is(Reason);

/** A NeedsPersonApproval's reason, else the failure's name. */
const nameOf = (failure: { readonly _tag: string }) =>
  failure._tag === "NeedsPersonApproval" && isReason(failure)
    ? failure.reason
    : failure._tag;

/** What Todoist has at the path a request asks for. */
type There = (sent: Sent) => Json;
const at = (there: There, sent: Sent) => ok(there(sent));

/** The same thing at every path. */
export const always =
  (one: Json): There =>
  () =>
    one;

export const change = <I, O, E extends { readonly _tag: string }>(spec: {
  readonly answers: Answer;
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >;
  readonly expected: Change["expected"];
  /** What the service answers the check that the id names what the person read. */
  readonly found: There;
  readonly input: I;
  /** The same, when the id names something else. */
  readonly other: There;
}): Change => {
  const { answers, contract, describe, expected, found, input, other } = spec;
  const allow = () => {
    gate.clear();
    gate.allow(contract, input, SESSION);
  };
  const failing = async (worker: ReturnType<typeof standIn>) => {
    const result = await worker.run(call(contract, input, fromSession));
    assert.ok(result._tag === "Failure", `${contract.id} went through`);
    return result.failure;
  };
  return {
    approved: async () => {
      allow();
      const worker = standIn((sent) =>
        reads(sent) ? at(found, sent) : answers
      );
      const result = await worker.run(call(contract, input, fromSession));
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const failure = nameOf(await failing(worker));
      return { answer: toJson(result.success), failure, sent: worker.sent };
    },
    denied: async () => {
      gate.clear();
      gate.decide("person_denies", SESSION, contract.id, input);
      const worker = standIn((sent) => at(found, sent));
      return { failure: nameOf(await failing(worker)), sent: worker.sent };
    },
    elsewhere: async () => {
      allow();
      const worker = standIn((sent) =>
        reads(sent) ? at(other, sent) : answers
      );
      const failure = await failing(worker);
      // A failure ends up in traces: it holds which thing and why, never the person's words.
      assert.deepEqual(Object.keys(toFields(failure)).toSorted(), [
        "_tag",
        "id",
        "reason",
        "what",
      ]);
      return { failure: nameOf(failure), sent: worker.sent };
    },
    expected,
    id: contract.id,
    line: async () => {
      const result = await standIn(NOTHING).run(
        call(describe, { arguments: input })
      );
      assert.ok(result._tag === "Success");
      return result.success.summary;
    },
    refused: async () => {
      allow();
      const worker = standIn((sent) =>
        reads(sent)
          ? at(found, sent)
          : { body: { error: "words of the service" }, status: 403 }
      );
      const failure = await failing(worker);
      assert.ok(!JSON.stringify(failure).includes("words of the service"));
      return refusedWith(failure);
    },
  };
};
