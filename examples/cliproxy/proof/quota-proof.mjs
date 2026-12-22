import "iii-effect/private";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { socketDoor } from "../src/team/managed.ts";
import { proxyDatabase } from "./proxy-audit-live.ts";
import { send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { ordinaryConfig } from "./team-ordinary-sidecar.ts";
import { directory, vaultFixture } from "./team-vault-fixture.ts";

const [root, kind] = process.argv.slice(2);
const candidate = kind === "candidate";

const proof = Effect.gen(function* () {
  const dir = yield* directory;
  const sql = yield* SqlClient.SqlClient;
  const config = {
    ...ordinaryConfig(dir, ["one", "two", "zed"]),
    // The writer's own vault stand-in holds two records. The sidecar reads
    // its three from the driver.
    accounts: ["one", "two"],
    proxySocket: `${root}/proxy`,
    credentials: Redacted.make(readFileSync(`${root}/key`, "utf8")),
  };
  const active = yield* owner(config, yield* vaultFixture, 1);
  const socket = `${dir}/models`;
  const failed = yield* socketDoor(socket, async () => true).open(active.door);
  // Account one still shows a full balance. The second request follows the
  // session to the account that served the first.
  for (let n = 0; n < 2; n += 1) {
    const reply = yield* Effect.raceFirst(
      send(socket, "claude-sonnet-4-6", "caller"),
      failed
    );
    assert.equal(reply.status, 200);
  }
  const [{ body }] = yield* sql`SELECT body FROM gateway_route_state`;
  const state = JSON.parse(body);
  const turns =
    yield* sql`SELECT (turn->>'status') || ' ' || (turn->>'final') AS turn
      FROM gateway_outbox ORDER BY 1`;
  const summary = {
    holds: state.active.length,
    charged: state.settled.map((c) => `${c.bucket} ${c.amount}`).toSorted(),
    resting: state.cooldowns.map((c) => c.account),
    pins: state.pins.map((p) => p.account),
    turns: turns.map((t) => t.turn),
  };
  console.log(`RESULT ${kind} managed state ${JSON.stringify(summary)}`);
  assert.deepEqual(summary, {
    holds: 0,
    charged: ["two-five_hour 2", "two-seven_day 2"],
    resting: ["one"],
    pins: ["two"],
    turns: [
      candidate ? "denied false" : "throttled false",
      "ok true",
      "ok true",
    ].toSorted(),
  });
});
await Effect.runPromise(
  proof.pipe(
    Effect.scoped,
    Effect.provide(proxyDatabase),
    Effect.timeout(30_000)
  )
);
process.exit(0);
