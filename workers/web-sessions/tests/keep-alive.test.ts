// The hourly keep-alive says a failure once per change, and counts it: an account it cannot check
// is never swallowed into silence, nor said again every hour.
import assert from "node:assert/strict";

import { Effect, Logger, Schema } from "effect";
import { call, sayOnChange } from "iii-effect";
import { afterAll, test } from "vitest";

import { register, signIn } from "../src/contracts.ts";
import { harness, sweepNow } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  SEED,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

/** What a sweep's wide event says: its warnings, and what it counted. */
const Sweep = Schema.Struct({
  requestLogs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ level: Schema.String, message: Schema.String })
    )
  ),
  web: Schema.Struct({ unavailable: Schema.Int }),
});

const site = await startStandIn();
const vault = { SHOP_CODE: SEED, SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = {
  one_time_code: "secret://SHOP_CODE",
  password: "secret://SHOP_PW",
  username: "secret://SHOP_USER",
};

test("a check that fails is said once per change across sweeps, and counted as unavailable", async () => {
  const h = harness({ settings: { keep_alive_hours: 0 }, vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* call(signIn, { account: "personal", login, site: "stand-in" });
      // The site goes away: every check of the account fails the same way.
      yield* Effect.promise(async () => {
        await site.close();
      });
      yield* call(sweepNow, {});
      yield* call(sweepNow, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const sweeps = h.events
    .filter((e) => e.action === "web-sessions::sweep-now")
    .map((e) => Schema.decodeUnknownSync(Sweep)(e));
  assert.deepEqual(
    sweeps.map(
      (e) =>
        (e.requestLogs ?? []).filter(
          (l) =>
            l.level === "warn" &&
            l.message.startsWith("checking stand-in/personal")
        ).length
    ),
    [1, 0],
    "said on the first sweep, not again on the second"
  );
  assert.deepEqual(
    sweeps.map((e) => e.web.unavailable),
    [1, 1],
    "counted on both"
  );
});

test("a key that went well in between is said again on its next failure", async () => {
  const warnings: string[] = [];
  const counted = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") {
      warnings.push(String(message));
    }
  });
  await Effect.runPromise(
    Effect.gen(function* sayings() {
      yield* sayOnChange("k", "down");
      yield* sayOnChange("k", "down");
      yield* sayOnChange("k", "slow");
      yield* sayOnChange("k", undefined);
      yield* sayOnChange("k", "slow");
    }).pipe(Effect.provide(Logger.layer([counted])))
  );
  assert.deepEqual(warnings, [
    "k failed: down",
    "k failed: slow",
    "k failed: slow",
  ]);
});

afterAll(async () => {
  await site.close().catch(() => {});
});
