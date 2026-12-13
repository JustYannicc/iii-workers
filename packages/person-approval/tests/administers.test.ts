// A write marked `onBehalf: "administers"` is never approved through an agent: requirePersonApproval
// refuses it before it asks the gate, whatever receipt the gate holds, and spends none.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { NeedsPersonApproval, requirePersonApproval } from "../src/index.ts";
import { engineInfo, GateStandIn } from "../src/testing.ts";

// What an administering write would be: a script run with the account's rights.
const runScript = defineFunction({
  approvalDescribe: "cloud::script::run::describe",
  description: "Runs a script with the account's rights.",
  error: NeedsPersonApproval,
  id: "cloud::script::run",
  input: Schema.Struct({ code: Schema.String }),
  onBehalf: "administers",
  output: Schema.Struct({ ran: Schema.Boolean }),
  refuses: "no single approval bounds what a script may do",
});

// `implement` takes only `refusing` for runScript, so a handler that asks anyway is written for a
// stand-in contract: it asks for runScript, as a handler that ignored the mark would, and the
// refusal must still hold.
const askAnyway = defineFunction({
  description:
    "Asks for an approval of cloud::script::run, and runs the script on it.",
  error: NeedsPersonApproval,
  id: "cloud::script::ask",
  input: runScript.input,
  onBehalf: "nobody_else",
  output: runScript.output,
});

const ran: string[] = [];
const askAnywayLive = implement(askAnyway, (input) =>
  Effect.gen(function* running() {
    yield* requirePersonApproval(runScript);
    ran.push(input.code);
    return { ran: true };
  })
);

const gate = new GateStandIn();
const script = { code: "print(1)" };
const fromSession = { metadata: { __harness_session: "s_1" } };

const run = async (caller: string) =>
  await Effect.runPromise(
    Effect.result(call(askAnyway, script, fromSession)).pipe(
      Effect.provide(
        serve(askAnywayLive, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: caller } }))
        )
      )
    )
  );

test("an administers write is refused even when the person allowed exactly this call, and the receipt is left", async () => {
  gate.clear();
  ran.length = 0;
  gate.allow(runScript, script, "s_1");
  const result = await run("harness");
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.ok(result.failure instanceof NeedsPersonApproval);
  assert.equal(result.failure.reason, "administers_not_for_agents");
  assert.match(result.failure.message, /^cloud::script::run: It administers/u);
  assert.deepEqual(ran, []);
  assert.deepEqual(gate.asked, [], "the gate is never asked");
  assert.equal(gate.size, 1, "the receipt is not spent");
});

test("an administers write is refused for every caller, the harness or not", async () => {
  gate.clear();
  ran.length = 0;
  const callers = ["harness", "shop", "console"];
  const results = await Promise.all(callers.map(run));
  for (const [index, result] of results.entries()) {
    const caller = callers[index];
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof NeedsPersonApproval &&
        result.failure.reason === "administers_not_for_agents",
      `${caller}: ${JSON.stringify(result)}`
    );
  }
  assert.deepEqual(ran, []);
});
