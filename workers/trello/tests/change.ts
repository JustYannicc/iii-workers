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
  otherwise,
  SESSION,
  standIn,
  there,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

/** What a run of the change came to: why it failed, if it did, and what was sent. */
interface Ran {
  readonly failure: string;
  readonly sent: readonly Sent[];
}

export interface Change {
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: (
    more?: Readonly<Record<string, Json>>
  ) => Promise<readonly string[]>;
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
  readonly elsewhere: () => Promise<Ran & { readonly said: string }>;
  /** The call approved, and the change itself refused with words of the service's own. */
  readonly refused: () => Promise<Refusal | undefined>;
  /** The call approved, then made again: its answer, and why the second did not run. */
  readonly approved: () => Promise<Ran & { readonly answer: Json }>;
  readonly line: () => Promise<string>;
  /** The line with this in place of every text, and the longest names and ids there are. */
  readonly longest: (text: string) => Promise<string>;
}

const reads = ({ method }: Sent) => method === "GET";
const toJson = Schema.decodeUnknownSync(Schema.Json);
const Reason = Schema.Struct({ reason: Schema.String });
const isReason = Schema.is(Reason);

/** A NeedsPersonApproval's reason, else the failure's name. */
const nameOf = (failure: { readonly _tag: string }) =>
  failure._tag === "NeedsPersonApproval" && isReason(failure)
    ? failure.reason
    : failure._tag;

/** What a person or somebody else writes as they like. */
const TEXTS = new Set([
  "author",
  "board_name",
  "card_name",
  "name",
  "name_now",
  "starts_with",
  "text",
  "to_board_name",
  "to_list_name",
  "workspace_name",
]);
const LONGEST = new Map<string, unknown>([
  // Connect takes names of up to 32 characters.
  ["account", "a".repeat(32)],
  ["board_id", "5abbe4b7ddc1b351ef961414"],
  ["card_id", "5abbe4b7ddc1b351ef961420"],
  ["email", "firstname.lastname-hohenstein@example.com"],
  ["taken_off", ["bentleycook", "adalovelace12"]],
  ["url", `https://example.com/${"a".repeat(600)}`],
  ["username", "maximilianehohenstein"],
  ["username_now", "bentleycook123456789"],
  ["usernames", ["gracehopper1906"]],
]);
const longest = <I extends object>(input: I, text: string): I => {
  const longer = Object.keys(input).flatMap((key) => {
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
  readonly input: I;
  /** What Trello has at a path the change reads, when it is not the usual. */
  readonly has?: (sent: Sent) => Json;
}): Change => {
  const { answers, contract, describe, expected, has = there, input } = spec;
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
      const worker = standIn((sent) => (reads(sent) ? ok(has(sent)) : answers));
      const result = await worker.run(call(contract, input, fromSession));
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const failure = nameOf(await failing(worker));
      return { answer: toJson(result.success), failure, sent: worker.sent };
    },
    denied: async () => {
      gate.clear();
      gate.decide("person_denies", SESSION, contract.id, input);
      const worker = standIn((sent) => ok(has(sent)));
      return { failure: nameOf(await failing(worker)), sent: worker.sent };
    },
    elsewhere: async () => {
      allow();
      const worker = standIn((sent) =>
        reads(sent) ? ok(otherwise(sent)) : answers
      );
      const failure = await failing(worker);
      assert.ok(failure instanceof Error);
      return {
        failure: nameOf(failure),
        said: `${failure.message} ${JSON.stringify(failure)}`,
        sent: worker.sent,
      };
    },
    expected,
    id: contract.id,
    toldOtherwise: async (more = {}) =>
      await toldOtherwise({
        calls: [input, { ...input, ...more }],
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
    longest: async (text) => {
      const result = await standIn(NOTHING).run(
        call(describe, { arguments: longest(input, text) })
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      return result.success.summary;
    },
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
          ? ok(has(sent))
          : { body: { error: "words of the service" }, status: 403 }
      );
      const failure = await failing(worker);
      assert.ok(!JSON.stringify(failure).includes("words of the service"));
      return refusedWith(failure);
    },
  };
};
