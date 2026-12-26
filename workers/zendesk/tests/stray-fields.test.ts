// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. A write whose route is not built holds to it already.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { linesOfAny } from "./gate.ts";
import type { Describe } from "./gate.ts";

const fieldsOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
const STRAY = { not_a_field: "Later" };
const SAID = /it takes no field not_a_field/u;
const REFUSED = /^This will be refused: it takes no field not_a_field/u;

/** A write whose route is not built, what writes its line, and a call it takes. */
const refusing = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Describe<I> | undefined,
  call: NoInfer<I>
) => ({
  id: contract.id,
  lines: async () =>
    describe === undefined
      ? undefined
      : await linesOfAny(describe, [
          jsonOf(call),
          jsonOf({ ...call, ...STRAY }),
        ]),
  take: (more: Partial<typeof STRAY>) => {
    Schema.decodeUnknownSync(contract.input)({ ...call, ...more });
  },
});
const REFUSING = [
  refusing(contracts.createApiToken, contracts.describeCreateApiToken, {
    description: "x",
    store_as: "ZENDESK_PROOF",
  }),
  refusing(contracts.placeCall, contracts.describePlaceCall, {
    phone: "+15550100",
  }),
  refusing(
    contracts.replyToConversation,
    contracts.describeReplyToConversation,
    { id: "c1", text: "Hello" }
  ),
  refusing(contracts.changePassword, contracts.describeChangePassword, {
    password: "secret://NEW_PASSWORD",
  }),
  refusing(contracts.setUpTwoFactor, contracts.describeSetUpTwoFactor, {}),
  refusing(contracts.createOAuthClient, contracts.describeCreateOAuthClient, {
    identifier: "x",
    name: "x",
    redirect_uris: [],
    store_as: "ZENDESK_PROOF",
  }),
  refusing(
    contracts.renewOAuthClientSecret,
    contracts.describeRenewOAuthClientSecret,
    { id: 9, store_as: "ZENDESK_PROOF" }
  ),
  refusing(contracts.storeWebhookSecret, undefined, {
    id: "w1",
    store_as: "ZENDESK_PROOF",
  }),
];

const Write = Schema.Struct({ id: Schema.String, onBehalf: Schema.String });
/** The engine puts fields of its own into what it hands an observer, so what observes takes more. */
const OBSERVES = "zendesk::on-account-removed";

test("every write is gone through here", () => {
  assert.deepEqual(
    Object.values(contracts)
      .filter(Schema.is(Write))
      .map(({ id }) => id)
      .filter((id) => id !== OBSERVES)
      .toSorted(),
    [...changes, ...REFUSING].map(({ id }) => id).toSorted()
  );
});

for (const one of REFUSING) {
  test(`${one.id} refuses a field it does not take, and its line says which`, async () => {
    one.take({});
    assert.throws(() => {
      one.take(STRAY);
    }, SAID);
    const lines = await one.lines();
    if (lines !== undefined) {
      const [taken = "", stray = ""] = lines;
      assert.notEqual(taken, "");
      assert.doesNotMatch(taken, /refused/u);
      assert.match(stray, REFUSED);
    }
  });
}

for (const one of changes) {
  test(`${one.id} refuses a field it does not take, and its line says which`, async () => {
    const lines = await one.linesWith((input) => [
      { ...fieldsOf(input), ...STRAY },
    ]);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.match(line, REFUSED);
    }
  });
}
