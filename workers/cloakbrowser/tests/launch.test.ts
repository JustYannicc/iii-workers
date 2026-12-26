// cloakbrowser::browser::launch on a test worker: CloakHQ stood in by signed fixtures, the licence
// key by a stand-in for secrets::resolve, state in memory. No network, no real key.
import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, memoryState, neverLanded } from "iii-effect";
import { test } from "vitest";

import { ErrorReply, launch, LaunchReply, status } from "../src/contracts.ts";
import { KEY, ORIGIN, publish, releases, run } from "./support.ts";

const LINUX = {
  arch: "x86_64",
  headless: true,
  os: "linux",
};
const V0 = "158.0.8000.1.1";
const V1 = "159.0.8154.58.1";
const V9 = "199.0.1.1.1";
const SUM0 = "0".repeat(64);
const V2 = "160.0.8200.10.1";
const SUM1 = "1".repeat(64);
const SUM2 = "2".repeat(64);

const ask = (input: typeof launch.input.Type = LINUX) => call(launch, input);

const isReply = Schema.is(LaunchReply);
const isError = Schema.is(ErrorReply);

const replyOf = (value: typeof launch.output.Type) => {
  if (!isReply(value)) {
    assert.fail(`expected a build, got ${JSON.stringify(value)}`);
  }
  return value;
};

const errorOf = (value: typeof launch.output.Type) => {
  if (!isError(value)) {
    assert.fail(`expected an error reply, got ${JSON.stringify(value)}`);
  }
  return value.error;
};

const noKeyIn = (events: readonly unknown[]) => {
  const text = JSON.stringify(events);
  assert.ok(!text.includes(KEY), "a wide event carries the key");
};

test("the browser gets the latest signed build, the key in its header and environment, the seed, and no automation switch", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const { result, events } = await run({ releases: r }, ask());
  const reply = replyOf(result);
  assert.deepEqual(reply.build, {
    executable: "chrome",
    format: "tar.gz",
    headers: { Authorization: `Bearer ${KEY}`, "X-Platform": "linux-x64" },
    id: `cloakbrowser-${V1}-linux-x64-${SUM1.slice(0, 12)}`,
    sha256: SUM1,
    url: `${ORIGIN}/api/download/${V1}`,
  });
  assert.deepEqual(reply.env, { CLOAKBROWSER_LICENSE_KEY: KEY });
  assert.deepEqual(reply.args.drop, ["enable-automation"]);
  assert.equal(reply.args.add.length, 2);
  assert.match(reply.args.add[0] ?? "", /^--fingerprint=[1-9][0-9]{4}$/u);
  assert.equal(reply.args.add[1], "--fingerprint-platform=windows");
  assert.deepEqual(r.asked, ["latest:linux-x64", `manifest:${V1}`]);
  noKeyIn(events);
});

test("the device seed is made once and survives a restart", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const state = memoryState();
  const first = await run({ releases: r, state }, ask());
  const second = await run({ releases: r, state }, ask());
  assert.equal(
    replyOf(first.result).args.add[0],
    replyOf(second.result).args.add[0]
  );
});

test("only the browser worker is answered, and secrets is not even asked otherwise", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const callers = ["llm-router", "browser-impostor", "iii-cli:call"];
  const runs = await Promise.all(
    callers.map(async (caller) => await run({ caller, releases: r }, ask()))
  );
  // A connection the engine has as another worker, a call that names none, and an engine that does
  // not answer are refused too.
  const elsewhere = await run({ recognised: "elsewhere", releases: r }, ask());
  const unidentified = await run(
    { recognised: "unidentified", releases: r },
    ask()
  );
  for (const [index, { result, resolved }] of [
    ...runs,
    elsewhere,
    unidentified,
  ].entries()) {
    assert.equal(errorOf(result).code, "refused", String(index));
    assert.deepEqual(resolved, [], String(index));
  }
  // An engine that cannot say who is calling: not handed out, and not a refusal of the caller.
  const down = await run(
    { recognised: "unanswered", releases: r },
    Effect.flip(ask())
  );
  assert.ok(neverLanded(down.result, launch));
  assert.deepEqual(down.resolved, []);
  assert.deepEqual(r.asked, []);
});

