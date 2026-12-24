// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesOf } from "./lines.ts";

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
const place_id = [{ place_id: "ChIJother" }];

const cases: readonly Case[] = [
  fields(
    contracts.shareList,
    contracts.describeShareList,
    { name: "Rome" },
    { name: "Rome, ".repeat(12) },
    { account, name: [{ name: "Paris" }] }
  ),
  fields(
    contracts.writeReview,
    contracts.describeWriteReview,
    { place_id: "ChIJk", rating: 4 },
    { text: "Quiet in the morning. ".repeat(30) },
    {
      account,
      place_id,
      rating: [{ rating: 1 }],
      text: [{ text: "Loud" }, { text: "" }],
    }
  ),
  fields(
    contracts.uploadPhoto,
    contracts.describeUploadPhoto,
    { image_url: "https://example.com/a.jpg", place_id: "ChIJk" },
    {},
    {
      account,
      image_url: [{ image_url: "https://example.com/b.jpg" }],
      place_id,
    }
  ),
  fields(
    contracts.suggestEdit,
    contracts.describeSuggestEdit,
    { change: "Closed on Mondays" },
    { change: "Closed on Mondays. ".repeat(30) },
    { account, change: [{ change: "Closed for good" }], place_id }
  ),
  fields(
    contracts.bookPlace,
    contracts.describeBookPlace,
    { place_id: "ChIJk", time: "2026-12-29T19:00:00+01:00" },
    {},
    {
      account,
      party_size: [{ party_size: 4 }],
      place_id,
      time: [{ time: "2026-12-29T20:00:00+01:00" }],
    }
  ),
  fields(
    contracts.shareLocation,
    contracts.describeShareLocation,
    { with: "bo@example.com" },
    {},
    {
      account,
      minutes: [{ minutes: 60 }],
      with: [{ with: "cy@example.com" }],
    }
  ),
  fields(
    contracts.reportIncident,
    contracts.describeReportIncident,
    { kind: "crash", location: { latitude: 48.86, longitude: 2.34 } },
    {},
    {
      account,
      kind: (["slowdown", "closure", "speed-check", "hazard"] as const).map(
        (kind) => ({ kind })
      ),
      location: [
        { location: { latitude: 48.87, longitude: 2.34 } },
        { location: { latitude: 48.86, longitude: 2.35 } },
      ],
    }
  ),
];

test("every function that asks the person is gone through here", () => {
  const asking = Object.values(contracts).flatMap((each) =>
    Predicate.isObject(each) &&
    "approvalDescribe" in each &&
    each.approvalDescribe !== undefined
      ? [String(each.id)]
      : []
  );
  assert.deepEqual(
    [...new Set(cases.map(({ id }) => id))].toSorted(),
    asking.toSorted()
  );
});

for (const [at, { id: ofId, lines, missing }] of cases.entries()) {
  const id = `${ofId} (${at + 1})`;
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
