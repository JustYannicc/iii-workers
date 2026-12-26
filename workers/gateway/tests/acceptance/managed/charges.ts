import { Schema } from "effect";

import type { Run } from "./context.ts";
import type { Logical } from "./drill-lib.ts";

const RouteStateSchema = Schema.Struct({
  active: Schema.Array(Schema.JsonObject),
  cooldowns: Schema.Array(
    Schema.Struct({ account: Schema.String, retryAt: Schema.Int })
  ),
  settled: Schema.Array(
    Schema.Struct({
      bucket: Schema.String,
      amount: Schema.Int,
      unit: Schema.Literals(["tokens", "requests", "micros", "basis_points"]),
    })
  ),
});

// The fixture holds provider readings constant. A later reading could fold
// earlier charges into the provider balance and hide an incorrect delta.
export const chargeChecks = (run: Run) => {
  const expected = new Map<string, number>();
  return async (label: string, request?: Logical) => {
    const state = Schema.decodeUnknownSync(RouteStateSchema)(
      await run.routeState()
    );
    const sent =
      request?.transmissions.filter((tx) => tx.outcome !== "rejected_429") ??
      [];
    for (const tx of sent) {
      const bucket = `${tx.account}-requests`;
      expected.set(bucket, (expected.get(bucket) ?? 0) + 1);
    }
    const actual = new Map<string, number>();
    for (const entry of state.settled) {
      if (entry.unit === "requests") {
        // Running totals, oldest first, so the last one is the whole amount.
        actual.set(entry.bucket, entry.amount);
      }
    }
    run.check(
      `${label}: quota by account matches consuming attempts`,
      sent.length === (request ? 1 : 0) &&
        actual.size === expected.size &&
        [...expected].every(
          ([bucket, amount]) => actual.get(bucket) === amount
        ) &&
        state.active.length === 0,
      {
        expected: Object.fromEntries(expected),
        actual: Object.fromEntries(actual),
        holds: state.active.length,
      }
    );
    const refusal = request?.transmissions.find(
      (tx) => tx.outcome === "rejected_429"
    );
    if (refusal) {
      run.check(
        "the rejected account got a cooldown",
        state.cooldowns.some((entry) => entry.account === refusal.account),
        { account: refusal.account }
      );
    }
  };
};
