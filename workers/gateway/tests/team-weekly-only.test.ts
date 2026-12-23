// What the proxy sends for made-up provider answers, from the draft of a
// declaration to the stored reading. examples/cliproxy holds its real output
// to the same file (weekly_only_test.go), so both ends meet here.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { initializeAdminAudit } from "events/admin";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { test, vi } from "vitest";
import { initialize, readings } from "watch/collector";

import { proxyClient } from "../src/proxy/client.ts";
import { makeRouter } from "../src/routing/router.ts";
import { makeStore } from "../src/routing/store.ts";
import { sampleCheckedQuota } from "../src/team/checked-quota-sampling.ts";
import { draftInventory } from "../src/team/draft-inventory.ts";
import {
  agrees,
  decodeInventory,
  proxyInventoryBytes,
} from "../src/team/operator-inventory.ts";
import type { OperatorInventory } from "../src/team/quota-expectations.ts";
import { postgres } from "./team-postgres.ts";

const steps = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ name: Schema.String, snapshot: Schema.Unknown })
    )
  )
)(
  readFileSync(
    new URL(
      "../../../examples/cliproxy/testdata/weekly-only.json",
      import.meta.url
    ),
    "utf-8"
  )
);
const slots = [
  { account: "one", provider: "claude", service: false, inactive: false },
  { account: "two", provider: "codex", service: false, inactive: false },
];

// The proxy's clock was fixed. Move one reply to the present.
const replyAt = (name: string, now: number) => {
  const step = steps.find((s) => s.name === name);
  assert.ok(step);
  const text = JSON.stringify(step.snapshot);
  const at = Number(/"observedAt":(?<at>\d+)/u.exec(text)?.groups?.at);
  assert.ok(at);
  return text.replaceAll(
    /"(?<name>observedAt|resetAt)":(?<time>\d+)/gu,
    (_, field: string, time: string) => `"${field}":${Number(time) - at + now}`
  );
};

test("a plan without a five-hour limit reaches storage only while the declaration matches", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "week-"));
  const socket = path.join(dir, "proxy");
  const key = randomBytes(32).toString("hex");
  const file = (name: string, value: string | Uint8Array) => {
    const target = path.join(dir, name);
    writeFileSync(target, value, { mode: 0o600 });
    return target;
  };
  let reply = "";
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(reply);
  });
  vi.stubEnv("POOL_NAME", "example");
  vi.stubEnv("POOL_WATCH_ALIAS_FILE", file("alias", randomBytes(32)));
  const env = {
    POOL_NAME: "example",
    POOL_PROXY_SOCKET: socket,
    POOL_PROXY_KEY_FILE: file("key", key),
    POOL_ACCOUNTS_FILE: file("accounts", JSON.stringify(slots)),
  };
  server.listen(socket);
  await once(server, "listening");
  const client = proxyClient(socket, key, slots);
  const draft = async (name: string) => {
    const now = Date.now();
    reply = replyAt(name, now);
    const { text } = await draftInventory(env, now - 1000, now + 600_000);
    return decodeInventory(JSON.parse(text));
  };
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* createLeaseTable;
        const token = yield* acquire("example", randomUUID(), 60_000);
        const options = {
          ...token,
          check: check(token),
          key: Redacted.make(randomUUID()),
          inventory: Effect.fail("sampling only" as const),
          maxQueue: 2,
          maxWaitMs: 1000,
          pinMs: 1000,
          maxAgeMs: 60_000,
        };
        const router = makeRouter(options);
        yield* router.initialize;
        yield* initializeAdminAudit;
        yield* initialize;
        const clock = yield* TestClock.make();
        let last = 0;
        const sample = (name: string, declaration: OperatorInventory) =>
          Effect.gen(function* sampleOnce() {
            last = Math.max(Date.now(), last + 1);
            reply = replyAt(name, last);
            yield* clock.setTime(last);
            const got = yield* Effect.promise(
              async () =>
                await client.snapshot(
                  AbortSignal.timeout(5000),
                  proxyInventoryBytes
                )
            );
            yield* sampleCheckedQuota(
              token,
              {
                config: { pool: token.pool, slots, maxAgeMs: 60_000 },
                current: makeStore(options).current,
                router,
                operatorInventory: true,
                declaration: Effect.succeed(declaration),
                inventory: agrees(declaration, got.inventory, got.capabilities)
                  ? Effect.succeed(got.inventory)
                  : Effect.fail("mismatch"),
                capabilities: Effect.succeed(got.capabilities),
              },
              "regular"
            ).pipe(Effect.provideService(Clock.Clock, clock));
            const [row] = yield* readings(last, last);
            assert.ok(row);
            return row;
          });
        const balances = (row: Effect.Success<ReturnType<typeof sample>>) =>
          row.routes.map((r) => [
            r.provider,
            r.healthy,
            ...r.windows.map((w) => [w.claudeWindow, w.periodMs, w.remaining]),
          ]);
        const week = 604_800_000;
        const session = 18_000_000;

        const weekly = yield* Effect.promise(
          async () => await draft("week only")
        );
        assert.deepEqual(
          weekly.accounts.map((a) =>
            "unsupported" in a ? undefined : [a.claudeWindows, a.codexWindows]
          ),
          [
            [["seven_day"], undefined],
            [undefined, ["secondary"]],
          ]
        );
        const first = yield* sample("week only", weekly);
        assert.deepEqual(balances(first), [
          ["claude", true, ["seven_day", week, 6000]],
          ["codex", true, [undefined, week, 7500]],
        ]);
        const moved = yield* sample("week only, listed second", weekly);
        assert.deepEqual(balances(moved), [
          ["claude", true, ["seven_day", week, 5500]],
          ["codex", true, [undefined, week, 7000]],
        ]);
        const buckets = (row: typeof first) =>
          row.routes.map((r) => r.windows.at(-1)?.bucket);
        assert.deepEqual(buckets(moved), buckets(first));

        const both = yield* Effect.promise(
          async () => await draft("both limits")
        );
        assert.ok(both.accounts.every((a) => !("codexWindows" in a)));
        const full = yield* sample("both limits", both);
        assert.deepEqual(balances(full), [
          [
            "claude",
            true,
            ["five_hour", session, 0],
            ["seven_day", week, 5000],
          ],
          ["codex", true, [undefined, session, 0], [undefined, week, 6500]],
        ]);
        assert.deepEqual(buckets(full), buckets(first));

        // Someone has to review a plan that gains or loses the limit.
        for (const [name, declaration] of [
          ["both limits", weekly],
          ["week only", both],
        ] as const) {
          const refused = yield* sample(name, declaration);
          assert.equal(refused.unavailable, true);
          assert.deepEqual(refused.routes, []);
        }
        // No balance while the proxy still remembers the empty session.
        for (const declaration of [weekly, both]) {
          const held = yield* sample(
            "week only after an exhausted session",
            declaration
          );
          assert.deepEqual(balances(held), [
            ["claude", false],
            ["codex", false],
          ]);
          assert.ok(held.routes.every((r) => r.unavailable === true));
        }
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
