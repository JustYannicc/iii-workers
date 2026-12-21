// cloakbrowser::status: what stands in the way, the builds kept, never the key.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import { launch, status } from "../src/contracts.ts";
import { BROWSER_CONNECTION, KEY, publish, releases, run } from "./support.ts";

const V1 = "159.0.8154.58.1";
const V2 = "160.0.8200.10.1";

test("ok with a key, a seed and a checked build; a newer build a fresh check finds is reported apart from the one handed; never the key", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  publish(r, V2, "2".repeat(64));
  const state = memoryState();
  await run(
    { releases: r, state },
    call(launch, {
      _caller_worker_id: BROWSER_CONNECTION,
      arch: "x86_64",
      headless: true,
      os: "linux",
    })
  );
  r.latest = V2;
  const { result, events } = await run(
    { caller: "iii-cli:call", releases: r, state },
    Effect.gen(function* afterAMinute() {
      yield* TestClock.adjust("61 seconds");
      return yield* call(status, { fresh: true });
    })
  );
  assert.equal(result.reason, "ok");
  assert.equal(result.key, true);
  assert.equal(result.seed, true);
  assert.equal(result.platform, "linux-x64");
  // The browser still gets V1 until a launch after the interval checks again.
  assert.equal(result.current?.version, V1);
  assert.equal(result.found?.version, V2);
  assert.ok(!JSON.stringify({ events, result }).includes(KEY));
});

test("each thing in the way has its reason", async () => {
  const r = releases();
  const missing = await run(
    {
      caller: "iii-cli:call",
      key: { refused: "SECRET_NOT_FOUND" },
      releases: r,
    },
    call(status, {})
  );
  assert.equal(missing.result.reason, "key_missing");
  assert.equal(missing.result.key, false);
  const forbidden = await run(
    {
      caller: "iii-cli:call",
      key: { refused: "SECRET_FORBIDDEN" },
      releases: r,
    },
    call(status, {})
  );
  assert.equal(forbidden.result.reason, "key_unreadable");
  const malformed = await run(
    { caller: "iii-cli:call", key: { value: "not-a-key-at-all" }, releases: r },
    call(status, {})
  );
  assert.equal(malformed.result.reason, "key_malformed");
  const down = await run(
    { caller: "iii-cli:call", releases: r },
    call(status, {})
  );
  assert.equal(down.result.reason, "unreachable");
  assert.equal(down.result.seed, false);
  r.latest = V1;
  publish(r, V1, "1".repeat(64), true);
  const forged = await run(
    { caller: "iii-cli:call", releases: r },
    call(status, { fresh: true })
  );
  assert.equal(forged.result.reason, "signature_invalid");
  assert.equal(forged.result.current, undefined);
});

test("a status call keeps nothing and asks CloakHQ at most once a minute", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  const state = memoryState();
  const { result } = await run(
    { caller: "iii-cli:call", releases: r, state },
    Effect.gen(function* polling() {
      const first = yield* call(status, { fresh: true });
      yield* call(status, { fresh: true });
      yield* call(status, {});
      return first;
    })
  );
  assert.equal(result.reason, "ok");
  assert.equal(result.current, undefined);
  assert.equal(result.found?.version, V1);
  assert.equal(r.asked.filter((asked) => asked.startsWith("latest")).length, 1);
  // Nothing was kept: a launch asks again.
  await run(
    { releases: r, state },
    call(launch, {
      _caller_worker_id: BROWSER_CONNECTION,
      arch: "x86_64",
      headless: true,
      os: "linux",
    })
  );
  assert.equal(r.asked.filter((asked) => asked.startsWith("latest")).length, 2);
});

test("a status call right after a failed check says what it ran into, not ok", async () => {
  const r = releases();
  const { result } = await run(
    { caller: "iii-cli:call", releases: r },
    Effect.gen(function* twice() {
      const first = yield* call(status, {});
      const second = yield* call(status, { fresh: true });
      return { first, second };
    })
  );
  assert.equal(result.first.reason, "unreachable");
  assert.equal(result.second.reason, "unreachable");
  assert.equal(r.asked.filter((asked) => asked.startsWith("latest")).length, 1);
});

test("between checks, status reports the problem the last kept check ran into", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  const state = memoryState();
  const ask = call(launch, {
    _caller_worker_id: BROWSER_CONNECTION,
    arch: "x86_64",
    headless: true,
    os: "linux",
  });
  await run({ releases: r, state }, ask);
  r.latest = "158.0.1.1.1";
  await run(
    { releases: r, state },
    Effect.gen(function* later() {
      yield* TestClock.adjust("61 minutes");
      return yield* ask;
    })
  );
  const { result } = await run(
    { caller: "iii-cli:call", releases: r, state },
    Effect.gen(function* afterwards() {
      yield* TestClock.adjust("62 minutes");
      return yield* call(status, {});
    })
  );
  assert.equal(result.reason, "version_rollback");
  assert.equal(result.current?.version, V1);
});

test("a repeated status call keeps reporting the build handed, and a new pin that cannot be checked hands none", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  const state = memoryState();
  await run(
    { releases: r, state },
    call(launch, {
      _caller_worker_id: BROWSER_CONNECTION,
      arch: "x86_64",
      headless: true,
      os: "linux",
    })
  );
  const { result } = await run(
    { caller: "iii-cli:call", releases: r, state },
    Effect.gen(function* twice() {
      yield* TestClock.adjust("2 minutes");
      const first = yield* call(status, { fresh: true });
      const second = yield* call(status, {});
      return { first, second };
    })
  );
  assert.equal(result.first.current?.version, V1);
  assert.equal(result.second.current?.version, V1);
  assert.equal(result.second.reason, "ok");
  const pinned = await run(
    { caller: "iii-cli:call", pinned: V2, releases: r, state },
    call(status, {})
  );
  assert.equal(pinned.result.reason, "unreachable");
  assert.equal(pinned.result.current, undefined);
});

test("status right after a pin change, checked or not, never reports the old build as handed", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, "1".repeat(64));
  const state = memoryState();
  await run(
    { releases: r, state },
    call(launch, {
      _caller_worker_id: BROWSER_CONNECTION,
      arch: "x86_64",
      headless: true,
      os: "linux",
    })
  );
  const { result } = await run(
    { caller: "iii-cli:call", pinned: V2, releases: r, state },
    Effect.gen(function* twice() {
      const first = yield* call(status, {});
      const second = yield* call(status, {});
      return { first, second };
    })
  );
  assert.equal(result.first.current, undefined);
  assert.equal(result.second.current, undefined);
});
