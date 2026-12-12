import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Option, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  approvalOf,
  NeedsPersonApproval,
  requirePersonApproval,
} from "../src/index.ts";
import type { Approval, PersonApproved } from "../src/index.ts";
import { GateStandIn } from "../src/testing.ts";

// A field whose wire form differs from its decoded form, so the proof's arguments show which.
const transfer = defineFunction({
  description: "Pays someone.",
  error: NeedsPersonApproval,
  id: "bank::transfer",
  input: Schema.Struct({ amount: Schema.FiniteFromString, to: Schema.String }),
  onBehalf: "spends",
  output: Schema.Struct({ sent: Schema.Boolean }),
});

// The same check through a bare `{ id }`, as a worker that names only the id passes it.
const message = defineFunction({
  description: "Sends a message.",
  error: NeedsPersonApproval,
  id: "chat::send",
  input: Schema.Struct({ text: Schema.String, to: Schema.String }),
  onBehalf: "sends",
  output: Schema.Struct({ sent: Schema.Boolean }),
});

const proofs: PersonApproved<typeof transfer>[] = [];
const bare: Approval[] = [];
const sent: string[] = [];

const transferLive = implement(transfer, () =>
  Effect.gen(function* pay() {
    proofs.push(yield* requirePersonApproval(transfer));
    return { sent: true };
  })
);
const messageLive = implement(message, (input) =>
  Effect.gen(function* send() {
    bare.push(yield* requirePersonApproval({ id: message.id }));
    sent.push(input.text);
    return { sent: true };
  })
);

const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };
const ada = { amount: 12.5, to: "ada" };

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        serve(transferLive, messageLive, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );

const fresh = () => {
  gate.clear();
  proofs.length = 0;
  bare.length = 0;
  sent.length = 0;
};

await test("a person's approval comes back as a proof of exactly that call", async () => {
  fresh();
  gate.allow(transfer, ada, "s_1");
  const result = await run(call(transfer, ada, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [proof] = proofs;
  assert.ok(proof !== undefined);
  assert.deepEqual(proof.contract, { id: transfer.id, onBehalf: "spends" });
  // Decoded by the contract: the number, not the string the gate held.
  assert.deepEqual(proof.arguments, ada);
  assert.equal(proof.decidedAt, 1_700_000_000_000);
  assert.ok(Object.isFrozen(proof) && Object.isFrozen(proof.arguments));
  const read = approvalOf(proof);
  assert.ok(Option.isSome(read));
  assert.deepEqual(read.value, {
    arguments: ada,
    contract: { id: transfer.id, onBehalf: "spends" },
    decidedAt: 1_700_000_000_000,
  });
});

await test("through a bare id, the proof holds the arguments as the gate saw them", async () => {
  fresh();
  const hello = { text: "hello", to: "ada" };
  gate.allow(message, hello, "s_1");
  const result = await run(call(message, hello, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [proof] = bare;
  assert.ok(proof !== undefined);
  const read = approvalOf(proof);
  assert.ok(Option.isSome(read));
  // The engine's `_caller_worker_id` is left out, as the gate leaves it out.
  assert.deepEqual(read.value.arguments, hello);
  assert.deepEqual(read.value.contract, {
    id: message.id,
    onBehalf: undefined,
  });
  assert.deepEqual(sent, ["hello"]);
});

await test("a forged proof and a copy of a real one prove nothing", async () => {
  fresh();
  gate.allow(transfer, ada, "s_1");
  const result = await run(call(transfer, ada, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [proof] = proofs;
  assert.ok(proof !== undefined);
  const forged: Approval = {
    arguments: ada,
    contract: { id: transfer.id, onBehalf: "spends" },
    decidedAt: 1_700_000_000_000,
  };
  assert.ok(Option.isNone(approvalOf(forged)));
  assert.ok(Option.isNone(approvalOf({ ...proof })));
  assert.ok(Option.isNone(approvalOf(structuredClone(proof))));
  assert.ok(Option.isSome(approvalOf(proof)));
});

await test("a person who says no: the call is refused as not allowed, and nothing is done", async () => {
  fresh();
  const hello = { text: "hello", to: "ada" };
  gate.decide("person_denies", "s_1", message.id, hello);
  const result = await run(call(message, hello, fromSession));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      result.failure.reason === "not_allowed",
    JSON.stringify(result)
  );
  assert.equal(gate.size, 0);
  assert.deepEqual(sent, []);
  assert.deepEqual(bare, []);
});
