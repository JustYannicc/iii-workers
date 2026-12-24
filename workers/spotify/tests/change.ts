// One change that asks the person first, as the tests put it through its paces: without the person's approval,
// approved for something else than the id names, refused by the service, and approved. The table in
// changes.ts holds them.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import type { Answer, Refusal, Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { playlistAnswer } from "./fixtures.ts";

type Json = typeof Schema.Json.Type;

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
export const gate = new GateStandIn();

/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };
export const SESSION = "s_1";

const ok = (body: Json): Answer => ({ body, status: 200 });
/** What Spotify answers a change with. */
const NOTHING = ok(null);
/** A playlist as Spotify answers it, and the same id naming another. */
const there = playlistAnswer("37i9dQZF1DXcBWIGoYBM5M");

/** The person approves exactly this call, and the agent harness makes it. */
export const approvedCall = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => {
  gate.allow(contract, input, SESSION);
  return call(contract, input, fromSession);
};

export const standIn = (answer: Answer | ((sent: Sent) => Answer)) =>
  withConnect(Layer.mergeAll(functions, serve(gate.consume)), answer, {
    caller: { worker: "harness" },
    service: service.service,
  });

/** What a run of the change came to: why it failed, if it did, and what was sent. */
interface Ran {
  readonly failure: string;
  readonly sent: readonly Sent[];
}

export interface Change {
  readonly name: string;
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

export const change = <I, O, E extends { readonly _tag: string }>(spec: {
  /** What Spotify says of the playlist's access before the change, and after it. */
  readonly after: Record<string, boolean>;
  readonly before: Record<string, boolean>;
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >;
  readonly expected: Change["expected"];
  readonly input: I;
  readonly name: string;
}): Change => {
  const { after, before, contract, describe, expected, input, name } = spec;
  const named = { ...there, name: "Pitbull" };
  /** Spotify before the change, and once it is sent. */
  const spotify = () => {
    let changed = false;
    return (sent: Sent) => {
      changed ||= !reads(sent);
      return reads(sent)
        ? ok({ ...named, ...(changed ? after : before) })
        : NOTHING;
    };
  };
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
      const worker = standIn(spotify());
      const result = await worker.run(call(contract, input, fromSession));
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const failure = nameOf(await failing(worker));
      return { answer: toJson(result.success), failure, sent: worker.sent };
    },
    denied: async () => {
      gate.clear();
      gate.decide("person_denies", SESSION, contract.id, input);
      const worker = standIn(spotify());
      return { failure: nameOf(await failing(worker)), sent: worker.sent };
    },
    elsewhere: async () => {
      allow();
      const worker = standIn((sent) =>
        reads(sent) ? ok({ ...there, ...before }) : NOTHING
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
    name,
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
          ? ok({ ...named, ...before })
          : { body: { error: "words of the service" }, status: 403 }
      );
      const failure = await failing(worker);
      assert.ok(!JSON.stringify(failure).includes("words of the service"));
      return refusedWith(failure);
    },
  };
};
