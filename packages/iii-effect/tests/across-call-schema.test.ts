/* oxlint-disable max-classes-per-file -- a class, a tagged class and an error, one line each. */
// The types people put in a contract, sent to an echo function and back through the SDK client
// as JSON: what crosses, what comes back (an instance of the same class, or plain data), and
// the JSON Schema the engine stores for each.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cause,
  Chunk,
  DateTime,
  Duration,
  Equal,
  Exit,
  HashMap,
  HashSet,
  Layer,
  Option,
  Redacted,
  Schema,
  Effect,
} from "effect";

import { jsonFormat } from "../src/contract.ts";
import { call, defineFunction, implement, serve } from "../src/index.ts";
import { wireWorker } from "./across-call-wire.ts";

class Person extends Schema.Class<Person>("Person")({ name: Schema.String }) {}
class Badge extends Schema.TaggedClass<Badge>()("Badge", {
  level: Schema.Int,
}) {}
class Boom extends Schema.TaggedError<Boom>()("Boom", { why: Schema.String }) {}
const UserId = Schema.String.pipe(Schema.brand("UserId"));

const AT = "2026-01-02T03:04:05.006Z";

interface Case {
  readonly schema: Schema.Codec<unknown, unknown>;
  readonly value: unknown;
  /** The JSON that crosses. */
  readonly wire: unknown;
  /** The JSON Schema the engine stores, as `request_format`. */
  readonly format: Record<string, unknown>;
  /** What the caller gets back is the value it sent. */
  readonly same: (back: unknown) => boolean;
}

const equal = (value: unknown) => (back: unknown) => Equal.equals(back, value);
const INT = {
  maximum: Number.MAX_SAFE_INTEGER,
  minimum: Number.MIN_SAFE_INTEGER,
  type: "integer",
};
const tagged = (tag: string, properties: Record<string, unknown> = {}) => ({
  additionalProperties: true,
  properties: { _tag: { enum: [tag], type: "string" }, ...properties },
  required: ["_tag", ...Object.keys(properties)],
  type: "object",
});