test("the browser's id in the payload lets no other caller in, nor does a call through an observer", async () => {
  const r = releases();
  const claiming = defineFunction({
    ...launch,
    input: Schema.Struct({
      _caller_worker_id: Schema.String,
      arch: Schema.String,
      headless: Schema.Boolean,
      os: Schema.String,
    }),
  });
  const claimed = await run(
    { recognised: "elsewhere", releases: r },
    call(claiming, { ...LINUX, _caller_worker_id: "conn-browser" })
  );
  const observed = await run(
    { releases: r },
    call(launch, LINUX, { metadata: { __test_observer: "obs-1" } })
  );
  for (const { result, resolved } of [claimed, observed]) {
    assert.equal(errorOf(result).code, "refused");
    assert.deepEqual(resolved, []);
  }
});

test("a platform CloakHQ has no build for is refused before anything is read", async () => {
  const r = releases();
  const { result, resolved } = await run(
    { releases: r },
    ask({ ...LINUX, arch: "aarch64", os: "macos" })
  );
  assert.equal(errorOf(result).code, "unsupported_platform");
  assert.deepEqual(resolved, []);
});

test("no key, or one that is not a CloakBrowser key, is not_configured and never quoted", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const missing = await run(
    { key: { refused: "SECRET_NOT_FOUND" }, releases: r },
    ask()
  );
  assert.equal(errorOf(missing.result).code, "not_configured");
  const malformed = await run(
    { key: { value: "sk-not-a-cloak-key-123456" }, releases: r },
    ask()
  );
  const error = errorOf(malformed.result);
  assert.equal(error.code, "not_configured");
  assert.ok(!error.message.includes("sk-not-a-cloak"));
  assert.ok(!JSON.stringify(malformed.events).includes("sk-not-a-cloak"));
  assert.deepEqual(r.asked, [], "CloakHQ asked without a usable key");
});

test("a manifest another key signed is never handed over", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1, true);
  const { result } = await run({ releases: r }, ask());
  const error = errorOf(result);
  assert.equal(error.code, "unavailable");
  assert.match(error.message, /signature_invalid/u);
});

test("between checks the build checked last is handed without asking CloakHQ; after the interval a new one becomes current and the old one previous", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  publish(r, V2, SUM2);
  const { result } = await run(
    { releases: r },
    Effect.gen(function* flow() {
      const first = yield* ask();
      r.latest = V2;
      yield* TestClock.adjust("59 minutes");
      const cached = yield* ask();
      yield* TestClock.adjust("2 minutes");
      const next = yield* ask();
      const reported = yield* call(status, {});
      return { cached, first, next, reported };
    })
  );
  assert.equal(replyOf(result.first).build.sha256, SUM1);
  assert.equal(replyOf(result.cached).build.sha256, SUM1);
  assert.equal(replyOf(result.next).build.sha256, SUM2);
  assert.equal(result.reported.current?.version, V2);
  assert.equal(result.reported.previous?.version, V1);
  assert.deepEqual(r.asked, [
    "latest:linux-x64",
    `manifest:${V1}`,
    "latest:linux-x64",
    `manifest:${V2}`,
  ]);
});

test("when CloakHQ cannot be checked, names an older version, or a newer manifest is refused, the build accepted before is kept", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  publish(r, V0, SUM0);
  publish(r, V2, SUM2, true);
  const state = memoryState();
  const later = (minutes: number) =>
    Effect.gen(function* afterwards() {
      yield* TestClock.adjust(`${minutes} minutes`);
      return yield* ask();
    });
  const options = { releases: r, settings: { check_every_minutes: 5 }, state };
  await run(options, ask());
  r.latest = undefined;
  const down = await run(options, later(6));
  r.latest = V0;
  const rolledBack = await run(options, later(12));
  r.latest = V2;
  const forged = await run(options, later(18));
  for (const { result } of [down, rolledBack, forged]) {
    assert.equal(replyOf(result).build.sha256, SUM1);
  }
  assert.ok(JSON.stringify(rolledBack.events).includes("version_rollback"));
  assert.ok(!r.asked.includes(`manifest:${V0}`), "an older version was read");
  assert.ok(
    r.asked.includes(`manifest:${V2}`),
    "the newer manifest was not read"
  );
});

