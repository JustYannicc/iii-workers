// Buying spends money, so it runs only on a person's recorded allow of that very call and quote in
// approval-gate. Each way a call can reach it without one is refused, and nothing is sent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  buy,
  NeedsAnotherRoute,
  NotThroughApproval,
} from "../src/contracts.ts";
import { fromAgent, luma, ok, SESSION } from "./fixtures.ts";
import type { HeldCall } from "./fixtures.ts";

const price = { amount: 2500, currency: "usd", is_flexible: false };

const quoted = {
  event_id: "evt-A1",
  event_name: "Winter meetup",
  quantity: 2,
  quote: "q-1",
  start_at: "2099-01-15T18:00:00.000Z",
  ticket_type: { id: "ttype-Paid", name: "Standard" },
  total: { ...price, amount: 5000 },
  unit_price: price,
};

/** approval-gate's record of a buy call, with the decision it carries, if any. */
const record = (
  over: {
    readonly decision?: string;
    readonly quote?: string;
    readonly amount?: number;
  } = {}
): HeldCall => ({
  arguments_excerpt: {
    ...quoted,
    quote: over.quote ?? quoted.quote,
    total: { ...quoted.total, amount: over.amount ?? quoted.total.amount },
  },
  function_id: buy.id,
  session_id: SESSION,
  ...(over.decision === undefined
    ? {}
    : { decision: { outcome: over.decision } }),
});

const refusedWithoutApproval = async (
  held: readonly HeldCall[],
  metadata: typeof fromAgent | undefined
) => {
  const { run, sent } = luma(ok({}), { held });
  const result = await run(
    metadata === undefined ? call(buy, quoted) : call(buy, quoted, metadata)
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotThroughApproval
  );
  assert.equal(result.failure.quote, "q-1");
  assert.deepEqual(sent, []);
};

await test("a call the gate merely holds, the person not having decided, does not buy", async () => {
  // Stock approval-gate's record: the call and its arguments, no decision.
  await refusedWithoutApproval([record()], fromAgent);
});

await test("a standing approve-always grant does not buy: the call arrives unheld", async () => {
  // The grant came from an earlier call the person allowed; this call is not held at all.
  await refusedWithoutApproval(
    [record({ decision: "allow", quote: "q-earlier" })],
    fromAgent
  );
});

await test("a session in full mode does not buy: the gate lets the call through without a person", async () => {
  await refusedWithoutApproval([], fromAgent);
});

await test("a direct call outside an agent's turn does not buy", async () => {
  await refusedWithoutApproval([record({ decision: "allow" })], undefined);
});

await test("a decision for another total, or a denial, does not buy", async () => {
  await refusedWithoutApproval(
    [record({ amount: 4000, decision: "allow" }), record({ decision: "deny" })],
    fromAgent
  );
});

await test("a person's recorded allow of this very quote passes, and then needs Luma's checkout page", async () => {
  const { run, sent } = luma(ok({}), { held: [record({ decision: "allow" })] });
  const result = await run(call(buy, quoted, fromAgent));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.deepEqual(sent, []);
});
