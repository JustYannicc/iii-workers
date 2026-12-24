// Random schemas and calls: no call is taken of which something is lost. Every text in a call is
// another one, so what is lost is told by the text that is missing from what the function gets,
// whatever its field is called by then.
import assert from "node:assert/strict";

import { Predicate, Result, Schema, SchemaTransformation } from "effect";
import { test } from "vitest";

import { takesOnly } from "../src/takes-only.ts";

type Json = typeof Schema.Json.Type;
type Part = Schema.Codec<unknown, unknown>;

/** A schema, as data, so that another one can be made of it that is nearly the same. */
type Spec =
  | { readonly kind: "json" | "text" | "unknown" }
  | {
      readonly kind: "list" | "maybe" | "nested" | "written";
      readonly of: Spec;
    }
  | {
      readonly kind: "record";
      readonly names: keyof typeof NAMES;
      readonly of: Spec;
    }
  | {
      readonly fields: Readonly<Record<string, Spec>>;
      readonly kind: "class" | "renamed" | "struct";
      readonly rest?: Spec;
    }
  | { readonly kind: "union"; readonly of: readonly Spec[] }
  | { readonly from: Spec; readonly kind: "step"; readonly to: Spec };

const NAMES = {
  any: Schema.String,
  number: Schema.Finite,
  prefixed: Schema.TemplateLiteral(["x-", Schema.String]),
  short: Schema.String.check(Schema.isMaxLength(1)),
  trimmed: Schema.Trim,
};
const CALLED = ["a", "b", "c", "k", " a", "x-1", "1", "1.0", "long"] as const;

/** Numbers below `most`, the same ones for the same seed. */
const numbers = (seed: number) => {
  let state = seed;
  return (most: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % most;
  };
};

const madeBy = (below: (most: number) => number) => {
  const one = <T>(all: readonly [T, ...T[]]): T =>
    all[below(all.length)] ?? all[0];
  const some = <T>(make: () => T) => Array.from({ length: 1 + below(3) }, make);
  let texts = 0;
  const text = () => {
    texts += 1;
    return `text ${texts}`;
  };

  const fields = (depth: number) =>
    Object.fromEntries(
      some(() => [one(["a", "b", "c"]), spec(depth - 1)] as const)
    );
  const spec = (depth: number): Spec => {
    if (depth <= 0) {
      return { kind: one(["json", "text", "text", "text", "unknown"]) };
    }
    const kind = one([
      "class",
      "list",
      "maybe",
      "nested",
      "record",
      "renamed",
      "written",
      "step",
      "step",
      "step",
      "struct",
      "struct",
      "union",
    ] as const);
    switch (kind) {
      case "list":
      case "maybe":
      case "nested":
      case "written": {
        return { kind, of: spec(depth - 1) };
      }
      case "record": {
        const names = one([
          "any",
          "any",
          "number",
          "prefixed",
          "short",
          "trimmed",
        ] as const);
        return { kind, names, of: spec(depth - 1) };
      }
      case "union": {
        const first = spec(depth - 1);
        return { kind, of: [first, one([varied(first), spec(depth - 1)])] };
      }
      case "step": {
        const from = spec(depth - 1);
        return { from, kind, to: varied(from) };
      }
      case "struct": {
        const plain = { fields: fields(depth), kind } as const;
        return below(4) === 0 ? { ...plain, rest: spec(depth - 1) } : plain;
      }
      case "class":
      case "renamed": {
        return { fields: fields(depth), kind };
      }
      // no default
    }
  };
  /** Nearly the same: a field fewer or more, one of several, or something open read as it. */
  const varied = (given: Spec): Spec => {
    if (below(4) === 0) {
      return given;
    }
    switch (given.kind) {
      case "json":
      case "unknown": {
        return spec(1);
      }
      case "text": {
        return given;
      }
      case "list":
      case "maybe":
      case "nested":
      case "written": {
        return { ...given, of: varied(given.of) };
      }
      case "record": {
        return one<Spec>([
          { ...given, names: one(["any", "short", "prefixed"] as const) },
          { ...given, of: varied(given.of) },
          { fields: { a: given.of, b: given.of }, kind: "struct" },
        ]);
      }
      case "union": {
        return one<Spec>([
          { ...given, of: given.of.toReversed() },
          { ...given, of: given.of.map(varied) },
        ]);
      }
      case "step": {
        return varied(given.to);
      }
      case "class":
      case "renamed":
      case "struct": {
        const entries = Object.entries(given.fields);
        const fewer = Object.fromEntries(entries.slice(1));
        const changed = Object.fromEntries(
          entries.map(([name, each]) => [name, varied(each)])
        );
        return one<Spec>([
          { fields: fewer, kind: "struct", rest: { kind: "text" } },
          { fields: changed, kind: "struct" },
          ...(entries.length > 1
            ? [
                { fields: fewer, kind: "struct" } as const,
                {
                  kind: "union",
                  of: [
                    { fields: fewer, kind: "struct" },
                    { fields: given.fields, kind: "struct" },
                  ],
                } as const,
              ]
            : []),
        ]);
      }
      // no default
    }
  };

  /** A call of it, with a field too many here and there. */
  const call = (given: Spec): Json => {
    const more = (known: Readonly<Record<string, Json>>): Json =>
      below(6) === 0 ? { [one(CALLED)]: text(), ...known } : known;
    switch (given.kind) {
      case "json":
      case "unknown": {
        return one<Json>([text(), { a: text(), b: text() }, [text()]]);
      }
      case "text": {
        return text();
      }
      case "list": {
        return some(() => call(given.of));
      }
      case "written": {
        return JSON.stringify(call(given.of));
      }
      case "maybe": {
        return { _tag: "Some", value: call(given.of) };
      }
      case "nested": {
        return call(given.of);
      }
      case "record": {
        return more(
          Object.fromEntries(some(() => [one(CALLED), call(given.of)] as const))
        );
      }
      case "union": {
        return call(given.of[below(given.of.length)] ?? { kind: "text" });
      }
      case "step": {
        return call(one([given.from, given.to]));
      }
      case "class":
      case "renamed":
      case "struct": {
        const { fields: all, kind, rest } = given;
        const known = Object.fromEntries(
          Object.entries(all)
            .filter(() => below(5) > 0)
            .map(([name, each]) => [
              kind === "renamed" ? `${name}_sent` : name,
              call(each),
            ])
        );
        return more(
          rest === undefined ? known : { [one(CALLED)]: call(rest), ...known }
        );
      }
      // no default
    }
  };
  return { call, spec };
};

