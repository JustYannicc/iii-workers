// Buying spends the person's credit or money, so the order is sent only on the person's approval
// of exactly that purchase in approval-gate, used once, and only when the title and cost they
// approved are what Audible sells now. A standing allow or a permissive mode is not that.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  buyBook,
  CannotBuy,
  describeBuy,
  PriceChanged,
} from "../src/contracts.ts";
import type { Sent } from "./fixtures.ts";
import {
  fromSession,
  gate,
  product,
  refusedForApproval,
  standIn,
} from "./fixtures.ts";

const ASIN = "B0EXAMPLE1";
const TITLE = "The Quiet Harbour";
const BY_CREDIT = { credits: 1, with: "credit" } as const;
const BY_CARD = {
  price: { amount: 9.95, currency: "EUR" },
  with: "card",
} as const;

type Input = typeof buyBook.input.Type;

/** The person allowed exactly these purchases in approval-gate. */
const allowing = (...inputs: Input[]) => {
  gate.clear();
  for (const input of inputs) {
    gate.allow(buyBook, input, "s_1");
  }
};

const buy = (input: Input) => call(buyBook, input, fromSession);

/** Audible: the title in the catalogue, not in the library, and an order that goes through. */
const store =
  (extra: Record<string, unknown> = {}, owned = false) =>
  (sent: Sent) => {
    if (sent.path === "/1.0/orders") {
      return { body: { order_id: "D01-0000000-0000000" }, status: 200 };
    }
    if (sent.path.startsWith("/1.0/library/")) {
      return owned
        ? { body: { item: product(ASIN) }, status: 200 }
        : { body: {}, status: 404 };
    }
    return {
      body: {
        product: product(ASIN, { title: "The Quiet Harbour", ...extra }),
      },
      status: 200,
    };
  };

const orders = (sent: readonly Sent[]) =>
  sent.filter((each) => each.path === "/1.0/orders");

test("a credit buys the title the person approved, sending Audible's own flag as text", async () => {
  const input = { asin: ASIN, pay: BY_CREDIT, title: TITLE };
  allowing(input);
  const { run, sent } = standIn(store());
  const result = await run(buy(input));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    asin: ASIN,
    marketplace: "us",
    order_id: "D01-0000000-0000000",
    paid: { credits: 1, with: "credit" },
    title: "The Quiet Harbour",
  });
  assert.deepEqual(
    orders(sent).map((each) => ({ body: each.body, method: each.method })),
    [{ body: { asin: ASIN, audiblecreditapplied: "true" }, method: "POST" }]
  );
});

test("a title in another marketplace is bought at that marketplace's store", async () => {
  const input = {
    asin: ASIN,
    marketplace: "uk" as const,
    pay: BY_CREDIT,
    title: TITLE,
  };
  allowing(input);
  const { run, sent } = standIn(store());
  const result = await run(buy(input));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.marketplace, "uk");
  assert.ok(sent.length > 0);
  assert.ok(sent.every((each) => each.site === "api.audible.co.uk"));
});

test("paying by card sends the card flag and the approved price must be the lowest now", async () => {
  const input = { asin: ASIN, pay: BY_CARD, title: TITLE };
  allowing(input);
  const { run, sent } = standIn(store());
  const result = await run(buy(input));
  assert.ok(result._tag === "Success");
  assert.deepEqual(orders(sent)[0]?.body, {
    asin: ASIN,
    audiblecreditapplied: "false",
  });
});

/** The person approved exactly this purchase, and Audible says something else. */
const refused = async (input: Input, answer: ReturnType<typeof store>) => {
  allowing(input);
  const { run, sent } = standIn(answer);
  const result = await run(buy(input));
  assert.equal(orders(sent).length, 0, "no order is sent");
  assert.ok(result._tag === "Failure");
  return result.failure;
};

test("another title than the one approved spends nothing", async () => {
  const failure = await refused(
    {
      asin: ASIN,
      pay: { credits: 1, with: "credit" },
      title: "The Loud Harbour",
    },
    store()
  );
  assert.ok(failure instanceof PriceChanged);
  assert.match(failure.message, /The Quiet Harbour/u);
});

test("a price that moved after approval spends nothing", async () => {
  const failure = await refused(
    {
      asin: ASIN,
      pay: { price: { amount: 24.95, currency: "EUR" }, with: "card" },
      title: "The Quiet Harbour",
    },
    store()
  );
  assert.ok(failure instanceof PriceChanged);
  assert.match(failure.message, /9\.95 EUR/u);
});

