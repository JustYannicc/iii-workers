// The connection: where address and token come from and where the token may go, what info says,
// state changes passed to the home layer, and connecting again after a drop.
import assert from "node:assert/strict";

import { Deferred, Effect, Redacted } from "effect";
import { call, waitFor } from "iii-effect";
import { CONTRACT } from "smart-home/provider";
import type { Change } from "smart-home/shapes";
import { test } from "vitest";

import { areas, info, states } from "../src/contracts.ts";
import { NEEDS_ACCOUNT } from "../src/ha/connect.ts";
import {
  checkAddress,
  decodeMessages,
  Transport,
  webSocketTransport,
} from "../src/ha/wire.ts";
import { HA_URL, newFake, run, TOKEN } from "./fake-ha.ts";

test("info says connected, with the contract and Home Assistant's version", async () => {
  const { events, fake, result } = await run(call(info, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    connected: true,
    contract: CONTRACT,
    entities: 22,
    reason: null,
    version: "2026.12.2",
  });
  // Address and token came from the connector only, and neither is on a wide event.
  assert.deepEqual(fake.tokens, [TOKEN]);
  assert.deepEqual(fake.urls, [HA_URL]);
  const logged = JSON.stringify(events);
  assert.ok(!logged.includes(TOKEN));
  assert.ok(!logged.includes("ha.example.org"));
});

test("with no Connect account every call fails with needs_connect_account, and info says why", async () => {
  const fail = await Promise.all([
    run(call(areas, {}), { noAccount: true }),
    run(call(states, {}), { noAccount: true }),
  ]);
  for (const { fake, result } of fail) {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure._tag === "BackendFailed", result.failure._tag);
    assert.equal(result.failure.code, NEEDS_ACCOUNT);
    assert.equal(result.failure.backend, "home-assistant");
    assert.equal(fake.connections, 0);
    // Connect was asked, for this service, and answered no account.
    assert.ok(fake.asked.includes("home-assistant"));
  }
  // Once Connect has answered (a call failed for it), info says why.
  const { result } = await run(
    Effect.gen(function* afterAnAnswer() {
      yield* Effect.result(call(areas, {}));
      return yield* call(info, {});
    }),
    { noAccount: true }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.connected, false);
  assert.equal(result.success.entities, 0);
  assert.equal(result.success.version, null);
  assert.match(result.success.reason ?? "", /^needs_connect_account: /u);
});

