// What a write replaces: every sentence of openapi/replaces.json is in the description of its
// function, every sentence of ours among them and marked as ours, and what the generator makes of a
// description. Whether replaces.json has all that Atlassian's documents say is not held here: the
// documents are not in the repository, and the generator knows only the words it looks for.
import assert from "node:assert/strict";

import { test } from "vitest";

import held from "../openapi/replaces.json" with { type: "json" };
import sources from "../openapi/sources.json" with { type: "json" };
import { heldByHand, OURS, replacesOf } from "../scripts/replaces.ts";
import type { ByHand, Ours } from "../scripts/replaces.ts";
import { describedBy } from "../src/api.ts";
import { tables } from "../src/tables.ts";

const all = new Map<
  string,
  {
    readonly description: string;
    readonly effect: string;
    readonly key: string;
  }
>(
  Object.values(tables).flatMap((table) =>
    table.operations.map(
      (operation) =>
        [
          `${table.document} ${operation.method} ${operation.path}`,
          {
            description: describedBy(table, operation),
            effect: operation.effect,
            key: `${table.segment}::${operation.name}`,
          },
        ] as const
    )
  )
);
const described = (key: string) =>
  [...all.values()].find((each) => each.key === key)?.description ??
  assert.fail(key);

test("every sentence on what a write replaces is in the description of its function", () => {
  let count = 0;
  for (const [document, operations] of Object.entries(held)) {
    for (const [address, sentences] of Object.entries(operations)) {
      const found =
        all.get(`${document} ${address}`) ??
        assert.fail(`${document} ${address} is no function`);
      assert.equal(found.effect, "write", address);
      assert.ok(sentences.length > 0, address);
      for (const each of sentences) {
        assert.ok(found.description.includes(each), `${address}: ${each}`);
      }
      count += 1;
    }
  }
  assert.ok(count > 50, `${count} operations`);
});

test("what we say by hand is in the description of its function, marked as ours", () => {
  let count = 0;
  for (const { document, ours } of sources.documents) {
    const byAddress: Readonly<Record<string, Ours>> = ours ?? {};
    for (const [address, { says }] of Object.entries(byAddress)) {
      const found =
        all.get(`${document} ${address}`) ??
        assert.fail(`${document} ${address} is no function`);
      assert.ok(
        found.description.includes(` ${OURS} ${says} Atlassian's `),
        address
      );
      count += 1;
    }
  }
  assert.ok(count > 20, `${count} sentences`);
  assert.match(
    described("api::update-comment"),
    /^Update comment\. In our words: Atlassian does not say what becomes of `visibility`/u
  );
  assert.match(
    described("api::replace-custom-field-option"),
    /^Replace custom field options\. In our words: It takes the option off every issue that has it/u
  );
  assert.doesNotMatch(
    described("api-v1::copy-page"),
    /page will be copied and replace/u
  );
});

