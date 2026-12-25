// An input whose line can leave names out, inside any schema: whatever stands around it is seen, so
// that every call of the function has to be shown whole.
import assert from "node:assert/strict";

import { Effect, Schema, SchemaGetter } from "effect";
import { test } from "vitest";

import { canLeaveOut } from "../src/line-made.ts";
import {
  leavesNamesOut,
  asked,
  askedWithTotals,
  elseTotals,
  line,
  named,
  takesOnly,
} from "../src/line.ts";

const Commit = Schema.Struct({ files: Schema.Array(Schema.String) });
const withTotals = askedWithTotals(Commit, ({ files }) =>
  elseTotals(line`Commit`, {
    always: line`Commit`,
    parts: [named(files, "file")],
  })
);
const without = asked(Commit, () => line`Commit`);

type Any = Schema.Codec<unknown, unknown>;
/** Makes a schema around another. */
type Around = (of: Any) => Any;

/** A step that hands on what it is given. */
const asIs = {
  decode: SchemaGetter.passthrough<unknown>(),
  encode: SchemaGetter.passthrough<unknown>(),
};

const AROUND = {
  annotated: (of) => of.annotate({ title: "It" }),
  "checked further": (of) =>
    of.pipe(Schema.check(Schema.makeFilter(() => true))),
  "a brand": (of) => of.pipe(Schema.brand("It")),
  struct: (it) => Schema.Struct({ it }),
  "struct with a tag": (it) => Schema.TaggedStruct("It", { it }),
  "struct that takes no other field": (it) => takesOnly(Schema.Struct({ it })),
  "struct with other names when sent": (it) =>
    Schema.Struct({ it }).pipe(Schema.encodeKeys({ it: "that" })),
  "struct with a rest": (it) =>
    Schema.StructWithRest(Schema.Struct({}), [
      Schema.Record(Schema.String, it),
    ]),
  "optional key": (it) => Schema.Struct({ it: Schema.optionalKey(it) }),
  "optional field": (it) => Schema.Struct({ it: Schema.optional(it) }),
  "field with a default": (it) =>
    Schema.Struct({
      it: it.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
    }),
  "field read into an Option": (it) =>
    Schema.Struct({ it: Schema.OptionFromOptionalKey(it) }),
  "suspended field": (it) => Schema.Struct({ it: Schema.suspend(() => it) }),
  record: (of) => Schema.Record(Schema.String, of),
  list: (of) => Schema.Array(of),
  "list with one at least": (of) => Schema.NonEmptyArray(of),
  tuple: (of) => Schema.Tuple([Schema.String, of]),
  "tuple with a rest": (of) =>
    Schema.TupleWithRest(Schema.Tuple([Schema.String]), [of]),
  union: (of) => Schema.Union([Schema.String, of]),
  "or null": (of) => Schema.NullOr(of),
  Option: (of) => Schema.Option(of),
  "Option from null": (of) => Schema.OptionFromNullOr(of),
  Result: (of) => Schema.Result(of, Schema.String),
  "failed Result": (of) => Schema.Result(Schema.String, of),
  Exit: (of) => Schema.Exit(of, Schema.String, Schema.String),
  "failed Exit": (of) => Schema.Exit(Schema.String, of, Schema.String),
  map: (of) => Schema.ReadonlyMap(Schema.String, of),
  "key of a map": (of) => Schema.ReadonlyMap(of, Schema.String),
  set: (of) => Schema.ReadonlySet(of),
  Chunk: (of) => Schema.Chunk(of),
  HashMap: (of) => Schema.HashMap(Schema.String, of),
  HashSet: (of) => Schema.HashSet(of),
  class: (it) => {
    class It extends Schema.Class<It>("It")({ it }) {}
    return It;
  },
  "a step after it": (of) => of.pipe(Schema.decodeTo(Schema.toType(of), asIs)),
  "a step before it": (of) =>
    Schema.toEncoded(of).pipe(Schema.decodeTo(of, asIs)),
  "JSON in a text": (of) => Schema.fromJsonString(of),
  "read with something to fall back on": (of) =>
    of.pipe(Schema.catchDecoding(() => Effect.succeedSome(null))),
  "read with a middleware": (of) =>
    of.pipe(Schema.middlewareDecoding((read) => read)),
  "turned twice": (of) => Schema.flip(Schema.flip(of)),
  "what it is read into": (of) => Schema.toType(of),
} satisfies Readonly<Record<string, Around>>;
const every = Object.entries<Around>(AROUND);

/** What a contract keeps of its input, which is what is asked. */
const isSeen = (of: Any) => canLeaveOut(Schema.toCodecJson(of).ast);

test.each(every)("it is seen in this: %s", (_, around) => {
  assert.equal(isSeen(around(withTotals.input)), true);
  // One whose line has no totals asks for nothing, wherever it stands, and so does a plain struct.
  assert.equal(isSeen(around(without.input)), false);
  assert.equal(isSeen(around(Commit)), false);
});

test("it is seen in each of these inside each other", () => {
  const missed: string[] = [];
  let pairs = 0;
  for (const [outerName, outer] of every) {
    for (const [innerName, inner] of every) {
      let made: Any;
      try {
        made = outer(inner(withTotals.input));
      } catch (error) {
        // `takesOnly` lets some contracts not be written.
        assert.match(String(error), /it could be lost without a word/u);
        continue;
      }
      pairs += 1;
      if (!isSeen(made)) {
        missed.push(`${innerName} in ${outerName}`);
      }
    }
  }
  assert.deepEqual(missed, []);
  assert.ok(pairs > 1500, `${pairs} pairs`);
});

test("a schema without an end counts as one, since nothing tells what is in it", () => {
  const anew = (): Any =>
    Schema.Struct({
      left: Schema.optionalKey(Schema.suspend(anew)),
      right: Schema.optionalKey(Schema.suspend(anew)),
    });
  assert.equal(isSeen(anew()), true);
  // One that contains itself has an end.
  const same: Any = Schema.Struct({
    it: Schema.optionalKey(Schema.suspend((): Any => same)),
  });
  assert.equal(isSeen(same), false);
});

const checked = (annotations?: typeof leavesNamesOut) =>
  Commit.check(Schema.makeFilter(() => true, annotations));
test("an input whose line is made elsewhere says itself that names can be left out", () => {
  assert.equal(isSeen(checked(leavesNamesOut)), true);
  assert.equal(isSeen(checked()), false);
});
