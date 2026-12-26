import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { aliases } from "../src/aliases.ts";
import { encodeCapture } from "../src/capture-layout.ts";
import { capture, initialize, readings } from "../src/collector.ts";
import { dispatchOne } from "../src/dispatch.ts";
import { openIncidents } from "../src/incidents.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { setup } from "../src/monitor.ts";
import { pageStatus } from "../src/page-status.ts";
import { readGauges, readPageStatus, readProject } from "../src/queries.ts";
import {
  directory,
  healthFile,
  pool,
  tick,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const db = await startPostgres();
afterAll(async () => {
  await db.close();
  rmSync(directory, { recursive: true, force: true });
});
const provider = "codex";
const target = {
  channel: "CTEST",
  owner: "Operations",
  providers: [provider],
  functionId: "slack::chat::post-message" as const,
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/runbook",
};
const first = "a".repeat(64);
const second = "b".repeat(64);
// Keep the twelve-hour check away from Monday's digest boundary and
// exercise reminder deadlines beyond the database receipt clock.
const start = Date.parse("2035-01-03T12:00Z");
const time = (i: number) => start + i * 60_000;
const slot = { provider, account: "private-slot" };
const route = (observedAt: number) => ({
  ...slot,
  model: "model",
  aliases: [],
  maxStreams: 2,
  restriction: null,
  billing: "quota" as const,
  connected: true,
  healthy: true,
  observedAt,
  windows: [
    {
      observedAt,
      limit: 100,
      remaining: 99,
      resetAt: observedAt + 3_600_000,
      shared: false,
      bucket: "balance",
      unit: "tokens" as const,
      kind: "quota" as const,
      periodMs: 3_600_000,
      cadence: "fixed" as const,
    },
  ],
});
const held = (occurrence: string) => ({
  status: "unavailable",
  hold: { kind: "needs_reconciliation" as const, occurrence },
});
const unknown = {
  status: "unavailable",
  unavailableReason: "writer_unconfirmed" as const,
};

const fixture = async () => {
  const copy = await db.clone();
  onTestFinished(async () => {
    await copy.close();
  });
  const messages: string[] = [];
  const receiver = testLayer({
    name: "watch",
    intercept: ({ payload }) => {
      const post = Schema.decodeUnknownSync(
        Schema.Struct({ text: Schema.String })
      )(payload);
      if (!post.text.includes("Service checks for week")) {
        messages.push(post.text);
      }
      return Effect.succeed({
        ok: true,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  const connect = Effect.gen(function* connect() {
    const token = yield* acquire(pool, randomUUID(), 60_000);
    const config = {
      token,
      healthFile,
      delivery: target,
      policy: {
        annualLimit: null,
        weekStartsOn: 1,
        zone: "UTC",
        otherMonthlyUsd: 0,
        prices: [],
      },
    };
    yield* setup(config);
    // Without a state the account is no longer in the inventory.
    const sample = (
      i: number,
      state: { status: string } | null,
      pair:
        | boolean
        | { status: string; provider?: string; remaining?: number } = false
    ) =>
      Effect.gen(function* recordSample() {
        const at = time(i);
        const r = route(at);
        const {
          status,
          remaining = 99,
          ...named
        } = pair === true || pair === false ? { status: "unavailable" } : pair;
        const peer = { account: "peer", provider, ...named };
        const routes = [
          ...(state ? [r, { ...r, model: "other" }] : []),
          ...(pair === false
            ? []
            : [
                {
                  ...r,
                  ...peer,
                  windows: r.windows.map((w) => ({
                    ...w,
                    bucket: "peer-balance",
                    remaining,
                  })),
                },
              ]),
        ];
        const capabilities = [
          ...(state ? [{ ...slot, ...state, observedAt: at }] : []),
          ...(pair === false
            ? []
            : [
                {
                  ...peer,
                  ...(pair === true ? held(second) : { status }),
                  observedAt: at,
                },
              ]),
        ];
        yield* timed(
          at,
          capture(routes, { charges: [], streams: [] }, capabilities, "regular")
        );
        yield* tick(config, at + 15_000);
      });
    const send = dispatchOne(token, target).pipe(Effect.provide(receiver));
    return { sample, send, token, config };
  });
  const client = pgliteClient(copy);
  await Effect.runPromise(
    Effect.gen(function* bootstrap() {
      yield* createLeaseTable;
      yield* initialize;
      yield* ledger;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
      yield* sql`CREATE TABLE access_enrollment(team text, at_ms bigint, enrolled integer)`;
      yield* sql`INSERT INTO access_enrollment VALUES ('team',0,1)`;
    }).pipe(Effect.provide(client))
  );
  return { client, connect, messages };
};

test("a writer timeout with a cached healthy balance records unknown and opens no incident", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* timeout() {
      const { sample } = yield* connect;
      yield* sample(0, unknown);
      const [stored] = yield* readings(start, start);
      assert.equal(stored?.routes.length, 2);
      for (const r of stored?.routes ?? []) {
        assert.equal(r.unavailable, true);
        assert.equal(r.connected, false);
        assert.equal(r.healthy, false);
        assert.deepEqual(r.windows, []);
        assert.equal(r.hold, undefined);
      }
      assert.deepEqual(yield* openIncidents, []);
      const gauges = yield* timed(start, readGauges);
      assert.equal(gauges.providers[0]?.state, "unavailable");
      assert.deepEqual(gauges.providers[0]?.accounts, {
        measured: 0,
        unknown: 1,
      });
      yield* sample(1, { status: "unavailable" });
      assert.deepEqual(
        (yield* openIncidents).map((i) => i.kind),
        ["readings"]
      );
    }).pipe(Effect.provide(client))
  );
});

test("an open disconnect gets new reconciliation guidance without affecting a serving peer", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* existingDisconnect() {
      const { sample, send } = yield* connect;
      yield* sample(0, { status: "disconnected" });
      yield* send;
      yield* send;
      assert.equal(messages.length, 1);
      assert.doesNotMatch(messages[0] ?? "", /Reconcile/u);
      yield* sample(1, held(first));
      yield* send;
      assert.equal(messages.length, 2);
      assert.match(
        messages[1] ?? "",
        /Disconnect it with pools admin disconnect/u
      );
      assert.equal((yield* openIncidents).length, 1);
      yield* sample(2, { status: "connected" }, true);
      const page = pageStatus(yield* timed(time(2), readPageStatus()));
      assert.equal(page.providers[0]?.paid, 2);
      assert.equal(page.providers[0]?.healthy, 1);
      const plan = yield* timed(time(2), readProject({ teamSizes: [] }));
      assert.equal(plan.stages[0]?.providers[0]?.healthy, 1);
      assert.equal(
        (yield* timed(time(2), readGauges)).providers[0]?.state,
        "unavailable"
      );
    }).pipe(Effect.provide(client))
  );
});

