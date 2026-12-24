// A part of a call that is read into less than it is sent as: no field is lost between the two without
// a word. Such a contract throws where it is written, and one that loses nothing is taken.
import assert from "node:assert/strict";

import { Effect, Option, Result, Schema, SchemaTransformation } from "effect";
import * as SchemaAST from "effect/SchemaAST";
import { test } from "vitest";

import { asked, own, takesOnly } from "../src/line.ts";

const Named = Schema.Struct({ a: Schema.String });
const Wider = Schema.Struct({ a: Schema.String, b: Schema.String });
/** A part that is sent as one schema and read, as it is, as another. */
const readAs = <S extends Schema.Top>(sent: Schema.Top, read: S) =>
  sent.pipe(
    Schema.decodeTo(read, SchemaTransformation.passthrough({ strict: false }))
  );
const Kept = Schema.Class<object>("Kept")({ a: Schema.String });
const Both = Schema.Class<object>("Both")(Wider.fields);
const OfA = Schema.Struct({ a: Schema.String, kind: Schema.Literal("a") });
const OfB = Schema.Struct({ b: Schema.String, kind: Schema.Literal("b") });
const Short = Schema.String.check(Schema.isMaxLength(3));

for (const [name, part, lost] of [
  ["any JSON", readAs(Schema.Json, Named), "part.*"],
  ["anything", readAs(Schema.Unknown, Named), "part.*"],
  [
    "a record",
    readAs(Schema.Record(Schema.String, Schema.Json), Named),
    "part.*",
  ],
  ["a wider struct", readAs(Wider, Named), "part.b"],
  [
    "a wider struct in a list",
    readAs(Schema.Array(Wider), Schema.Array(Named)),
    "part[].b",
  ],
  [
    "any JSON, for one of several",
    readAs(Schema.Json, Schema.Union([Named, Schema.String])),
    "part.*",
  ],
  ["any JSON, for a class", readAs(Schema.Json, Kept), "part.*"],
  [
    "any JSON, inside renamed keys",
    Schema.Struct({ from: readAs(Schema.Json, Named) }).pipe(
      Schema.encodeKeys({ from: "source" })
    ),
    "part.from.*",
  ],
  [
    "a struct, for one of several that has fewer fields",
    readAs(Wider, Schema.Union([Named, Wider])),
    "part.b",
  ],
  [
    "a kind, for that kind with fewer fields",
    readAs(
      Schema.Struct({ ...Wider.fields, kind: Schema.Literal("a") }),
      Schema.Union([OfB, OfA])
    ),
    "part.b",
  ],
  [
    "any JSON, for a record of short names",
    readAs(Schema.Json, Schema.Record(Short, Schema.Json)),
    "part.*",
  ],
  [
    "a record, for one of short names",
    readAs(
      Schema.Record(Schema.String, Schema.Json),
      Schema.Record(Short, Schema.Json)
    ),
    "part.*",
  ],
  ["a class, for a struct with fewer fields", readAs(Both, Named), "part.b"],
  [
    "any JSON, in an Option",
    Schema.Option(readAs(Schema.Json, Named)),
    "part.*",
  ],
  [
    "any JSON, in a map",
    Schema.ReadonlyMap(Schema.String, readAs(Schema.Json, Named)),
    "part.*",
  ],
  [
    "any JSON, in a set",
    Schema.ReadonlySet(readAs(Schema.Json, Named)),
    "part.*",
  ],
  [
    "an Option, for one with fewer fields",
    readAs(Schema.Option(Wider), Schema.Option(Named)),
    "part.b",
  ],
  ["any JSON, in a Chunk", Schema.Chunk(readAs(Schema.Json, Named)), "part.*"],
  [
    "a record whose names are trimmed",
    Schema.Record(Schema.Trim, Schema.String),
    "part.*",
  ],
  [
    "a struct beside names that are trimmed",
    Schema.StructWithRest(Named, [Schema.Record(Schema.Trim, Schema.String)]),
    "part.*",
  ],
] as const) {
  test(`a part that would lose a field throws where the contract is written: ${name}`, () => {
    const input = Schema.make<Schema.Codec<unknown, unknown>>(
      Schema.Struct({ part }).ast
    );
    assert.throws(
      () => takesOnly(input),
      ({ message }: Error) => message.startsWith(`a call may have ${lost}, `)
    );
  });
}

