// A write refuses a call with a field it does not take, and the caller reads which one, whatever
// failures the contract declares. A read, an event and a write that says who sends more leave it out.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import { closeTo } from "../src/close-name.ts";
import { registration, requestFormat } from "../src/contract.ts";
import type { AnySpec } from "../src/contract.ts";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { takesOnly } from "../src/takes-only.ts";

const Task = Schema.Struct({
  board_id: Schema.optionalKey(Schema.String),
  reminders: Schema.optionalKey(
    Schema.Array(Schema.Struct({ at: Schema.String, sound: Schema.String }))
  ),
  title: Schema.String,
});
const Made = Schema.Struct({ title: Schema.String });

const create = defineFunction({
  description: "Makes a task.",
  id: "test::tasks::create",
  input: Task,
  onBehalf: "nobody_else",
  output: Made,
});

/** Calls `spec` as something that knows only its id does, with whatever it likes. */
const sending = async (spec: AnySpec, payload: Schema.Json) => {
  const events: WideEvent[] = [];
  const ran: unknown[] = [];
  const served = implement(spec, (input) =>
    Effect.sync(() => {
      ran.push(input);
      return { title: "made" };
    })
  );
  const anything = defineFunction({
    description: spec.description,
    id: spec.id,
    input: Schema.Json,
    output: Schema.Json,
  });
  const result = await Effect.runPromise(
    call(anything, payload, { dispatch: "remote" }).pipe(
      Effect.result,
      Effect.provide(
        serve(served).pipe(
          Layer.provideMerge(
            testLayer({
              onEvent: (event) => {
                events.push(event);
              },
            })
          )
        )
      )
    )
  );
  return { events, ran, result };
};

/** What the caller reads of a call that was refused before its handler ran. */
const refusalOf = async (spec: AnySpec, payload: Schema.Json) => {
  const { ran, result } = await sending(spec, payload);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.ok(result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "invalid_input");
  assert.equal(result.failure.functionId, spec.id);
  assert.deepEqual(ran, []);
  return result.failure.message;
};

for (const [what, payload, says] of [
  ["one field", { due: "today", title: "x" }, "unknown field due"],
  [
    "a name that is nearly one of its own",
    { titel: "x", title: "y" },
    "unknown field titel",
  ],
  [
    "a name that means one it was not given",
    { boardId: "b1", title: "x" },
    "unknown field boardId (did you mean board_id?)",
  ],
  [
    "one inside a list",
    { reminders: [{ at: "9", sond: "bell", sound: "a" }], title: "x" },
    "unknown field reminders[0].sond",
  ],
  [
    "several",
    { board: "b1", colour: "red", title: "x" },
    "unknown field board (did you mean board_id?), colour",
  ],
  [
    "words where a name should be, and one word as it is",
    { "Call Ada at nine": true, Ada: true, title: "x" },
    "unknown field …, Ada",
  ],
] as const) {
  test(`a write refuses what it does not take, and its caller reads it: ${what}`, async () => {
    assert.equal(
      await refusalOf(create, payload),
      `invalid input for test::tasks::create: ${says}`
    );
  });
}

test("a missing field is what a caller reads first, as before", async () => {
  assert.match(
    await refusalOf(create, { titel: "x" }),
    /^invalid input for test::tasks::create: Missing key\s+at \["title"\]$/u
  );
});

test("a call the write takes runs, with the caller's id the engine adds", async () => {
  const { ran, result } = await sending(create, {
    _caller_worker_id: "w1",
    title: "x",
  });
  assert.equal(result._tag, "Success");
  assert.deepEqual(ran, [{ title: "x" }]);
});

test("a refused call is one wide event of the caller's mistake, not a defect", async () => {
  const { events } = await sending(create, { due: "today", title: "x" });
  const event = events.find(({ action }) => action === create.id);
  // The caller reads the field; the record keeps only what kind of failure it was.
  assert.deepEqual(event?.error, {
    message: "InvalidInput",
    name: "InvalidInput",
  });
});

const { onBehalf: _mark, ...unmarked } = {
  description: create.description,
  input: Task,
  onBehalf: create.onBehalf,
  output: Made,
};
for (const [what, spec] of [
  [
    "a read",
    defineFunction({ ...unmarked, id: "test::tasks::find", readOnly: true }),
  ],
  [
    "a write that says who sends more",
    defineFunction({
      ...unmarked,
      id: "test::on-delivery",
      takesMore: "The engine adds its own fields to what an observer gets.",
    }),
  ],
] as const) {
  test(`${what} leaves out what it does not take, and its format says so`, async () => {
    const { ran, result } = await sending(spec, { due: "today", title: "x" });
    assert.equal(result._tag, "Success");
    assert.deepEqual(ran, [{ title: "x" }]);
    assert.equal(requestFormat(spec).additionalProperties, true);
  });
}