test("one renewal notice survives repeated ticks, receipts and takeover, then says once that the account is back", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* lifecycle() {
      const original = yield* connect;
      yield* original.sample(0, held(first), true);
      yield* tick(original.config, time(0) + 16_000);
      for (let i = 0; i < 3; i += 1) {
        yield* original.send;
      }
      assert.equal(messages.length, 2);
      const page = pageStatus(yield* timed(start, readPageStatus()));
      assert.equal(page.providers[0]?.healthy, 0);
      assert.equal(page.providers[0]?.paid, 2);
      assert.deepEqual(
        page.incidents.map((i) => i.kind),
        ["disconnected", "disconnected"]
      );
      assert.doesNotMatch(
        JSON.stringify(page),
        /private-slot|peer|occurrence|reconcil/u
      );
      const gauges = yield* timed(start, readGauges);
      assert.equal(gauges.providers[0]?.state, "unavailable");
      const plan = yield* timed(start, readProject({ teamSizes: [] }));
      const current = plan.stages[0]?.providers[0];
      assert.equal(current?.healthy, 0);
      assert.equal(current?.additional, null);
      yield* release(original.token);
      const next = yield* connect;
      for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 360, 361, 720, 721]) {
        yield* next.sample(i, held(first), true);
        yield* next.send;
      }
      assert.equal(messages.length, 2);
      yield* next.sample(722, unknown);
      yield* next.sample(723, { status: "disconnected" });
      yield* next.send;
      assert.equal(messages.length, 2);
      yield* next.sample(724, held("c".repeat(64)));
      yield* next.send;
      assert.equal(messages.length, 3);
      for (const text of messages) {
        assert.match(
          text,
          /Disconnect it with pools admin disconnect, then sign in again at https:\/\/example.org\/sign-in/u
        );
        assert.doesNotMatch(text, /private-slot|peer|occurrence|[a-f0-9]{64}/u);
      }
      for (const i of [725, 726, 727]) {
        yield* next.sample(i, { status: "connected" });
        yield* next.send;
        assert.equal(
          (yield* openIncidents).filter((x) => x.kind === "disconnected")
            .length,
          i === 727 ? 1 : 2
        );
      }
      assert.equal(messages.length, 4);
      assert.match(messages[3] ?? "", /RECOVERED[^\n]*reconnected/u);
      yield* next.sample(728, held("d".repeat(64)));
      yield* next.send;
      assert.equal(messages.length, 5);
    }).pipe(Effect.provide(client))
  );
});

const withdrawn = {
  status: "unavailable",
  hold: { kind: "admin_disconnected" as const },
};

test("the sign-out that starts a repair is quiet, and the new sign-in is told", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* repair() {
      const { sample, send } = yield* connect;
      // The renewal is under way, then lost, then repaired.
      yield* sample(0, unknown);
      yield* send;
      assert.equal(messages.length, 0);
      yield* sample(1, held(first));
      yield* send;
      yield* sample(2, withdrawn);
      yield* sample(3, withdrawn);
      for (const i of [4, 5, 6]) {
        yield* send;
        assert.equal(messages.length, 1);
        yield* sample(i, { status: "connected" });
      }
      yield* send;
      assert.equal(messages.length, 2);
      assert.match(messages[1] ?? "", /RECOVERED[^\n]*reconnected/u);
      assert.deepEqual(yield* openIncidents, []);
    }).pipe(Effect.provide(client))
  );
});