const cases: Record<string, Case> = {
  BigInt: {
    format: { pattern: "^-?\\d+$", type: "string" },
    same: (back) => back === 12_345_678_901_234_567_890n,
    schema: Schema.BigInt,
    value: 12_345_678_901_234_567_890n,
    wire: "12345678901234567890",
  },
  "Chunk(Int)": {
    format: { items: INT, type: "array" },
    same: equal(Chunk.make(1, 2)),
    schema: Schema.Chunk(Schema.Int),
    value: Chunk.make(1, 2),
    wire: [1, 2],
  },
  "Class (Person)": {
    format: {
      $defs: {
        PersonEncoded: {
          additionalProperties: true,
          properties: { name: { type: "string" } },
          required: ["name"],
          type: "object",
        },
      },
      $ref: "#/$defs/PersonEncoded",
    },
    same: (back) => back instanceof Person && back.name === "Ada",
    schema: Person,
    value: new Person({ name: "Ada" }),
    wire: { name: "Ada" },
  },
  Date: {
    format: { type: "string" },
    same: (back) => back instanceof Date && back.toISOString() === AT,
    schema: Schema.Date,
    value: new Date(AT),
    wire: AT,
  },
  DateTimeUtc: {
    format: { type: "string" },
    same: equal(DateTime.makeUnsafe(AT)),
    schema: Schema.DateTimeUtc,
    value: DateTime.makeUnsafe(AT),
    wire: AT,
  },
  DateTimeZoned: {
    format: { type: "string" },
    same: (back) =>
      DateTime.isDateTime(back) &&
      DateTime.isZoned(back) &&
      DateTime.formatIsoZoned(back) ===
        "2026-01-02T12:04:05.006+09:00[Asia/Tokyo]",
    schema: Schema.DateTimeZoned,
    value: DateTime.makeZonedUnsafe(new Date(AT), {
      timeZone: "Asia/Tokyo",
    }),
    wire: "2026-01-02T12:04:05.006+09:00[Asia/Tokyo]",
  },
  "Defect (a TypeError)": {
    format: {},
    // Comes back an Error with the name and message, not a TypeError, and with no stack of the sender.
    same: (back) =>
      back instanceof Error &&
      !(back instanceof TypeError) &&
      back.name === "TypeError" &&
      back.message === "bad",
    schema: Schema.Defect(),
    value: new TypeError("bad"),
    wire: { message: "bad", name: "TypeError" },
  },
  "HashMap(String, Int)": {
    format: {
      items: {
        maxItems: 2,
        minItems: 2,
        prefixItems: [{ type: "string" }, INT],
        type: "array",
      },
      type: "array",
    },
    same: equal(HashMap.make(["a", 1])),
    schema: Schema.HashMap(Schema.String, Schema.Int),
    value: HashMap.make(["a", 1]),
    wire: [["a", 1]],
  },
  "HashSet(String)": {
    format: { items: { type: "string" }, type: "array" },
    same: equal(HashSet.make("a", "b")),
    schema: Schema.HashSet(Schema.String),
    value: HashSet.make("a", "b"),
    wire: ["a", "b"],
  },
  "Option(String)": {
    format: {
      anyOf: [tagged("Some", { value: { type: "string" } }), tagged("None")],
    },
    same: equal(Option.some("x")),
    schema: Schema.Option(Schema.String),
    value: Option.some("x"),
    wire: { _tag: "Some", value: "x" },
  },
  "Redacted(String)": {
    format: { type: "string" },
    same: (back) =>
      Redacted.isRedacted(back) && Redacted.value(back) === "hunter2",
    schema: Schema.Redacted(Schema.String),
    value: Redacted.make("hunter2"),
    wire: "hunter2",
  },
  "String brand": {
    format: { type: "string" },
    same: (back) => back === "u1",
    schema: UserId,
    value: UserId.make("u1"),
    wire: "u1",
  },
  "TaggedClass (Badge)": {
    format: {
      $defs: { BadgeEncoded: tagged("Badge", { level: INT }) },
      $ref: "#/$defs/BadgeEncoded",
    },
    same: (back) => back instanceof Badge && back.level === 1,
    schema: Badge,
    value: new Badge({ level: 1 }),
    wire: { _tag: "Badge", level: 1 },
  },
  "Union of tagged structs": {
    format: {
      anyOf: [tagged("A", { a: { type: "string" } }), tagged("B", { b: INT })],
    },
    same: (back) => JSON.stringify(back) === '{"_tag":"B","b":1}',
    schema: Schema.Union([
      Schema.TaggedStruct("A", { a: Schema.String }),
      Schema.TaggedStruct("B", { b: Schema.Int }),
    ]),
    value: { _tag: "B", b: 1 },
    wire: { _tag: "B", b: 1 },
  },
  Uint8Array: {
    format: { contentEncoding: "base64", format: "byte", type: "string" },
    same: (back) => back instanceof Uint8Array && back.join(",") === "1,2,255",
    schema: Schema.Uint8Array,
    value: new Uint8Array([1, 2, 255]),
    wire: "AQL/",
  },
};

const Echo = (schema: Schema.Codec<unknown, unknown>) =>
  defineFunction({
    description: "Echoes.",
    id: "test::echo",
    // The cases are schemas of any type; the echo is typed by the case.
    input: Schema.Struct({ value: schema }),
    output: Schema.Struct({ value: schema }),
  });

for (const [name, item] of Object.entries(cases)) {
  // oxlint-disable-next-line no-await-in-loop -- node:test runs top-level tests one after another
  await test(`${name}: crosses as ${JSON.stringify(item.wire)} and comes back as sent`, async () => {
    const echo = Echo(item.schema);
    assert.deepEqual(jsonFormat(item.schema), item.format);
    const worker = wireWorker();
    const back = await Effect.runPromise(
      call(echo, { value: item.value }).pipe(
        Effect.provide(
          serve(implement(echo, (input) => Effect.succeed(input))).pipe(
            Layer.provideMerge(worker.layer)
          )
        )
      )
    );
    assert.deepEqual(worker.sent[0], { value: item.wire });
    assert.ok(
      item.same(back.value),
      `${name} came back as ${String(back.value)}`
    );
  });
}