test("whoever calls reads what goes, and which function changes one alone", () => {
  assert.match(
    described("agile::update-sprint"),
    /^Update sprint\. .*Any fields not present in the request JSON will be set to null\. Atlassian's PUT /u
  );
  assert.match(
    described("api::set-actors"),
    /replacing all existing actors\. To add actors to the project without overwriting the existing list, use Add actors to project role\./u
  );
  assert.match(
    described("api::update-permission-scheme"),
    /overwriting all existing grants\. Sending an empty list will remove all permission grants/u
  );
  // Confluence's document says of adding labels what another operation does.
  assert.match(
    described("api-v1::add-labels-to-content"),
    /Does not modify the existing labels\. Atlassian's/u
  );
  // A function without such a word says no more than before.
  assert.match(described("api::add-vote"), /^Add vote Atlassian's POST /u);
});

const read = (description: string, byHand?: ByHand) =>
  replacesOf({ description }, "PUT /thing", byHand);

test("the sentences are taken as they are, without links and stars, and code is not cut", () => {
  assert.deepEqual(
    read(
      "Sets a thing.\n\n *  It is overwriting *all existing* ones, see [Other](#api-other).\n *  It needs the right to.\n\n**Note:** Omitting `a` answers `No. Send it.` and clears `b`."
    ),
    [
      "It is overwriting all existing ones, see Other.",
      "Omitting `a` answers `No. Send it.` and clears `b`.",
    ]
  );
  assert.deepEqual(read("Sets a thing for a project."), []);
  assert.deepEqual(replacesOf({}, "PUT /thing"), []);
});

test("other words for what goes are known too", () => {
  for (const each of [
    "All options are reset to their defaults.",
    "Fields without a value are unset.",
    "Existing values are lost.",
    "It discards the draft.",
    "Values are dropped.",
    "Fields left out are deleted.",
    "Values not specified will be blank.",
    "Fields that aren't included in the request go.",
    "What was there will be overridden.",
    "Overrides any existing value.",
    "The lead is removed.",
    "It will not be in the previous one anymore.",
    "To take it off, set it to `null`.",
    "The default is restored.",
  ]) {
    assert.deepEqual(read(`Sets a thing. ${each}`), [each]);
  }
  assert.deepEqual(read("Sets a thing. The theme cannot be overridden."), []);
});

const BESIDE = "The `a` parameter was sunset, and replaced with `b`.";

test("a word of replacing that is left out stops the run, unless a person said what it is about", () => {
  const aside = { about: "A field has another name.", sentences: [BESIDE] };
  assert.throws(() => read(BESIDE), /PUT \/thing: .*is left out/u);
  assert.deepEqual(read(BESIDE, { aside }), []);
  // A second one beside it is not covered by what was said of the first.
  assert.throws(
    () =>
      read(`${BESIDE} This API is deprecated and overwrites all grants.`, {
        aside,
      }),
    /overwrites all grants\." is left out/u
  );
  assert.throws(
    () => read(`${BESIDE} It replaces all of them.`, { aside }),
    /says what the call replaces now; take it out of aside/u
  );
  assert.throws(
    () => read("Sets a thing.", { aside }),
    /no longer says "The `a` parameter.*correct aside/u
  );
});

test("a sentence of ours comes last, and stands for one that misleads as long as that is there", () => {
  const ours = { says: "A list takes the place of the one there is." };
  const marked = `${OURS} ${ours.says}`;
  assert.deepEqual(read("Sets a thing.", { ours }), [marked]);
  // What is left out beside it has to be named too.
  assert.throws(() => read(BESIDE, { ours }), /is left out/u);
  assert.deepEqual(read(BESIDE, { ours: { ...ours, insteadOf: [BESIDE] } }), [
    marked,
  ]);
  assert.deepEqual(read("It clears `b`\n\nand more", { ours }), [
    "It clears `b`.",
    marked,
  ]);
  const instead = {
    ours: { ...ours, insteadOf: ["Replaces the options of a thing."] },
  };
  assert.deepEqual(read("Replaces the options of a thing.", instead), [marked]);
  assert.throws(
    () => read("Replaces the options.", instead),
    /no longer says "Replaces the options of a thing\."/u
  );
});

test("a description that sends to another operation stops the run, also beside other words", () => {
  const see = "See `DELETE /pages/{id}/permissions` for filter semantics.";
  assert.throws(
    () => read(`It removes all of them. ${see}`),
    /sends to another operation/u
  );
  assert.throws(
    () => read(see, { ours: { says: "Without a filter all go." } }),
    /sends to another operation/u
  );
  assert.deepEqual(
    read(see, {
      ours: { insteadOf: [see], says: "Without a filter all go." },
    }),
    [`${OURS} Without a filter all go.`]
  );
});

test("what is said by hand of an address that is no write stops the run", () => {
  const writes = new Set(["PUT /thing"]);
  heldByHand("things", ["PUT /thing"], writes);
  assert.throws(() => {
    heldByHand("things", ["PUT /other"], writes);
  }, /things: PUT \/other is no write/u);
});
