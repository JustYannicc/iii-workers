// Who gets an account and where an alarm goes: an address with a letter of another alphabet says so,
// and a phone number stands as it is.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import type { Example } from "atlassian/testing";
import { Schema } from "effect";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { byHand, examples } from "./examples.ts";
import { lineOf } from "./lines-of.ts";

const NONE = "no call has an address";
/** A line as `unmarkedAddresses` asks for it. */
const answered = async (line: string | undefined) =>
  await Promise.resolve(line ?? "");
const PHONE = /\+1 555 010 0000/gu;
const readCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);
/** A call that tells by mail wherever its example does by phone. */
const byMail = (call: Given): Given =>
  readCall(JSON.stringify(call).replaceAll(PHONE, "ada@example.com"));

test("every address in a call is said with what is odd about it", async () => {
  const generated = Object.entries<Example | readonly Example[]>(examples).map(
    ([key, example]) => {
      const id = `jira-service-management::${key}`;
      return {
        contract:
          functions.contracts.find((one) => one.id === id) ?? assert.fail(id),
        example,
        key,
        shown: (call: Given) => functions.lineOf(id, call),
      };
    }
  );
  const written = Object.entries(BY_HAND).map(([key, { asked }]) => ({
    contract: asked.contract,
    example:
      Object.entries<Example | readonly Example[]>(byHand).find(
        ([one]) => one === key
      )?.[1] ?? assert.fail(key),
    key,
    shown: asked.shown,
  }));
  const all = [...generated, ...written];
  const found = await Promise.all(
    all.map(
      async ({ contract, example, shown }) =>
        await unmarkedAddresses({
          calls: [example].flat().map(({ call }) => byMail(call)),
          contract,
          lineOf: async (input) => await answered(shown(input)),
        })
    )
  );
  assert.deepEqual(
    found.flat().filter((problem) => !problem.endsWith(NONE)),
    []
  );
  assert.deepEqual(
    all
      .flatMap(({ key }, at) => (found[at]?.length === 0 ? [key] : []))
      .toSorted(),
    [
      "api::create-customer",
      "api::invite-customer",
      "customers::create",
      "ops::contacts-create",
      "ops::create-notification-rule",
      "ops::create-notification-rule-step",
      "ops::update-1",
      "ops::update-notification-rule",
      "ops::update-notification-rule-step",
    ]
  );
});

test("the contact there is now says what is odd about its address, whatever is done to it", () => {
  const names = { contact: "email ada@ex\u0430mple.com" };
  for (const [key, body] of [
    ["ops::activate", {}],
    ["ops::deactivate", {}],
    ["ops::update-1", { body: { to: "ada@example.com" } }],
  ] as const) {
    assert.match(
      lineOf(key, { id: "c-1", names, ...body }),
      / own contact "email ada@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
    );
  }
});

test("a phone number stands without a word behind it", () => {
  assert.equal(
    lineOf("ops::update-1", {
      body: { to: "+1 555 010 0001" },
      id: "c-1",
      names: { contact: "sms +1 555 010 0000" },
    }),
    'Change this account\'s own contact "sms +1 555 010 0000" to "+1 555 010 0001". Whoever has that gets the alarms. As default account'
  );
});
