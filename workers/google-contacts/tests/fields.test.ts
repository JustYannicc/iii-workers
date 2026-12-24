// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesOf } from "./approvals.ts";

interface Case {
  readonly id: string;
  /** Names of the input's fields that no sample gives. */
  readonly missing: () => readonly string[];
  /** The line of the call as it is, and of each sample, by what the sample gives. */
  readonly lines: (crowded: boolean) => Promise<{
    readonly plain: string;
    readonly samples: readonly (readonly [string, string])[];
  }>;
}

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** Every property a JSON schema names, at any depth. */
const propertiesOf = (schema: Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(propertiesOf);
  }
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" && isObject(value) ? Object.keys(value) : []),
    ...propertiesOf(value),
  ]);
};

const keysOf = (value: Json): readonly string[] => {
  if (isList(value)) {
    return value.flatMap(keysOf);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [key, ...keysOf(each)])
    : [];
};

/**
 * Samples for every field of a contract: each a change of `plain` whose line has to differ from
 * `plain`'s and from every other sample's. `crowd` makes the line a long one.
 */
const fields = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  plain: I,
  crowd: Partial<I>,
  samples: { readonly [K in keyof I]-?: readonly Partial<I>[] }
): Case => {
  const all = Object.values<readonly Partial<I>[]>(samples).flat();
  return {
    id: contract.id,
    lines: async (crowded) => {
      const start = crowded ? { ...plain, ...crowd } : plain;
      const [first = "", ...rest] = await linesOf(describe, [
        start,
        ...all.map((sample) => ({ ...start, ...sample })),
      ]);
      return {
        plain: first,
        samples: all.map(
          (sample, at) => [JSON.stringify(sample), rest[at] ?? ""] as const
        ),
      };
    },
    missing: () => {
      const given = new Set([...Object.keys(samples), ...keysOf(jsonOf(all))]);
      const { definitions, schema } = Schema.toJsonSchemaDocument(
        contract.input
      );
      return propertiesOf(jsonOf([schema, definitions])).filter(
        (name) => !given.has(name)
      );
    },
  };
};

const account = [{ account: "work" }];
// A contact's id says nothing to a person: they know it by its name, which the worker holds it to.
const KNOWN_BY_ITS_NAME: readonly never[] = [];
const png = (more: string) =>
  Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    Buffer.from(more),
  ]).toString("base64");

const cases: readonly Case[] = [
  fields(
    contracts.replacePhoto,
    contracts.describeReplacePhoto,
    { name: "Ada Lovelace", photo: png("a"), resource_name: "people/c7" },
    { name: "Ada ".repeat(20) },
    {
      account,
      name: [{ name: "Bo" }, { name: null }],
      photo: [{ photo: png("abcd") }, { photo: "/9j/4AAQSkZJ" }],
      resource_name: KNOWN_BY_ITS_NAME,
    }
  ),
  fields(
    contracts.addDelegate,
    contracts.describeAddDelegate,
    { email: "bo@example.com" },
    {},
    { account, email: [{ email: "cy@example.com" }] }
  ),
  fields(
    contracts.removeDelegate,
    contracts.describeRemoveDelegate,
    { email: "bo@example.com" },
    {},
    { account, email: [{ email: "cy@example.com" }] }
  ),
];

test("every function that asks the person is gone through here", () => {
  const asking = Object.values(contracts).flatMap((each) =>
    Predicate.hasProperty(each, "approvalDescribe") &&
    each.approvalDescribe !== undefined &&
    Predicate.hasProperty(each, "id")
      ? [each.id]
      : []
  );
  assert.deepEqual(cases.map(({ id }) => id).toSorted(), asking.toSorted());
});

for (const { id, lines, missing } of cases) {
  test(`${id}: every field it takes changes the line`, async () => {
    assert.deepEqual(missing(), []);
    const { plain, samples } = await lines(false);
    const seen = new Map([[plain, "the plain call"]]);
    for (const [sample, line] of samples) {
      assert.doesNotMatch(line, /refused/iu, sample);
      assert.equal(seen.get(line), undefined, `${sample} is not in: ${line}`);
      seen.set(line, sample);
    }
  });

  test(`${id}: beside a long text every field is still there, or the call is refused`, async () => {
    const { plain, samples } = await lines(true);
    for (const [sample, line] of samples) {
      assert.ok(line.length <= 256, line);
      assert.notEqual(line, plain, sample);
    }
  });
}
