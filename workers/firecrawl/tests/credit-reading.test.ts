import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { getCredits, limits } from "../src/contracts.ts";
import { creditReading, limitsLive } from "../src/credit-reading.ts";
import { getCreditsLive } from "../src/web.ts";

const observed = Date.UTC(2026, 0, 1);
test("Firecrawl reports a balance and included credits, never inferred usage or reset", () => {
  const end = "2026-02-01T00:00:00Z";
  const credits = {
    remainingCredits: 4000,
    planCredits: 3000,
    billingPeriodEnd: end,
  };
  assert.deepEqual(creditReading(credits, observed), {
    remaining: 4000,
    included: 3000,
    period_end: Date.parse(end),
    unit: "credits",
    observed_at: observed,
  });
  assert.equal(creditReading(credits, Date.parse(end)), undefined);
  assert.deepEqual(
    creditReading(
      { remainingCredits: 0, billingPeriodEnd: "unknown" },
      observed
    ),
    {
      remaining: 0,
      unit: "credits",
      observed_at: observed,
    }
  );
});

test("only Connect can reuse a credit reading and the cache never sends another request", async () => {
  const scope = crypto.randomUUID();
  const calls: unknown[] = [];
  const worker = (caller: string) =>
    serve(getCreditsLive, limitsLive).pipe(
      Layer.provideMerge(
        testLayer({
          name: "firecrawl",
          caller: { worker: caller },
          intercept: ({ functionId, payload }, proceed) => {
            if (functionId !== request.id) {
              return proceed;
            }
            calls.push(payload);
            return Effect.succeed({
              account: "primary",
              status: 200,
              limit_scope: scope,
              body: { data: { remainingCredits: 420, planCredits: 3000 } },
            });
          },
        })
      )
    );
  await Effect.runPromise(
    Effect.gen(function* read() {
      assert.deepEqual(yield* call(limits, { scope }), { readings: [] });
      assert.deepEqual(calls, []);
      const credits = yield* call(getCredits, {});
      assert.equal(credits.remaining, 420);
      const balance = yield* call(limits, { scope });
      const [reading] = balance.readings;
      assert.equal(reading?.remaining, credits.remaining);
      assert.equal(reading?.included, credits.plan);
      assert.deepEqual(yield* call(limits, { scope }), balance);
      assert.deepEqual(yield* call(limits, { scope: crypto.randomUUID() }), {
        readings: [],
      });
    }).pipe(Effect.provide(worker("connect")))
  );
  const other = await Effect.runPromise(
    call(limits, { scope }).pipe(Effect.provide(worker("other")))
  );
  assert.deepEqual(other.readings, []);
  assert.deepEqual(calls, [
    {
      method: "GET",
      service: "firecrawl",
      path: "/v2/team/credit-usage",
      report_limits: true,
    },
  ]);
});
