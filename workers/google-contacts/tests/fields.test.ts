// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesAsAsked, linesOf } from "./approvals.ts";

interface Case {
  readonly id: string;
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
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
    toldOtherwise: async () =>
      await toldOtherwise({
        calls: [plain],
        contract,
        describe,
        lines: async (calls) => await linesAsAsked(describe, calls),
      }),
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
const png = (more: string) =>
  Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    Buffer.from(more),
  ]).toString("base64");

const COUNTESS = "Augusta Ada King-Noel, Countess of Lovelace";
const LONG = Array.from({ length: 3 }, () => COUNTESS).join(" ");
const PAIR = {
  names: ["Ada", "Bo"],
  resource_names: ["people/c1", "people/c2"],
};
const ADA = {
  known_by: "ada@example.com",
  name: "Ada",
  resource_name: "people/c1",
};
const PAIRS = {
  account,
  names: [
    { names: ["Ada", "Cy"] },
    { names: ["Cy", "Bo"] },
    { names: ["Ada", { known_by: "bo@example.com" }] },
    { names: ["Ada", null] },
  ],
  resource_names: [
    { resource_names: ["people/c1", "people/c3"] },
    { resource_names: ["people/c3", "people/c2"] },
  ],
};

const cases: readonly Case[] = [
  fields(
    contracts.replacePhoto,
    contracts.describeReplacePhoto,
    { name: "Ada Lovelace", photo: png("a"), resource_name: "people/c7" },
    { name: "Ada ".repeat(20) },
    {
      account,
      name: [
        { name: "Bo" },
        { name: { known_by: "bo@example.com" } },
        { name: null },
      ],
      photo: [{ photo: png("abcd") }, { photo: "/9j/4AAQSkZJ" }],
      // Two contacts may be called the same.
      resource_name: [{ resource_name: "people/c8" }],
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
  fields(
    contracts.deletePerson,
    contracts.describeDeletePerson,
    { name: "Ada", resource_name: "people/c1" },
    { name: LONG },
    {
      account,
      name: [
        { name: "Bo" },
        { name: { known_by: "bo@example.com" } },
        { name: null },
      ],
      resource_name: [{ resource_name: "people/c2" }],
    }
  ),
  fields(
    contracts.deletePhoto,
    contracts.describeDeletePhoto,
    { name: "Ada", resource_name: "people/c1" },
    { name: LONG },
    {
      account,
      name: [
        { name: "Bo" },
        { name: { known_by: "bo@example.com" } },
        { name: null },
      ],
      resource_name: [{ resource_name: "people/c2" }],
    }
  ),
  fields(
    contracts.deletePeople,
    contracts.describeDeletePeople,
    { contacts: [ADA] },
    { contacts: [{ ...ADA, name: LONG }] },
    {
      account,
      contacts: [
        { contacts: [{ ...ADA, name: "Bo" }] },
        { contacts: [{ ...ADA, name: null }] },
        { contacts: [{ ...ADA, known_by: "cy@example.com" }] },
        // Known by nothing else, two of one name are told apart by their ids.
        { contacts: [{ ...ADA, known_by: null }] },
        {
          contacts: [{ ...ADA, known_by: null, resource_name: "people/c2" }],
        },
        { contacts: [ADA, { ...ADA, resource_name: "people/c2" }] },
      ],
    }
  ),
  fields(
    contracts.mergePeople,
    contracts.describeMergePeople,
    PAIR,
    { names: ["Ada", COUNTESS] },
    PAIRS
  ),
  fields(
    contracts.deleteGroup,
    contracts.describeDeleteGroup,
    {
      member_count: 12,
      name: "Friends",
      resource_name: "contactGroups/a1",
    },
    { name: LONG },
    {
      account,
      delete_contacts: [
        { delete_contacts: true, member_count: 1, members: ["people/c1"] },
      ],
      member_count: [{ member_count: 1 }, { member_count: null }],
      // Ids say nothing to a person: the line says how many go, and the worker holds the deletion to
      // these.
      members: [],
      name: [{ name: "Family" }, { name: null }],
      // Google lets no two labels of a person have one name, so it is known by that.
      resource_name: [],
    }
  ),
  fields(
    contracts.emptyTrash,
    contracts.describeEmptyTrash,
    {},
    {},
    {
      account,
      resource_names: [
        { resource_names: ["people/c1"] },
        { resource_names: ["people/c1", "people/c2"] },
      ],
    }
  ),
  fields(
    contracts.undoChanges,
    contracts.describeUndoChanges,
    { to: "2026-12-01T09:00:00Z" },
    {},
    { account, to: [{ to: "2026-12-02T09:00:00Z" }] }
  ),
  fields(
    contracts.deleteOtherContacts,
    contracts.describeDeleteOtherContacts,
    { resource_names: ["otherContacts/c1"] },
    {},
    {
      account,
      resource_names: [
        { resource_names: ["otherContacts/c2"] },
        { resource_names: ["otherContacts/c1", "otherContacts/c2"] },
      ],
    }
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

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  // What always refuses says so of every call, whatever its input takes.
  const refusing = new Set(
    Object.values(contracts).flatMap((one) =>
      Predicate.hasProperty(one, "refuses") &&
      Predicate.isString(one.refuses) &&
      "id" in one
        ? [one.id]
        : []
    )
  );
  const held = cases.filter(({ id }) => !refusing.has(id));
  assert.equal(held.length, 6);
  const problems = await Promise.all(
    held.map(async (one) => await one.toldOtherwise())
  );
  // A field it does not take is refused by the function itself, after its input: engine-field.test.ts.
  assert.deepEqual(
    problems.flat().filter((problem) => !problem.includes('"a_stranger"')),
    []
  );
});
