// Buying spends the person's credit or money, so the order is sent only when the title and cost
// the caller named are what Audible sells now, and the person approved exactly that purchase,
// once. The rules allowing it is not enough.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import type { Request } from "../src/approval.ts";
import {
  buyBook,
  CannotBuy,
  NotApproved,
  PriceChanged,
} from "../src/contracts.ts";
import type { Sent } from "./fixtures.ts";
import {
  product,
  recordedApprovals,
  spendingWhenRules,
  standIn,
} from "./fixtures.ts";

const ASIN = "B0EXAMPLE1";
const TITLE = "The Quiet Harbour";
const BY_CREDIT = { credits: 1, with: "credit" } as const;
const BY_CARD = {
  price: { amount: 9.95, currency: "EUR" },
  with: "card",
} as const;

/** A person's approval of buying the title this way, as the shared helper would record it. */
const approval = (pay: typeof buyBook.input.Type.pay): Request => ({
  arguments: { account: null, asin: ASIN, pay, title: TITLE },
  function: "audible::book::buy",
  words: "",
});

/** The worker with the rules letting purchases continue and the person having approved both ways. */
const allowed = (
  answer: Parameters<typeof standIn>[0],
  approvals: Request[] = [approval(BY_CREDIT), approval(BY_CARD)],
  used: Request[] = []
) =>
  standIn(
    answer,
    spendingWhenRules("continue", recordedApprovals(approvals, used))
  );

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

await test("a credit buys the title the person approved, sending Audible's own flag as text", async () => {
  const { run, sent } = allowed(store());
  const result = await run(
    call(buyBook, {
      asin: ASIN,
      pay: { credits: 1, with: "credit" },
      title: "The Quiet Harbour",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    asin: ASIN,
    order_id: "D01-0000000-0000000",
    paid: { credits: 1, with: "credit" },
    title: "The Quiet Harbour",
  });
  assert.deepEqual(
    orders(sent).map((each) => ({ body: each.body, method: each.method })),
    [{ body: { asin: ASIN, audiblecreditapplied: "true" }, method: "POST" }]
  );
});

await test("paying by card sends the card flag and the approved price must be the lowest now", async () => {
  const { run, sent } = allowed(store());
  const result = await run(
    call(buyBook, {
      asin: ASIN,
      pay: { price: { amount: 9.95, currency: "EUR" }, with: "card" },
      title: "The Quiet Harbour",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(orders(sent)[0]?.body, {
    asin: ASIN,
    audiblecreditapplied: "false",
  });
});

const refused = async (
  input: typeof buyBook.input.Type,
  answer: ReturnType<typeof store>
) => {
  const { run, sent } = allowed(answer);
  const result = await run(call(buyBook, input));
  assert.equal(orders(sent).length, 0, "no order is sent");
  assert.ok(result._tag === "Failure");
  return result.failure;
};

await test("another title than the one approved spends nothing", async () => {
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

await test("a price that moved after approval spends nothing", async () => {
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

await test("a title a credit cannot buy, or one already owned, spends nothing", async () => {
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

await test("Audible refusing the order is CannotBuy with its reason", async () => {
  const { run } = allowed((sent) =>
    sent.path === "/1.0/orders"
      ? { body: { message: "Insufficient credits" }, status: 400 }
      : store()(sent)
  );
  const result = await run(
    call(buyBook, {
      asin: ASIN,
      pay: { credits: 1, with: "credit" },
      title: "The Quiet Harbour",
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof CannotBuy);
  assert.match(result.failure.message, /Insufficient credits/u);
});

const refusedWhen = async (answer: "hold" | "deny") => {
  await test(`a purchase the rules ${answer} is refused and orders nothing: a hold alone never buys`, async () => {
    const { run, sent } = standIn(store(), spendingWhenRules(answer));
    const result = await run(
      call(buyBook, {
        asin: ASIN,
        pay: { credits: 1, with: "credit" },
        title: "The Quiet Harbour",
      })
    );
    assert.ok(result._tag === "Failure");
    assert.equal(sent.length, 0, "nothing is sent to Audible, not even a read");
  });
};

await refusedWhen("hold");
await refusedWhen("deny");

await test("the rules alone never buy: a standing allow without a person's approval orders nothing", async () => {
  const { run, sent } = standIn(store(), spendingWhenRules("continue"));
  const result = await run(
    call(buyBook, { asin: ASIN, pay: BY_CREDIT, title: TITLE })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotApproved);
  assert.equal(orders(sent).length, 0);
  // What the person is asked, in words: the title, who wrote it, the cost.
  assert.equal(
    result.failure.words,
    `Buy "${TITLE}" by Ada Author on Audible, for 1 credit.`
  );
});

await test("an approval is for exactly its purchase, and is used once", async () => {
  const used: Request[] = [];
  const { run, sent } = allowed(store(), [approval(BY_CARD)], used);
  const byCredit = await run(
    call(buyBook, { asin: ASIN, pay: BY_CREDIT, title: TITLE })
  );
  assert.ok(
    byCredit._tag === "Failure" && byCredit.failure instanceof NotApproved,
    "approved by card, asked by credit"
  );
  const first = await run(
    call(buyBook, { asin: ASIN, pay: BY_CARD, title: TITLE })
  );
  assert.ok(first._tag === "Success");
  const again = await run(
    call(buyBook, { asin: ASIN, pay: BY_CARD, title: TITLE })
  );
  assert.ok(
    again._tag === "Failure" && again.failure instanceof NotApproved,
    "the same approval does not buy twice"
  );
  assert.equal(orders(sent).length, 1);
  assert.equal(used.length, 1);
  assert.match(used[0]?.words ?? "", /9\.95 EUR on the card/u);
});

await test("a permissive mode never buys: every call let through, and still nothing ordered without the person's approval", async () => {
  const { run, sent } = standIn(
    store(),
    spendingWhenRules("continue", undefined, {
      reason: "the session's mode lets every call through without asking",
      rule: "mode:allow-all",
    })
  );
  const result = await run(
    call(buyBook, { asin: ASIN, pay: BY_CARD, title: TITLE })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotApproved);
  assert.equal(orders(sent).length, 0);
  assert.match(result.failure.words, /9\.95 EUR on the card/u);
});