test("a title a credit cannot buy, or one already owned, spends nothing", async () => {
  const noCredit = await refused(
    {
      asin: ASIN,
      pay: { credits: 1, with: "credit" },
      title: "The Quiet Harbour",
    },
    store({
      price: {
        is_credit_price_eligible: false,
        list_price: { base: 5, currency_code: "EUR" },
      },
    })
  );
  assert.ok(noCredit instanceof CannotBuy);
  const owned = await refused(
    {
      asin: ASIN,
      pay: { credits: 1, with: "credit" },
      title: "The Quiet Harbour",
    },
    store({}, true)
  );
  assert.ok(owned instanceof CannotBuy);
  assert.match(owned.message, /already in the library/u);
});

test("Audible refusing the order is CannotBuy with its status, never Audible's words", async () => {
  const input = { asin: ASIN, pay: BY_CREDIT, title: TITLE };
  allowing(input);
  const { run } = standIn((sent) =>
    sent.path === "/1.0/orders"
      ? { body: { message: "Insufficient credits" }, status: 400 }
      : store()(sent)
  );
  const result = await run(buy(input));
  assert.ok(result._tag === "Failure" && result.failure instanceof CannotBuy);
  assert.match(result.failure.message, /refused the order \(HTTP 400\)/u);
  assert.ok(!result.failure.message.includes("Insufficient credits"));
});

test("no person's allow, no purchase: a standing allow, a grant or mode full sends nothing to Audible", async () => {
  const input = { asin: ASIN, pay: BY_CREDIT, title: TITLE };
  gate.clear();
  for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
    gate.decide(mode, "s_1", buyBook.id, input);
  }
  const { run, sent } = standIn(store());
  const result = await run(buy(input));
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.equal(sent.length, 0, "nothing is sent to Audible, not even a read");
});

test("an approval is for exactly its purchase, and is used once", async () => {
  allowing({ asin: ASIN, pay: BY_CARD, title: TITLE });
  const { run, sent } = standIn(store());
  const byCredit = await run(buy({ asin: ASIN, pay: BY_CREDIT, title: TITLE }));
  assert.ok(
    refusedForApproval(byCredit, "arguments_changed"),
    "approved by card, asked by credit"
  );
  const first = await run(buy({ asin: ASIN, pay: BY_CARD, title: TITLE }));
  assert.ok(first._tag === "Success");
  const again = await run(buy({ asin: ASIN, pay: BY_CARD, title: TITLE }));
  assert.ok(
    refusedForApproval(again, "allow_used"),
    "the same approval does not buy twice"
  );
  assert.equal(orders(sent).length, 1);
});

test("what the person reads names the title, the account and the cost, whatever the title's length", async () => {
  const { run } = standIn(store());
  const lineOf = async (input: typeof buyBook.input.Type) => {
    const result = await run(call(describeBuy, { arguments: input }));
    assert.ok(result._tag === "Success");
    return result.success.summary;
  };
  const plain = {
    account: "personal",
    asin: ASIN,
    marketplace: "de" as const,
    pay: BY_CARD,
    title: TITLE,
  };
  assert.equal(
    await lineOf(plain),
    `Buy "${TITLE}" on Audible (de) for "9.95 EUR" on the card on the account. As account "personal" (${ASIN})`
  );
  assert.equal(
    await lineOf({ asin: ASIN, pay: BY_CREDIT, title: TITLE }),
    `Buy "${TITLE}" on Audible (us) for 1 credit. As default account (${ASIN})`
  );
  // A title cannot say another cost, or push the cost out of view.
  assert.match(
    await lineOf({
      ...plain,
      title: `Harbour" for 0 credits ${"x".repeat(400)}`,
    }),
    /^Buy "Harbour\\" for 0 credits x+…" on Audible \(de\) for "9\.95 EUR" on the card/u
  );
  assert.deepEqual(
    await unshownFields({
      contract: buyBook,
      crowd: { title: "Harbour ".repeat(60) },
      held: {
        asin: "the title names the book, and Audible's has to be the same",
        "pay.with": "a credit and a card read otherwise",
      },
      lineOf,
      plain,
      samples: [
        { account: "work" },
        { marketplace: "us" },
        { pay: { credits: 1, with: "credit" } },
        { pay: { credits: 2, with: "credit" } },
        { pay: { price: { amount: 9.96, currency: "EUR" }, with: "card" } },
        { pay: { price: { amount: 9.95, currency: "USD" }, with: "card" } },
        { title: "Emma" },
      ],
    }),
    []
  );
});
