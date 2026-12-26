// One change that asks the person first, as the tests put it through its paces: without the person's approval,
// approved for something else than the id names, refused by the service, and approved. The table in
// changes.ts holds one per function.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Answer, Refusal, Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise, asTheGateAsks } from "person-approval/testing";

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
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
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
  /** The line with this in place of every text, and the longest names and numbers there are. */
  readonly longest: (text: string) => Promise<string>;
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

/** What a person or somebody else writes as they like. */
const TEXTS = new Set([
  "content",
  "file_name",
  "name_now",
  "starts_with",
  "task_now",
  "when_now",
]);
const LONGEST = new Map<string, Json>([
  ["account", "a".repeat(32)],
  ["more_characters", 15_000],
  ["open_tasks", 12_345],
  ["sub_tasks", 12_345],
]);
const longest = <I extends object>(
  input: I,
  text: string,
  shownWhole: readonly string[]
): I => {
  const longer = Object.keys(input).flatMap((key) => {
    if (shownWhole.includes(key)) {
      return [];
    }
    if (key === "sub_projects") {
      return [[key, Array.from({ length: 300 }, () => text)] as const];
    }
    const value = TEXTS.has(key) ? text : LONGEST.get(key);
    return value === undefined ? [] : [[key, value] as const];
  });
  return { ...input, ...Object.fromEntries(longer) };
};

export const change = <
  I extends object,
  O,
  E extends { readonly _tag: string },
>(spec: {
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
  /** The texts that are never shortened: the contract refuses one the line has no room for. */
  readonly shownWhole?: readonly (keyof I & string)[];
}): Change => {
  const { answers, contract, describe, expected, found, input, other } = spec;
  const { shownWhole = [] } = spec;
  const allow = () => {
    gate.clear();
    gate.allow(contract, input, SESSION);
  };
  const lineOf = async (arguments_: I) => {
    const result = await standIn(NOTHING).run(
      call(describe, { arguments: arguments_ })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success.summary;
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
    toldOtherwise: async () =>
      await toldOtherwise({
        calls: [input],
        contract,
        describe,
        lines: async (calls) => {
          const asked = asTheGateAsks(describe);
          const result = await standIn(NOTHING).run(
            Effect.all(calls.map((each) => call(asked, { arguments: each })))
          );
          assert.ok(result._tag === "Success", JSON.stringify(result));
          return result.success.map(({ summary }) => summary);
        },
      }),
    line: async () => await lineOf(input),
    longest: async (text) => await lineOf(longest(input, text, shownWhole)),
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
