// A function a worker writes by hand, on the rules of the generated ones: what it does not take is
// refused by name, its line shows every field, and its names are held to what Atlassian says.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { askedByHand, namesField, openInput } from "../src/by-hand.ts";
import type { Given } from "../src/given.ts";
import { asking } from "../src/marks.ts";
import type { Asks } from "../src/marks.ts";
import { NotWhatWasApproved, one } from "../src/names.ts";
import { either, richText } from "../src/shows.ts";
import { unshownFields } from "../src/testing.ts";
import { quoted } from "../src/words.ts";

const TITLE = "Fix the roof";
const mark: Asks<string, never, never> = {
  asks: asking<string, never, never>({ people: () => Effect.succeed([]) })({
    also: {
      loud: either("loud", "quiet"),
      text: richText("saying"),
    },
    names: {
      issue: one({
        description: "The issue's title.",
        of: ["key"],
        read: (_given: Given, title: string) => Effect.succeed(title),
      }),
    },
    said: ["key"],
    says: ({ most, name, text }) =>
      `Comment on ${text("key")} ${quoted(name("issue"), most)}`,
  }),
  mark: "sends",
  why: "Its watchers are mailed.",
};
const asked = askedByHand(
  {
    description: "Adds a comment.",
    error: Schema.Never,
    id: "jira::comments::create",
    input: openInput({
      key: Schema.String,
      loud: Schema.optionalKey(Schema.Boolean),
      names: namesField(mark),
      text: Schema.String,
    }),
    output: Schema.Struct({ done: Schema.Boolean }),
  },
  mark
);
const { contract } = asked;

const gate = new GateStandIn();
const done: string[] = [];
const CALL = { key: "PROJ-1", names: { issue: TITLE }, text: "Done" };

/** The call as the harness makes it, once the person allowed it, with the issue called `title`. */
const run = async (input: Given, title = TITLE) => {
  done.length = 0;
  const live = implement(contract, ({ text, ...rest }) =>
    Effect.gen(function* comments() {
      yield* requirePersonApproval(contract);
      yield* asked.heldTo({ ...rest, text }, title);
      done.push(text);
      return { done: true };
    })
  );
  return await Effect.runPromise(
    Effect.result(
      call(
        {
          ...contract,
          input: Schema.JsonObject,
          json: { ...contract.json, input: Schema.JsonObject },
        },
        input,
        {
          metadata: { __harness_session: "s_1" },
        }
      )
    ).pipe(
      Effect.provide(
        serve(live, asked.describe, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
};

test("an approved call runs once its names hold, and one that was not approved does not", async () => {
  gate.clear();
  const unasked = await run(CALL);
  assert.ok(unasked._tag === "Failure");
  assert.ok(unasked.failure instanceof NeedsPersonApproval);
  gate.allow(contract, CALL, "s_1");
  const result = await run(CALL);
  assert.equal(result._tag, "Success", JSON.stringify(result));
  assert.deepEqual(done, ["Done"]);
  gate.allow(contract, CALL, "s_1");
  const renamed = await run(CALL, "Another title");
  assert.ok(renamed._tag === "Failure");
  assert.ok(renamed.failure instanceof NotWhatWasApproved);
  assert.deepEqual(done, []);
});

test("a field it does not take is refused by its name, before anyone is asked", async () => {
  gate.clear();
  const result = await run({ ...CALL, visibility: "public" });
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /visibility.* is not taken here/u);
  assert.deepEqual([gate.asked, done], [[], []]);
  assert.equal(
    asked.shown({ ...CALL, visibility: "public" }),
    'This will be refused: "visibility" is not taken here'
  );
});

test("every field shows, a no as well as a yes", () => {
  const functions = {
    contracts: [contract],
    lineOf: (_id: string, given: Given) => asked.shown(given),
    marks: { "comments::create": mark },
  };
  assert.deepEqual(
    unshownFields(functions, {
      "comments::create": [{ call: CALL }, { call: { ...CALL, loud: false } }],
    }),
    []
  );
  // One example without the field is not enough.
  assert.deepEqual(
    unshownFields(functions, { "comments::create": { call: CALL } }),
    ["comments::create: no example has loud"]
  );
});
