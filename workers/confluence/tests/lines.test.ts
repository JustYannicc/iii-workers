// What the person asked about a call reads: every field of every function that asks shows in its
// line, and nothing a function does not take gets past it.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { unshownFields } from "atlassian/testing";
import { Schema } from "effect";
import { toldOtherwise } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { byHand, examples } from "./examples.ts";

/** Fields that have one value only: any other refuses the call, so there is nothing to show. */
const FIXED = [
  "api-v1::add-restrictions: body.0.restrictions.group.results.0.type",
  "api-v1::add-restrictions: body.0.restrictions.user.0.type",
  "api-v1::create-content-template: body.body.storage.representation",
  "api-v1::create-content-template: body.labels.0.prefix",
  "api-v1::create-content-template: body.templateType",
  "api-v1::create-private-space: body.description.plain.representation",
  "api-v1::create-space: body.description.plain.representation",
  "api-v1::publish-legacy-draft: body.status",
  "api-v1::publish-legacy-draft: body.type",
  "api-v1::publish-legacy-draft: status",
  "api-v1::publish-shared-draft: body.status",
  "api-v1::publish-shared-draft: body.type",
  "api-v1::publish-shared-draft: status",
  "api-v1::restore-content-version: body.operationKey",
  "api-v1::update-attachment-properties: body.type",
  "api-v1::update-content-template: body.body.storage.representation",
  "api-v1::update-content-template: body.labels.0.prefix",
  "api-v1::update-content-template: body.space.key",
  "api-v1::update-content-template: body.templateType",
  "api-v1::update-restrictions: body.0.restrictions.group.results.0.type",
  "api-v1::update-restrictions: body.0.restrictions.user.0.type",
  "api-v1::update-space: body.description.plain.representation",
  "api::create-page: body.subtype",
  "api::create-space: body.description.representation",
  "api::post-database-classification-level: body.status",
  "api::post-whiteboard-classification-level: body.status",
  "api::put-database-classification-level: body.status",
  "api::put-whiteboard-classification-level: body.status",
];
const REFUSED = " was only tried with a value it does not take; give another";

test("every field a generated function takes shows in the line the person reads", () => {
  assert.deepEqual(
    [...new Set(unshownFields(functions, examples))].toSorted(),
    FIXED.map((field) => `${field}${REFUSED}`)
  );
});

test("every field a function written by hand takes shows in the line too", () => {
  const all = Object.entries(BY_HAND);
  assert.deepEqual(
    unshownFields(
      {
        contracts: all.map(([, { asked }]) => asked.contract),
        lineOf: (id: string, given: Given) =>
          all
            .find(([key]) => id === `confluence::${key}`)?.[1]
            .asked.shown(given),
        marks: Object.fromEntries(all.map(([key, { mark }]) => [key, mark])),
      },
      byHand
    ),
    []
  );
});

/**
 * Functions whose line is not held to a field nobody takes inside another one yet. The list only shrinks: one
 * that is held comes off.
 */
const NOT_HELD_WITHIN = ["confluence::attachments::upload"];
const asGiven = Schema.decodeUnknownSync(Schema.JsonObject);

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const generated = functions.contracts.flatMap((contract) => {
    const [key, found] =
      Object.entries(examples).find(([name]) =>
        contract.id.endsWith(`::${name}`)
      ) ?? [];
    const describe = functions.lines.find(
      ({ id }) => id === `${contract.id}::describe`
    );
    return key === undefined || describe === undefined
      ? []
      : [
          {
            calls: [found ?? []].flat().map(({ call }) => call),
            contract,
            describe,
            lines: (calls: readonly Schema.Json[]) =>
              calls.map(
                (given) => functions.lineOf(contract.id, asGiven(given)) ?? ""
              ),
          },
        ];
  });
  const written = Object.entries(BY_HAND).map(([key, { asked }]) => ({
    calls: Object.entries(byHand)
      .filter(([name]) => name === key)
      .flatMap(([, found]) => [found].flat().map(({ call }) => call)),
    contract: asked.contract,
    describe: asked.line,
    lines: (calls: readonly Schema.Json[]) =>
      calls.map((given) => asked.shown(asGiven(given))),
  }));
  assert.equal(generated.length, Object.keys(examples).length);
  const problems = await Promise.all(
    [...generated, ...written].map(async (one) => ({
      id: one.contract.id,
      problems: await toldOtherwise(one),
    }))
  );
  const wrong = problems.filter((one) => one.problems.length > 0);
  assert.deepEqual(wrong.map(({ id }) => id).toSorted(), NOT_HELD_WITHIN);
  assert.ok(
    wrong
      .flatMap((one) => one.problems)
      .every((problem) =>
        problem.includes("takes a call the person reads is refused")
      )
  );
});
