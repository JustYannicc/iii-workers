// A function a worker writes by hand, on the rules of the generated ones: what it does not take is
// refused, its line shows every field, and its names are held to what Atlassian says.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { askedByHand, namesField, openInput } from "../src/by-hand.ts";
import type { Given } from "../src/given.ts";
import { textsAt } from "../src/given.ts";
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
    title: "Add a comment",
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

test("only the approval line names the field it refuses, and nothing is sent", async () => {
  gate.clear();
  const result = await run({ ...CALL, visibility: "public" });
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /"…" is not taken here/u);
  assert.deepEqual([gate.asked, done], [[], []]);
  assert.equal(
    asked.shown({ ...CALL, visibility: "public" }),
    'This will be refused: "visibility" is not taken here'
  );
});

const noted: Asks<string, never, never> = {
  asks: asking<string, never, never>({ people: () => Effect.succeed([]) })({
    also: { "note.text": richText("saying") },
    names: {},
    said: [],
    says: () => "Leave a note",
  }),
  mark: "sends",
  why: "Others read it.",
};
test("a field inside another that it does not take refuses the call too, not the line alone", () => {
  const note = askedByHand(
    {
      description: "Leaves a note.",
      title: "Leave a note",
      error: Schema.Never,
      id: "jira::notes::add",
      input: openInput({
        names: namesField(noted),
        note: Schema.Struct({ text: Schema.String }),
      }),
      output: Schema.Null,
    },
    noted
  );
  const read = Schema.decodeUnknownResult(note.contract.input);
  const plain = { note: { text: "Done" } };
  assert.equal(read(plain)._tag, "Success");
  assert.equal(
    note.shown(plain),
    'Leave a note: saying "Done". As default account'
  );
  const more = { note: { loud: true, text: "Done" } };
  const refused = read(more);
  assert.ok(refused._tag === "Failure");
  assert.match(String(refused.failure), /it takes no field note\.loud/u);
  assert.equal(
    note.shown(more),
    'This will be refused: "note.loud" is not taken here'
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

/** People who only stand in a text, and are named where there is room for them. */
const people = (count: number) =>
  Array.from({ length: count }, (_, at) => `Bartholomew Cumberbatch ${at}`);
const telling = (counts: boolean): Asks<string, never, never> => ({
  asks: asking<string, never, never>({
    mentions: (given) => textsAt(given, "tells"),
    people: () => Effect.succeed([]),
    standsForMany: (id) => (id === "all" ? "EVERYONE" : undefined),
  })({
    counts,
    said: ["tells"],
    says: ({ counted }) => (counted ? "Tell them all" : "Tell"),
    tooMuch: (given) => `tell fewer than ${textsAt(given, "tells").length}`,
  }),
  mark: "sends",
  why: "They are mailed.",
});
const told = (counts: boolean) => {
  const entry = telling(counts);
  return askedByHand(
    {
      description: "Tells people.",
      title: "Tell people",
      error: Schema.Never,
      id: "jira::people::tell",
      input: openInput({
        names: namesField(entry),
        tells: Schema.Array(Schema.String),
      }),
      output: Schema.Null,
    },
    entry
  );
};
const tell = (count: number) => ({
  names: { people: people(count) },
  tells: Array.from({ length: count }, (_, at) => `u-${at}`),
});

/** Two people told, allowed by somebody who saw the gate's card alone. */
const toldByTheCard = async (counts: boolean) => {
  const { contract: spec, describe } = told(counts);
  gate.clear();
  gate.allow(spec, tell(2), "s_1");
  return await Effect.runPromise(
    Effect.result(
      call(spec, tell(2), { metadata: { __harness_session: "s_1" } })
    ).pipe(
      Effect.provide(
        serve(
          implement(spec, () =>
            requirePersonApproval(spec).pipe(Effect.as(null))
          ),
          describe,
          gate.consume
        ).pipe(Layer.provideMerge(testLayer({ caller: { worker: "harness" } })))
      )
    )
  );
};

test("a line that may count names everyone where they fit, says how many where not, and asks for the whole call", async () => {
  const counting = told(true);
  assert.equal(
    counting.shown(tell(2)),
    'Tell. It names "Bartholomew Cumberbatch 0", "Bartholomew Cumberbatch 1". As default account'
  );
  assert.equal(
    counting.shown(tell(12)),
    "Tell them all. It names 12 people. More: open the whole call. As default account"
  );
  assert.equal(
    told(false).shown(tell(12)),
    "This will be refused: the person could not read all of it in the 256 characters they are shown; tell fewer than 12"
  );
  // Every call of such a function needs it, one that fits too.
  const unseen = await toldByTheCard(true);
  assert.ok(unseen._tag === "Failure");
  assert.ok(unseen.failure instanceof NeedsPersonApproval);
  assert.equal(unseen.failure.reason, "not_shown_in_full");
  const plain = await toldByTheCard(false);
  assert.equal(plain._tag, "Success");
});

test("an account that stands for many is said in its own words, by its id, and is never one of a number", () => {
  const { shown } = told(true);
  const { names, tells } = tell(12);
  assert.equal(
    shown({ names, tells: ["all", ...tells] }),
    "Tell them all. It names EVERYONE, 12 people. More: open the whole call. As default account"
  );
  // Nobody has to look it up, so the call has no name for it.
  assert.equal(
    shown({ tells: ["all"] }),
    "Tell. It names EVERYONE. As default account"
  );
});