test("a write that carries no mark refuses as well", async () => {
  const spec = defineFunction({ ...unmarked, id: "test::tasks::old" });
  assert.match(
    await refusalOf(spec, { due: "today", title: "x" }),
    /unknown field due$/u
  );
});

test("the published input of a write is closed at every depth, its output is not", () => {
  const shown = registration(create);
  assert.partialDeepStrictEqual(shown.request_format, {
    additionalProperties: false,
    properties: { reminders: { items: { additionalProperties: false } } },
  });
  assert.equal(shown.response_format.additionalProperties, true);
});

test("what a write leaves open stays open in what is published", () => {
  const spec = defineFunction({
    ...unmarked,
    id: "test::rows::add",
    input: Schema.Struct({
      any: Schema.Json,
      row: Schema.Record(Schema.String, Schema.String),
    }),
  });
  assert.deepEqual(requestFormat(spec), {
    additionalProperties: false,
    properties: {
      any: {},
      row: { additionalProperties: { type: "string" }, type: "object" },
    },
    required: ["any", "row"],
    type: "object",
  });
});

test("a write without fields takes none, and is published as an object without any", async () => {
  const spec = defineFunction({
    ...unmarked,
    id: "test::refresh",
    input: Schema.Struct({}),
  });
  assert.deepEqual(requestFormat(spec), {
    additionalProperties: false,
    type: "object",
  });
  assert.match(await refusalOf(spec, { force: true }), /unknown field force$/u);
  const refusals = await Promise.all(
    ["force", ["force"], 3].map(async (other) => await refusalOf(spec, other))
  );
  for (const message of refusals) {
    assert.match(
      message,
      /it takes no text and no list, only an object without fields$/u
    );
  }
  const taken = await Promise.all(
    [{}, { _caller_worker_id: "w1" }].map(
      async (nothing) => await sending(spec, nothing)
    )
  );
  assert.deepEqual(
    taken.map(({ result }) => result._tag),
    ["Success", "Success"]
  );
});

test("an input that refuses by itself is not held twice, and is published closed", async () => {
  const spec = defineFunction({
    ...unmarked,
    id: "test::tasks::by-itself",
    input: takesOnly(Task),
  });
  assert.equal(requestFormat(spec).additionalProperties, false);
  assert.match(
    await refusalOf(spec, { due: "today", title: "x" }),
    /unknown field due$/u
  );
});

test("takesMore says who and why, on a write alone", () => {
  const spec = { ...unmarked, id: "test::x" };
  assert.throws(
    () => defineFunction({ ...spec, takesMore: " " }),
    /^Error: test::x: takesMore needs who sends/u
  );
  const takesMore = "The engine adds some.";
  for (const define of [
    () => defineFunction({ ...spec, readOnly: true, takesMore }),
    () => defineFunction({ ...spec, private: true, takesMore }),
  ]) {
    assert.throws(define, /^Error: test::x: takesMore is only for a write/u);
  }
});

/** One of its members takes whatever the other would, so nothing tells what a call may have. */
const Unclear = Schema.Struct({
  what: Schema.Union([Schema.Struct({}), Schema.Struct({ id: Schema.String })]),
});

test("an input nothing can tell a dropped field of fails where it is served, by its id", () => {
  // Another worker's function may be written so: calling it needs no more than writing a call.
  const spec = defineFunction({
    ...unmarked,
    id: "test::unclear",
    input: Unclear,
  });
  assert.throws(
    () => implement(spec, () => Effect.succeed({ title: "x" })),
    /test::unclear: .*nothing tells which fields/u
  );
});

for (const [name, names, meant] of [
  ["boardId", ["board_id", "board_name"], "board_id"],
  ["titel", ["title", "text"], "title"],
  ["colour", ["color"], "color"],
  ["nmae", ["name"], "name"],
  ["board", ["board_id"], "board_id"],
  ["task_title", ["title"], "title"],
  ["board", ["board_id", "board_name"], undefined],
  ["cc", ["bcc", "to"], undefined],
  ["priority", ["title", "due"], undefined],
  ["", ["title"], undefined],
  ["日付", ["title"], undefined],
] as const) {
  test(`the field meant by ${name || "nothing"} among ${names.join(", ")}: ${meant ?? "nobody can tell"}`, () => {
    assert.equal(closeTo(name, names), meant);
  });
}