test("a failed check waits out the interval like a good one", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const state = memoryState();
  await run({ releases: r, state }, ask());
  r.latest = undefined;
  await run(
    { releases: r, state },
    Effect.gen(function* twice() {
      yield* TestClock.adjust("61 minutes");
      yield* ask();
      yield* TestClock.adjust("1 minute");
      yield* ask();
    })
  );
  assert.equal(
    r.asked.filter((asked) => asked === "latest:linux-x64").length,
    2,
    JSON.stringify(r.asked)
  );
});

test("a CloakHQ that does not answer is given up on in a few seconds, and the build accepted before is handed", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const state = memoryState();
  await run({ releases: r, state }, ask());
  r.hang = true;
  const { result } = await run(
    { releases: r, state },
    Effect.gen(function* stalled() {
      yield* TestClock.adjust("61 minutes");
      const answer = yield* Effect.forkChild(ask());
      yield* TestClock.adjust("7 seconds");
      return yield* Fiber.join(answer);
    })
  );
  assert.equal(replyOf(result).build.sha256, SUM1);
});

test("a pinned version is checked and handed instead of the latest, and one that cannot be checked is not swapped for another", async () => {
  const r = releases();
  r.latest = V2;
  publish(r, V1, SUM1);
  publish(r, V2, SUM2);
  const state = memoryState();
  const pinned = await run({ pinned: V1, releases: r, state }, ask());
  assert.equal(
    replyOf(pinned.result).build.id,
    `cloakbrowser-${V1}-linux-x64-${SUM1.slice(0, 12)}`
  );
  assert.deepEqual(r.asked, [`manifest:${V1}`]);
  const unpublished = await run({ pinned: V9, releases: r, state }, ask());
  assert.equal(errorOf(unpublished.result).code, "unavailable");
});

test("a state worker that cannot be read is unavailable, never a build", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const { result } = await run({ releases: r, stateDown: true }, ask());
  assert.equal(errorOf(result).code, "unavailable");
});

test("pinning the version already handed, while CloakHQ cannot be asked, keeps handing it", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const state = memoryState();
  await run({ releases: r, state }, ask());
  r.manifests.clear();
  const { result } = await run({ pinned: V1, releases: r, state }, ask());
  assert.equal(replyOf(result).build.sha256, SUM1);
});

test("a secrets worker that does not answer is given up on, and the browser told it is unavailable, not unconfigured", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const { result } = await run(
    { key: { hangs: true }, releases: r },
    Effect.gen(function* stalled() {
      const answer = yield* Effect.forkChild(ask());
      yield* TestClock.adjust("4 seconds");
      return yield* Fiber.join(answer);
    })
  );
  assert.equal(errorOf(result).code, "unavailable");
});

test("a state worker that does not answer ends the launch at its budget, with what happened on the event", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  const { result, events } = await run(
    { releases: r, stateHangs: true },
    Effect.gen(function* stalled() {
      const answer = yield* Effect.forkChild(ask());
      yield* TestClock.adjust("9 seconds");
      return yield* Fiber.join(answer);
    })
  );
  assert.equal(errorOf(result).code, "unavailable");
  assert.ok(JSON.stringify(events).includes("timeout"), JSON.stringify(events));
});

test("a newer build a status check found is taken by the first launch after the interval, not before", async () => {
  const r = releases();
  r.latest = V1;
  publish(r, V1, SUM1);
  publish(r, V2, SUM2);
  const state = memoryState();
  await run({ releases: r, state }, ask());
  r.latest = V2;
  const { result } = await run(
    { releases: r, state },
    Effect.gen(function* flow() {
      yield* TestClock.adjust("2 minutes");
      const reported = yield* call(status, { fresh: true });
      const soon = yield* ask();
      yield* TestClock.adjust("60 minutes");
      const later = yield* ask();
      return { later, reported, soon };
    })
  );
  assert.equal(result.reported.current?.version, V1);
  assert.equal(result.reported.found?.version, V2);
  assert.equal(replyOf(result.soon).build.sha256, SUM1);
  assert.equal(replyOf(result.later).build.sha256, SUM2);
});