const partOf = (schema: Schema.Top) => Schema.make<Part>(schema.ast);

const schemaOf = (given: Spec): Part => {
  switch (given.kind) {
    case "json": {
      return Schema.Json;
    }
    case "unknown": {
      return Schema.Unknown;
    }
    case "text": {
      return Schema.String;
    }
    case "list": {
      return Schema.Array(schemaOf(given.of));
    }
    case "written": {
      return partOf(Schema.fromJsonString(schemaOf(given.of)));
    }
    case "maybe": {
      return partOf(Schema.Option(schemaOf(given.of)));
    }
    case "nested": {
      return takesOnly(schemaOf(given.of));
    }
    case "record": {
      return partOf(Schema.Record(NAMES[given.names], schemaOf(given.of)));
    }
    case "union": {
      return Schema.Union(given.of.map(schemaOf));
    }
    case "step": {
      return partOf(
        schemaOf(given.from).pipe(
          Schema.decodeTo(
            schemaOf(given.to),
            SchemaTransformation.passthrough({ strict: false })
          )
        )
      );
    }
    case "class":
    case "renamed":
    case "struct": {
      const fields = Object.fromEntries(
        Object.entries(given.fields).map(([name, each]) => [
          name,
          Schema.optionalKey(schemaOf(each)),
        ])
      );
      if (given.kind === "class") {
        return partOf(Schema.Class<object>("Any")(fields));
      }
      if (given.kind === "renamed") {
        const sent = Object.keys(fields).map((name) => [name, `${name}_sent`]);
        return partOf(
          Schema.Struct(fields).pipe(
            Schema.encodeKeys(Object.fromEntries(sent))
          )
        );
      }
      return partOf(
        given.rest === undefined
          ? Schema.Struct(fields)
          : Schema.StructWithRest(Schema.Struct(fields), [
              Schema.Record(Schema.String, schemaOf(given.rest)),
            ])
      );
    }
    // no default
  }
};

/** What a function gets: a class may be among it. */
type Read = typeof Schema.Unknown.Type;

const textsIn = (value: Read): readonly string[] => {
  if (Predicate.isString(value)) {
    // Also those in a text that holds JSON.
    return value.match(/text \d+/gu) ?? [];
  }
  return Predicate.isObject(value) || Array.isArray(value)
    ? Object.values(value).flatMap(textsIn)
    : [];
};

/** What `takesOnly` does with some calls of random schemas, and which it takes with a loss. */
const tried = (seed: number, schemas: number) => {
  const { call, spec } = madeBy(numbers(seed));
  const count = { lossy: 0, refused: 0, taken: 0, thrown: 0 };
  const lost: string[] = [];
  for (let at = 0; at < schemas; at += 1) {
    const given: Spec = { fields: { part: spec(3) }, kind: "struct" };
    const made = Result.try(() => {
      const struct = schemaOf(given);
      return {
        plain: Schema.decodeUnknownResult(Schema.toCodecJson(struct)),
        take: Schema.decodeUnknownResult(takesOnly(struct)),
      };
    });
    if (Result.isFailure(made)) {
      count.thrown += 1;
      continue;
    }
    for (let nth = 0; nth < 4; nth += 1) {
      const sent = call(given);
      const isWhole = (read: Read) => {
        const texts = new Set(textsIn(read));
        return textsIn(sent).every((each) => texts.has(each));
      };
      const read = made.success.plain(sent);
      const taken = made.success.take(sent);
      if (Result.isSuccess(read) && !isWhole(read.success)) {
        count.lossy += 1;
      }
      if (Result.isFailure(taken)) {
        count.refused += 1;
      } else {
        count.taken += 1;
        if (!isWhole(taken.success)) {
          lost.push(`${JSON.stringify(given)} of ${JSON.stringify(sent)}`);
        }
      }
    }
  }
  return { count, lost };
};

test("no call of a random schema is taken with a loss", () => {
  const { count, lost } = tried(20_261_224, 500);
  assert.deepEqual(lost.slice(0, 3), []);
  // Enough of each, or this would show nothing.
  assert.ok(
    Object.values(count).every((times) => times > 50),
    JSON.stringify(count)
  );
});