test("a lost account that nobody signs in again closes quietly after a day", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* abandoned() {
      const { sample, send } = yield* connect;
      yield* sample(0, held(first));
      yield* send;
      yield* sample(1439, withdrawn);
      assert.equal((yield* openIncidents).length, 1);
      yield* sample(1441, withdrawn);
      yield* send;
      assert.deepEqual(yield* openIncidents, []);
      assert.equal(messages.length, 1);
    }).pipe(Effect.provide(client))
  );
});

const health = async () =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ healthy: Schema.Boolean }))
  )(await readFile(healthFile, "utf-8"));

test("a renewal under way excuses its own account alone", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* excused() {
      const { sample } = yield* connect;
      yield* sample(0, unknown, { status: "connected" });
      assert.deepEqual(yield* openIncidents, []);
      assert.equal((yield* Effect.promise(health)).healthy, true);
      yield* sample(1, unknown, { status: "unavailable" });
      assert.deepEqual(
        (yield* openIncidents).map((i) => i.kind),
        ["readings"]
      );
      assert.equal((yield* Effect.promise(health)).healthy, false);
    }).pipe(Effect.provide(client))
  );
});

test.each(["an empty peer", "no peer, beside another provider"])(
  "a renewal under way does not hide that its provider has nothing left: %s",
  async (left) => {
    const { client, connect } = await fixture();
    await Effect.runPromise(
      Effect.gen(function* outage() {
        const { sample } = yield* connect;
        const status = "connected";
        yield* left === "an empty peer"
          ? sample(0, unknown, { status, remaining: 0 })
          : sample(0, unknown, { status, provider: "claude" });
        assert.deepEqual(
          (yield* openIncidents).map((i) => [i.provider, i.kind]),
          [[provider, "readings"]]
        );
        assert.equal((yield* Effect.promise(health)).healthy, false);
      }).pipe(Effect.provide(client))
    );
  }
);

test.each([provider, "claude"])(
  "a lost account that leaves the inventory during its repair closes quietly after a day, beside %s",
  async (beside) => {
    const { client, connect, messages } = await fixture();
    await Effect.runPromise(
      Effect.gen(function* removed() {
        const { sample, send } = yield* connect;
        const peer = { status: "connected", provider: beside };
        yield* sample(0, held(first), peer);
        yield* send;
        yield* sample(1, withdrawn, peer);
        yield* sample(1439, null, peer);
        assert.equal((yield* openIncidents).length, 1);
        yield* sample(1441, null, peer);
        yield* send;
        assert.deepEqual(yield* openIncidents, []);
        assert.equal(messages.length, 1);
      }).pipe(Effect.provide(client))
    );
  }
);

test("an unrecognized hold stays out of capacity and cannot raise a sign-in alarm", async () => {
  const { client, connect } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* futureHold() {
      const { config } = yield* connect;
      const sql = yield* SqlClient.SqlClient;
      const names = yield* aliases;
      const row = {
        provider,
        account: names.account(provider, slot.account),
        billing: "quota" as const,
        model: "model",
        observedAt: start,
        maxStreams: 2,
        connected: false,
        healthy: false,
        windows: [],
        streams: 0,
        hold: { kind: "future" },
      };
      const payload = encodeCapture({
        regular: true,
        at: start,
        routes: [row],
      });
      const proof = names.order.seal(start, payload, [0]);
      yield* sql`INSERT INTO watch_readings(at_ms,payload,proof) VALUES (${start},${payload},${proof})`;
      const monitor = monitorReadings(yield* readings(start, start), start);
      assert.equal(monitor.status.providers[0]?.state, "disconnected");
      assert.equal(monitor.status.providers[0]?.healthy, 0);
      assert.equal(monitor.routes[0]?.hold?.kind, "future");
      yield* tick(config, start + 15_000);
      assert.deepEqual(yield* openIncidents, []);
    }).pipe(Effect.provide(client))
  );
});

test("a disconnect after a renewal notice stays quiet", async () => {
  const { client, connect, messages } = await fixture();
  await Effect.runPromise(
    Effect.gen(function* disconnected() {
      const { sample, send } = yield* connect;
      yield* sample(0, held(first));
      yield* send;
      assert.equal(messages.length, 1);
      for (let i = 1; i <= 6; i += 1) {
        yield* sample(i, withdrawn);
        yield* send;
      }
      assert.equal(messages.length, 1);
      const page = pageStatus(yield* timed(time(6), readPageStatus()));
      assert.equal(page.providers[0]?.healthy, 0);
      assert.equal(page.providers[0]?.paid, 1);
      assert.equal(page.providers[0]?.adminDisconnected, true);
      assert.doesNotMatch(JSON.stringify(page), /private-slot/u);
    }).pipe(Effect.provide(client))
  );
});