await test("Exit and Cause schemas cross as tagged JSON; every reason of a Cause is kept, and a defect comes back an Error", async () => {
  const exitSchema = Schema.Exit(Schema.String, Boom, Schema.Defect());
  const causeSchema = Schema.Cause(Boom, Schema.Defect());
  const echo = defineFunction({
    description: "Echoes an outcome.",
    id: "test::outcome",
    input: Schema.Struct({ cause: causeSchema, exit: exitSchema }),
    output: Schema.Struct({ cause: causeSchema, exit: exitSchema }),
  });
  const worker = wireWorker();
  const back = await Effect.runPromise(
    call(echo, {
      cause: Cause.combine(
        Cause.fail(new Boom({ why: "first" })),
        Cause.die(new Error("second"))
      ),
      exit: Exit.fail(new Boom({ why: "w" })),
    }).pipe(
      Effect.provide(
        serve(implement(echo, (input) => Effect.succeed(input))).pipe(
          Layer.provideMerge(worker.layer)
        )
      )
    )
  );
  assert.deepEqual(worker.sent[0], {
    cause: [
      { _tag: "Fail", error: { _tag: "Boom", why: "first" } },
      { _tag: "Die", defect: { message: "second", name: "Error" } },
    ],
    exit: {
      _tag: "Failure",
      cause: [{ _tag: "Fail", error: { _tag: "Boom", why: "w" } }],
    },
  });
  assert.equal(back.cause.reasons.length, 2);
  const [fail, die] = back.cause.reasons;
  assert.ok(fail !== undefined && Cause.isFailReason(fail));
  assert.ok(fail.error instanceof Boom);
  assert.ok(die !== undefined && Cause.isDieReason(die));
  assert.ok(die.defect instanceof Error);
  assert.ok(Exit.isFailure(back.exit));
});

await test("request_format drops a description annotated on a Date, DateTime, BigInt or Redacted; annotateKey keeps it; a Schema.Defect field is untyped", () => {
  const format = jsonFormat(
    Schema.Struct({
      defect: Schema.Defect(),
      keyed: Schema.DateTimeUtc.annotateKey({ description: "Kept." }),
      name: Schema.String.annotate({ description: "Kept too." }),
      when: Schema.DateTimeUtc.annotate({ description: "Dropped." }),
    })
  );
  assert.deepEqual(format, {
    additionalProperties: true,
    properties: {
      defect: {},
      keyed: { allOf: [{ description: "Kept." }], type: "string" },
      name: { description: "Kept too.", type: "string" },
      when: { type: "string" },
    },
    required: ["defect", "keyed", "name", "when"],
    type: "object",
  });
});

await test("defineFunction refuses Schema.Number, and accepts Schema.Finite", () => {
  assert.throws(
    // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction must refuse
    () => Echo(Schema.Number),
    /admits NaN and ±Infinity at \/properties\/value/u
  );
  assert.doesNotThrow(() => Echo(Schema.Finite));
});

await test("defineFunction accepts Schema.Duration, which crosses as tagged JSON", async () => {
  const echo = Echo(Schema.Duration);
  const worker = wireWorker();
  const back = await Effect.runPromise(
    call(echo, { value: Duration.seconds(90) }).pipe(
      Effect.provide(
        serve(implement(echo, (input) => Effect.succeed(input))).pipe(
          Layer.provideMerge(worker.layer)
        )
      )
    )
  );
  assert.deepEqual(worker.sent[0], {
    value: { _tag: "Millis", value: 90_000 },
  });
  assert.ok(Equal.equals(back.value, Duration.seconds(90)));
});