test("renamed keys, classes, defaults and open parts that stay open are taken", () => {
  const Parts = Schema.Struct({
    json: readAs(Schema.Json, Schema.Record(Schema.String, Schema.Json)),
    kept: Kept,
    maybe: Schema.Option(Wider),
    more: readAs(
      Named,
      Schema.Struct({ a: Schema.String, b: Schema.optionalKey(Schema.String) })
    ),
    renamed: Wider.pipe(Schema.encodeKeys({ a: "b", b: "c" })),
    usual: Named.pipe(
      Schema.withDecodingDefault(Effect.succeed({ a: "usual" }))
    ),
  });
  const take = Schema.decodeUnknownResult(
    takesOnly(Schema.make<Schema.Codec<unknown, unknown>>(Parts.ast))
  );
  const taken = {
    json: { any: [1] },
    kept: { a: "1" },
    maybe: Schema.encodeSync(Schema.toCodecJson(Schema.Option(Wider)))(
      Option.some({ a: "1", b: "2" })
    ),
    more: { a: "1" },
    renamed: { b: "1", c: "2" },
  };
  assert.equal(take(taken)._tag, "Success");
  for (const name of ["kept", "more", "renamed"] as const) {
    const more = { ...taken, [name]: { ...taken[name], zz: 1 } };
    assert.match(
      String(take(more)),
      new RegExp(`unknown field ${name}\\.zz`, "u")
    );
  }
});

test("where two records' rules take one name, the call is held to the one that is read", () => {
  const One = Schema.Struct({ one: Schema.optionalKey(Schema.String) });
  const Two = Schema.Struct({ two: Schema.optionalKey(Schema.String) });
  const input = takesOnly(
    Schema.make<Schema.Codec<unknown, unknown>>(
      Schema.StructWithRest(Schema.Struct({ own: One }), [
        Schema.Record(Schema.TemplateLiteral(["x-", Schema.String]), One),
        Schema.Record(Schema.String, Two),
      ]).ast
    )
  );
  const read = Schema.decodeUnknownResult(input);
  const taken = { own: { one: "1" }, "x-a": { two: "2" }, y: { two: "2" } };
  assert.deepEqual(read(taken), Result.succeed(taken));
  assert.match(
    String(read({ ...taken, "x-a": { one: "1", two: "2" } })),
    /unknown field ….one/u
  );
  assert.match(
    String(read({ ...taken, own: { one: "1", two: "2" } })),
    /unknown field own.two/u
  );
});

test("one of several is taken where each is read as itself", () => {
  const Kinds = Schema.Union([OfA, OfB]);
  const Part = Schema.Struct({
    either: readAs(Wider, Schema.Union([Wider, Named])),
    kind: readAs(Kinds, Kinds),
  });
  const read = Schema.decodeUnknownResult(
    takesOnly(Schema.make<Schema.Codec<unknown, unknown>>(Part.ast))
  );
  const call = { either: { a: "1", b: "2" }, kind: { b: "2", kind: "b" } };
  assert.deepEqual(read(call), Result.succeed(call));
});

test("a name that would be read as another is refused, such as 1.0 for the number 1", () => {
  const read = Schema.decodeUnknownResult(
    takesOnly(
      Schema.make<Schema.Codec<unknown, unknown>>(
        Schema.Record(Schema.Finite, Schema.String).ast
      )
    )
  );
  assert.deepEqual(
    read({ 1: "a", 2.5: "b" }),
    Result.succeed({ 1: "a", 2.5: "b" })
  );
  assert.match(String(read({ 1: "a", "1.0": "b" })), /unknown field …/u);
});