test("the address and token come from Connect's owner read, asked for home-assistant", async () => {
  const { events, fake, result } = await run(call(info, {}), {
    fromConnect: true,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.connected, true);
  assert.ok(fake.asked.length > 0);
  assert.ok(fake.asked.every((provider) => provider === "home-assistant"));
  // What Connect answered, and only that, opened the connection; neither is on a wide event.
  assert.deepEqual(fake.urls, [HA_URL]);
  assert.deepEqual(fake.tokens, [TOKEN]);
  const logged = JSON.stringify(events);
  assert.ok(!logged.includes(TOKEN));
  assert.ok(!logged.includes("ha.example.org"));
});

test("an account linked in Connect later is used without a restart", async () => {
  const fake = newFake();
  const account = { linked: false };
  const { result } = await run(
    Effect.gen(function* linkLater() {
      const before = yield* Effect.result(call(areas, {}));
      account.linked = true;
      // A connection is opened only once Connect has answered the account.
      yield* waitFor(
        "a connection opened once linked",
        () => fake.connections >= 1
      );
      const after = yield* call(areas, {});
      return { after, before };
    }),
    { account, fake }
  );
  assert.ok(result._tag === "Success");
  const { after, before } = result.success;
  assert.ok(
    before._tag === "Failure" &&
      before.failure._tag === "BackendFailed" &&
      before.failure.code === NEEDS_ACCOUNT
  );
  assert.ok(after.areas.length > 0);
  assert.deepEqual(fake.urls, [HA_URL]);
});

test("the token travels only over https or to this machine", async () => {
  for (const fine of [
    "https://ha.example.org",
    "https://ha.example.org:8443/home/",
    "http://localhost:8123",
    "http://127.0.0.1:8123",
    "http://[::1]:8123",
  ]) {
    assert.ok(checkAddress(fine) !== null, fine);
  }
  for (const refused of [
    "http://ha.example.org:8123",
    "http://example.com:8123",
    "ws://ha.example.org",
    "ftp://ha.example.org",
    "https://user:password@localhost",
    "https://ha.example.org/?token=x",
    "https://ha.example.org/#x",
    "not an address",
  ]) {
    assert.equal(checkAddress(refused), null, refused);
  }
  // The transport refuses such an address before it opens anything.
  const opened = await Effect.runPromise(
    Effect.result(
      Effect.scoped(
        Transport.use((transport) =>
          transport.open(
            {
              token: Redacted.make(TOKEN),
              url: Redacted.make("http://ha.example.org:8123"),
            },
            1,
            () => {}
          )
        )
      ).pipe(Effect.provide(webSocketTransport))
    )
  );
  assert.ok(opened._tag === "Failure");
  assert.match(opened.failure.reason, /in the clear/u);
});

test("the WebSocket decoder counts unreadable payloads", () => {
  assert.deepEqual(decodeMessages("not-json"), {
    droppedUnreadable: 1,
    messages: [],
  });
  assert.deepEqual(decodeMessages('[{"type":"event"}, null, 1]'), {
    droppedUnreadable: 2,
    messages: [{ type: "event" }],
  });
});

test("dropped WebSocket messages and invalid changes appear in wide events", async () => {
  const fake = newFake();
  const { events, result } = await run(
    Effect.gen(function* droppedMessages() {
      yield* call(areas, {});
      fake.rawMessage("not-json");
      fake.badChange();
      yield* call(states, {});
      yield* call(areas, {});
    }),
    { fake }
  );
  assert.ok(result._tag === "Success");
  const logged = JSON.stringify(events);
  assert.ok(logged.includes("dropped_unreadable_message"));
  assert.ok(logged.includes("dropped_bad_change"));
});

test("buffer overflow is counted on a wide event", async () => {
  const fake = newFake();
  const entered = Deferred.makeUnsafe<undefined>();
  const resume = Deferred.makeUnsafe<undefined>();
  const { events, result } = await run(
    Effect.gen(function* overflowingChanges() {
      yield* call(areas, {});
      // Past the buffer and the reporter's batch of a thousand, held by the gate.
      fake.burst(2000);
      yield* Deferred.await(entered);
      yield* call(states, {});
      yield* Deferred.succeed(resume, undefined);
      yield* call(areas, {});
    }),
    { buffer: 100, fake, reportGate: { entered, resume } }
  );
  assert.ok(result._tag === "Success");
  assert.ok(JSON.stringify(events).includes("dropped_overflow"));
});

test("every state change goes to smart-home::changes::report in the layer's shape, unfiltered", async () => {
  const fake = newFake();
  const reported: Change[][] = [];
  const seen = () => reported.flat();
  const { result } = await run(
    Effect.gen(function* changes() {
      yield* call(areas, {});
      fake.change("sensor.washer_status", "finished");
      fake.change("sensor.washer_remaining_time", "42", { icon: "mdi:timer" });
      fake.change("camera.hall", "streaming", {
        entity_picture: "/api/camera_proxy/camera.hall?token=new-token",
      });
      fake.change("sensor.new_one", "1");
      yield* waitFor("four changes reported", () => seen().length >= 4, {
        seen: () => seen().map((c) => c.entity),
      });
    }),
    { fake, reported }
  );
  assert.ok(result._tag === "Success");
  // What arrived together went in one call.
  assert.equal(reported.length, 1);
  assert.deepEqual(
    seen().map((c) => [c.entity, c.previous, c.state, c.attributesOnly]),
    [
      ["sensor.washer_status", "in_use", "finished", false],
      ["sensor.washer_remaining_time", "42", "42", true],
      ["camera.hall", "idle", "streaming", false],
      ["sensor.new_one", null, "1", false],
    ]
  );
  const [washer] = seen();
  assert.equal(washer?.area, "bathroom");
  assert.equal(washer?.device, "dev-washer");
  assert.equal(washer?.key, "status");
  assert.equal(washer?.kind, "sensor");
  assert.ok(!JSON.stringify(reported).includes("new-token"));
});

test("a failed report is logged and the next one still goes", async () => {
  const fake = newFake();
  const reported: Change[][] = [];
  const { result } = await run(
    Effect.gen(function* changes() {
      yield* call(areas, {});
      fake.change("light.ceiling", "on");
      // The first report fails; wait until it has, then send another change.
      yield* waitFor("the second change", () => {
        fake.change("light.lounge", reported.length === 0 ? "off" : "on");
        return reported.length >= 1;
      });
    }),
    { failReports: 1, fake, reported }
  );
  assert.ok(result._tag === "Success");
  assert.ok(reported.flat().some((c) => c.entity === "light.lounge"));
});

test("reports the layer refuses are said once, not for every batch", async () => {
  const fake = newFake();
  const reported: Change[][] = [];
  const warnings: string[] = [];
  const { result } = await run(
    Effect.gen(function* changes() {
      yield* call(areas, {});
      // Three batches are refused, as a layer that does not name this backend refuses them all.
      yield* waitFor("a report taken after three refused", () => {
        fake.change("light.lounge", reported.length === 0 ? "off" : "on");
        return reported.length >= 1;
      });
    }),
    { failReports: 3, fake, reported, warnings }
  );
  assert.ok(result._tag === "Success");
  const said = warnings.filter((line) =>
    line.startsWith("reporting state changes to the home layer")
  );
  assert.deepEqual(said, [
    "reporting state changes to the home layer failed: TIMEOUT",
  ]);
});

test("with no account, asking Connect again says nothing more", async () => {
  const fake = newFake();
  const warnings: string[] = [];
  const { result } = await run(
    Effect.gen(function* asks() {
      yield* waitFor("Connect asked twice", () => fake.asked.length >= 2);
    }),
    { fake, noAccount: true, warnings }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    warnings.filter((line) => line.includes("Connect")),
    [
      "reading the Home Assistant account from Connect failed: needs_connect_account",
    ]
  );
});

test("after the connection drops, the worker connects again and keeps reporting", async () => {
  const fake = newFake();
  const reported: Change[][] = [];
  const { result } = await run(
    Effect.gen(function* reconnect() {
      yield* call(areas, {});
      fake.drop();
      yield* waitFor("a second connection", () => fake.connections >= 2, {
        seen: () => fake.connections,
      });
      const now = yield* call(info, {});
      const after = yield* call(states, { entities: ["light.ceiling"] });
      fake.change("light.ceiling", "on");
      yield* waitFor(
        "the change after reconnecting",
        () => reported.length >= 1
      );
      return { after, now };
    }),
    { fake, reported }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.now.connected, true);
  assert.equal(result.success.after.states[0]?.state, "off");
  assert.equal(reported[0]?.[0]?.entity, "light.ceiling");
});
