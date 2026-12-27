import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { release } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { aliases } from "../src/aliases.ts";
import { encodeCapture } from "../src/capture-layout.ts";
import { readings } from "../src/collector.ts";
import { openIncidents } from "../src/incidents.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { pageStatus } from "../src/page-status.ts";
import { readGauges, readPageStatus, readProject } from "../src/queries.ts";
import { tick, timed } from "./support/monitor-history.ts";
import {
  first,
  fixture,
  health,
  held,
  provider,
  slot,
  start,
  time,
  unknown,
} from "./support/notice-pool.ts";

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