test("an input of takesOnly or asked can stand in another one", () => {
  const Inner = takesOnly(Named);
  const Asked = asked(Named, () => own("Go")).input;
  const read = Schema.decodeUnknownResult(
    takesOnly(
      Schema.Struct({
        asked: Schema.optionalKey(Asked),
        list: Schema.Array(Inner),
        one: Inner,
      })
    )
  );
  const call = { list: [{ a: "1" }], one: { a: "2" } };
  assert.deepEqual(read(call), Result.succeed(call));
  const whole = { ...call, asked: { a: "3" } };
  assert.deepEqual(read(whole), Result.succeed(whole));
  for (const wrong of [
    { ...call, zz: 1 },
    { ...call, one: { a: "2", zz: 1 } },
    { ...call, list: [{ a: "1", zz: 1 }] },
    { ...call, asked: { a: "3", zz: 1 } },
  ]) {
    assert.match(String(read(wrong)), /unknown field zz/u);
  }
  // Only the engine puts its own beside the fields of a call, and it does so at the top.
  const own_id = { _caller_worker_id: "w1" };
  assert.deepEqual(read({ ...call, ...own_id }), Result.succeed(call));
  assert.match(
    String(read({ ...call, one: { a: "2", ...own_id } })),
    /unknown field one\._caller_worker_id/u
  );
});

type Texts = Readonly<Record<string, string>>;

/** A part read into `day` by a step written by hand, which hands on what it was given as well. */
const madeInto = (fields: Schema.Struct.Fields) =>
  Schema.Struct({
    part: Schema.make<Schema.Codec<unknown, unknown>>(
      SchemaAST.decodeTo(
        Schema.Struct(fields).ast,
        Schema.Struct({ day: Schema.String }).ast,
        SchemaTransformation.transform({
          decode: (given: Texts) => ({
            ...given,
            day: Object.values(given).join("-"),
          }),
          encode: (given: Texts) => given,
        })
      )
    ),
  });

test("a text where a nested input without fields stands is refused", () => {
  const read = Schema.decodeUnknownResult(
    takesOnly(Schema.Struct({ none: takesOnly(Schema.Struct({})) }))
  );
  assert.deepEqual(read({ none: {} }), Result.succeed({ none: {} }));
  assert.match(
    String(read({ none: "a text" })),
    /takes an object without fields.*at \["none"\]/su
  );
});

test("what an input is sent as loses its exemption with the step that refuses", () => {
  const Inner = takesOnly(Wider);
  for (const sent of [
    Schema.toEncoded(Inner),
    Schema.toEncoded(Inner).annotate({ description: "Anything." }),
    Schema.toEncoded(Inner).check(Schema.makeFilter(() => true)),
    Schema.toEncoded(asked(Wider, () => own("Go")).input),
  ]) {
    const part = Schema.make<Schema.Codec<unknown, unknown>>(
      Schema.Struct({ part: readAs(sent, Named) }).ast
    );
    assert.throws(() => takesOnly(part), /a call may have part\.\*, /u);
  }
});

test("a step written by hand is taken where it makes as many fields as it is given", () => {
  const read = Schema.decodeUnknownResult(
    takesOnly(madeInto({ on: Schema.String }))
  );
  assert.deepEqual(
    read({ part: { on: "2026-12-24" } }),
    Result.succeed({ part: { day: "2026-12-24" } })
  );
  assert.match(
    String(read({ part: { on: "2026-12-24", zz: 1 } })),
    /unknown field part.zz/u
  );
  // Nothing tells whether it makes use of both.
  assert.throws(
    () => takesOnly(madeInto({ month: Schema.String, year: Schema.String })),
    /a call may have part\.year, /u
  );
});

