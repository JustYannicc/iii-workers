// Addresses and slots: which postcode the shop is asked for and as whom, and which days come back.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { test } from "vitest";
import type { json } from "web-sessions/contracts";

import { swissDay } from "../src/catalogue.ts";
import { listAddresses, listSlots, NotFound } from "../src/contracts.ts";
import { labelOf, toAddresses } from "../src/migros/delivery.ts";
import { makeShop } from "../stand-in/shop.ts";
import type { Shop } from "../stand-in/shop.ts";
import { eventOf, throughShop, TODAY, withShop } from "./fixtures.ts";

const ADDRESSES = "/retentionapi/public/web/v1/customers/addresses";
const CUSTOMER = "/delivery-timeslot/public/web/v1/delivery-timeslots";
const VISITOR = "/delivery-timeslot/public/web/guest/v1/delivery-timeslots";

/** A call's answer, and what the shop was asked for it: as whom, where and with which query. */
const asking = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  shop: Shop = makeShop({ today: TODAY })
) => {
  const asked: (typeof json.input.Type)[] = [];
  const result = await withShop(() => call(spec, input), {
    webSessions: throughShop(shop, asked),
  });
  return {
    asked: asked.map(({ account, guest, path, query }) => ({
      as: guest === true ? "a visitor" : (account ?? "the default account"),
      path,
      query,
    })),
    result,
  };
};

const JUNE_2 = { days: 1, from: "2099-06-02" } as const;

test("addresses come with the one deliveries go to as the default, and no name", async () => {
  const { asked, result } = await asking(listAddresses, { account: "home" });
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success.addresses, [
    {
      default: false,
      id: "addr2",
      label: "Office Lane 2, 8001 Sampletown",
      zip: "8001",
    },
    {
      default: true,
      id: "addr1",
      label: "Example Street 1, 8000 Sampletown",
      zip: "8000",
    },
  ]);
  assert.deepEqual(asked, [
    {
      as: "home",
      path: ADDRESSES,
      query: { billingOnly: "false", deliveryOnly: "false" },
    },
  ]);
});

const at = (
  uid: string,
  marks: {
    readonly billing?: boolean;
    readonly contact?: boolean;
    readonly delivery?: boolean;
  } = {}
) => ({
  ...marks,
  postalAddress: { city: "Sampletown", streetName: "Lane", zipCode: "8000" },
  uid,
});

const chosen = (...given: Parameters<typeof toAddresses>[0]) =>
  toAddresses(given).flatMap((each) => (each.default ? [each.id] : []));

test("with no address marked for delivery the default is the contact one, else the billing one, else the lowest id", () => {
  assert.deepEqual(
    chosen(at("a"), at("b", { contact: true }), at("c", { delivery: true })),
    ["c"]
  );
  assert.deepEqual(
    chosen(at("a"), at("b", { billing: true }), at("c", { contact: true })),
    ["c"]
  );
  assert.deepEqual(chosen(at("a"), at("b", { billing: true })), ["b"]);
  assert.deepEqual(chosen(at("b"), at("c"), at("a")), ["a"]);
});

test("a street the shop keeps turned around is written as it is said", () => {
  const labels = ["Gare, Rue de la", "Eglise, Rue de l' ", "Lane"].map(
    (streetName) =>
      labelOf({
        city: "Sampletown",
        streetName,
        streetNumber: 3,
        zipCode: 8000,
      })
  );
  assert.deepEqual(labels, [
    "Rue de la Gare 3, 8000 Sampletown",
    "Rue de l'Eglise 3, 8000 Sampletown",
    "Lane 3, 8000 Sampletown",
  ]);
});

test("an address and a postcode together are refused, neither being ignored", async () => {
  const { asked, result } = await asking(listSlots, {
    address: "addr2",
    zip: "8000",
  });
  assert.equal(result._tag, "Failure");
  assert.deepEqual(asked, []);
});

test("a postcode without an account is asked as a visitor, who is told no fee", async () => {
  const { asked, result } = await asking(listSlots, { ...JUNE_2, zip: "8001" });
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success.slots[0], {
    end: "2099-06-02T10:00:00",
    id: "2099060208",
    start: "2099-06-02T08:00:00",
  });
  assert.deepEqual(asked, [
    { as: "a visitor", path: VISITOR, query: { zip: "8001" } },
  ]);
});

test("a postcode with an account is asked as the account, with its fees and no address read", async () => {
  const { asked, result } = await asking(listSlots, {
    ...JUNE_2,
    account: "home",
    zip: "8001",
  });
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.slots[0]?.fee, 990);
  assert.deepEqual(asked, [
    { as: "home", path: CUSTOMER, query: { zip: "8001" } },
  ]);
});

for (const [what, named, zip] of [
  ["the default address", {}, "8000"],
  ["the address named", { address: "addr2" }, "8001"],
] as const) {
  test(`without a postcode the slots are those of ${what}`, async () => {
    const { asked, result } = await asking(listSlots, {
      ...JUNE_2,
      ...named,
    });
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.slots.length, 3);
    assert.deepEqual(asked.at(-1), {
      as: "the default account",
      path: CUSTOMER,
      query: { zip },
    });
  });
}

test("an address the account does not have is NotFound, and no slot is asked for", async () => {
  const { asked, result } = await asking(listSlots, {
    ...JUNE_2,
    address: "addr9",
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof NotFound);
  assert.deepEqual(
    asked.map(({ path }) => path),
    [ADDRESSES]
  );
});

test("only the days asked for come back, though the shop answers all it plans", async () => {
  const { result } = await asking(listSlots, {
    days: 2,
    from: "2099-06-03",
    zip: "8000",
  });
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    [...new Set(result.success.slots.map(({ start }) => start.slice(0, 10)))],
    ["2099-06-03", "2099-06-04"]
  );
});

test("without days they are the seven from today in Switzerland", async () => {
  const today = swissDay(Date.now());
  const { result } = await asking(
    listSlots,
    { zip: "8000" },
    makeShop({ today })
  );
  assert.ok(result._tag === "Success", String(result));
  const days = new Set(
    result.success.slots.map(({ start }) => start.slice(0, 10))
  );
  assert.equal(days.size, 7);
  assert.equal([...days][0], today);
});

test("a day that does not exist is refused before the shop is asked", async () => {
  const { asked, result } = await asking(listSlots, {
    from: "2099-02-30",
    zip: "8000",
  });
  assert.equal(result._tag, "Failure");
  assert.deepEqual(asked, []);
});

test("the codes the shop gives its slots go on the wide event, since nobody knows what they mean", async () => {
  const result = await withShop((world) =>
    call(listSlots, { ...JUNE_2, zip: "8000" }).pipe(
      Effect.map(() => eventOf(world, listSlots.id))
    )
  );
  assert.ok(result._tag === "Success", String(result));
  assert.partialDeepStrictEqual(result.success[0], {
    slots: { codes: ["STAND_IN"], listed: 42 },
  });
});