/** A contract's input with `part`, as `takesOnly` reads it. */
const reading = (part: Schema.Top) =>
  Schema.decodeUnknownResult(
    takesOnly(
      Schema.make<Schema.Codec<unknown, unknown>>(Schema.Struct({ part }).ast)
    )
  );

const textOf = (held: typeof Schema.Json.Type) => ({
  part: JSON.stringify(held),
});

test("a text that holds JSON is followed on every level", () => {
  const read = reading(Schema.fromJsonString(Schema.Struct({ a: Named })));
  assert.deepEqual(
    read(textOf({ a: { a: "1" } })),
    Result.succeed({ part: { a: { a: "1" } } })
  );
  assert.match(
    String(read(textOf({ a: { a: "1" }, zz: 1 }))),
    /unknown field part\.zz/u
  );
  assert.match(
    String(read(textOf({ a: { a: "1", zz: 1 } }))),
    /unknown field part\.a\.zz/u
  );
});

test("the described of an asked throws in another input, which names what belongs there", () => {
  const { described, input } = asked(Named, () => own("Go"));
  assert.throws(
    () => reading(described),
    /a call may have part\.\*, .*Put its input there/u
  );
  assert.throws(() => reading(Schema.Array(described)), /part\[\]\.\*/u);
  assert.deepEqual(
    reading(input)({ part: { a: "1" } }),
    Result.succeed({ part: { a: "1" } })
  );
});

test("after a step written by hand, the member of a union that reads the call is held to it", () => {
  const Either = Schema.Union([
    Schema.Struct({ a: Short, b: Schema.String }),
    Named,
  ]);
  const Longer = Either.pipe(
    Schema.decodeTo(
      Either,
      SchemaTransformation.transform({
        decode: (given) => ({ ...given, a: `${given.a}!!` }),
        encode: (given) => given,
      })
    )
  );
  const read = reading(Longer);
  assert.deepEqual(
    read({ part: { a: "1", b: "2" } }),
    Result.succeed({ part: { a: "1!!", b: "2" } })
  );
  // Too long for the first by then, and the second has no b.
  assert.match(
    String(read({ part: { a: "12", b: "2" } })),
    /unknown field part\.b/u
  );
});

test("tagged structs that share a field are taken beside renamed and added keys", () => {
  const Kinds = Schema.Union([
    Schema.TaggedStruct("A", { p: Schema.String }),
    Schema.TaggedStruct("B", { p: Schema.String, q: Schema.String }),
  ]);
  const Numbered = Schema.Struct({ kind: Kinds, n: Schema.String });
  const sent = { _tag: "B", p: "1", q: "2" };
  const renamed = reading(Numbered.pipe(Schema.encodeKeys({ n: "number" })));
  assert.deepEqual(
    renamed({ part: { kind: sent, number: "3" } }),
    Result.succeed({ part: { kind: sent, n: "3" } })
  );
  const added = reading(
    Numbered.pipe(
      Schema.extendTo({ more: Schema.String }, { more: () => Option.some("4") })
    )
  );
  assert.deepEqual(
    added({ part: { kind: sent, n: "3" } }),
    Result.succeed({ part: { kind: sent, more: "4", n: "3" } })
  );
  for (const read of [renamed, added]) {
    const wrong = { ...sent, _tag: "A" };
    assert.match(
      String(read({ part: { kind: wrong, n: "3", number: "3" } })),
      /unknown field /u
    );
  }
});

test("Schema.ArrayEnsure of a struct throws and says what to write", () => {
  assert.throws(
    () => reading(Schema.ArrayEnsure(Named)),
    /Write Schema\.Union\(\[one, Schema\.Array\(one\)\]\)/u
  );
  const read = reading(Schema.Union([Named, Schema.Array(Named)]));
  assert.deepEqual(
    read({ part: { a: "1" } }),
    Result.succeed({ part: { a: "1" } })
  );
  assert.match(String(read({ part: [{ a: "1", zz: 1 }] })), /part\[0\]\.zz/u);
});
