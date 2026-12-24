import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";

import { balanceApply, balanceExplain, balanceRun } from "../src/contracts.ts";
import { list, noFileName } from "./balance-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness, instance } from "./harness.ts";
import type { Answer, Seen } from "./harness.ts";

const FIRST = "aaaaaa1111111111";
const SECOND = "bbbbbb2222222222";
const PREFIX = /^\/v[08]\/management\//u;
const WeightBody = Schema.Struct({
  name: Schema.String,
  weight: Schema.NullOr(Schema.Int),
});
const StrategyBody = Schema.Struct({ value: Schema.String });

interface ProxyRouting {
  affinity: boolean | undefined;
  strategy: string;
}

/** A proxy that keeps what is written to it, as CLIProxyAPI v8.1.31 answered in a run. */
const proxy = (weights: readonly (number | undefined)[] = []) => {
  const files = list(weights).files.map(
    (file): typeof file & { weight?: number } => ({ ...file })
  );
  const has: ProxyRouting = { affinity: undefined, strategy: "round-robin" };
  const writes: string[] = [];
  const fail = { on: "", lost: false };
  const answer = (request: Seen): Answer | undefined => {
    const path = request.url.pathname.replace(PREFIX, "");
    if (request.method === "GET") {
      if (path === "auth-files") {
        return { body: { files } };
      }
      if (path === "routing/strategy") {
        return { body: { strategy: has.strategy } };
      }
      return has.affinity === undefined
        ? { body: { error: "not_found" }, status: 404 }
        : { body: has.affinity };
    }
    const said = `${path} ${JSON.stringify(request.body) ?? "removed"}`;
    if (fail.on !== "" && said.includes(fail.on) && !fail.lost) {
      return "unreachable";
    }
    if (path === "routing/strategy") {
      has.strategy = Schema.decodeUnknownSync(StrategyBody)(request.body).value;
    } else if (path === "auth-files/fields") {
      const { name, weight } = Schema.decodeUnknownSync(WeightBody)(
        request.body
      );
      const file = files.find((each) => each.name === name);
      assert.ok(file !== undefined);
      if (weight === null) {
        delete file.weight;
      } else {
        file.weight = weight;
      }
    } else if (request.method === "DELETE") {
      has.affinity = undefined;
    } else {
      has.affinity = request.body === true;
    }
    writes.push(said);
    return fail.on !== "" && said.includes(fail.on)
      ? "unreachable"
      : { body: { status: "ok" } };
  };
  const set = (index: string, weight: number | undefined) => {
    const file = files.find(({ auth_index }) => auth_index === index);
    assert.ok(file !== undefined);
    if (weight === undefined) {
      delete file.weight;
    } else {
      file.weight = weight;
    }
  };
  return {
    fail,
    files,
    has,
    respond: answer,
    set,
    weights: () => files.map(({ weight }) => weight),
    writes,
  };
};

/** One gateway on that proxy. Another one with the same state is the same gateway restarted. */
const gateway = (
  stub: ReturnType<typeof proxy>,
  state: MemoryState,
  options: Omit<
    NonNullable<Parameters<typeof harness>[1]>,
    "respond" | "state"
  > = {}
) => harness({}, { ...options, respond: stub.respond, state });

/** What a call came to, as its tag alone. */
const tagOf = async (answer: Promise<{ readonly _tag: string }>) => {
  const { _tag: tag } = await answer;
  return tag;
};

const run = () => call(balanceRun, { trigger: ["turn"] });
const on = () => call(balanceApply, { providers: ["claude"] });
const off = () => call(balanceApply, { providers: [] });

test("switched on, conversations stay, the strategy reads weights, and a run writes the shares", async () => {
  const stub = proxy();
  const state = memoryState();
  const { eventsOf, run: ask } = gateway(stub, state);
  const switched = await ask(on());
  assert.ok(switched._tag === "Success", JSON.stringify(switched));
  assert.deepEqual(switched.success, { notes: [], providers: ["claude"] });
  assert.deepEqual(stub.writes, [
    "config/routing/session-affinity true",
    'routing/strategy {"value":"weighted-round-robin"}',
  ]);
  assert.equal(await tagOf(ask(run())), "Success");
  assert.deepEqual(stub.weights(), [86, 14]);
  const explained = await ask(call(balanceExplain, {}));
  assert.ok(explained._tag === "Success");
  assert.deepEqual(explained.success.applying, {
    notes: [],
    providers: ["claude"],
  });
  assert.deepEqual(
    explained.success.vendors[0]?.accounts.map(
      ({ proxyWeight }) => proxyWeight
    ),
    [86, 14]
  );
  noFileName(JSON.stringify(await eventsOf("gateway::balance::run")));
  noFileName(JSON.stringify(await eventsOf("gateway::balance::apply")));
});

test("switched off, the proxy is as it was, whatever it had before", async () => {
  await Promise.all(
    [
      { affinity: undefined, strategy: "round-robin", weights: [] },
      { affinity: false, strategy: "fill-first", weights: [3, 7] },
      { affinity: true, strategy: "weighted-round-robin", weights: [3] },
    ].map(async ({ affinity, strategy, weights }) => {
      const stub = proxy(weights);
      Object.assign(stub.has, { affinity, strategy });
      const before = stub.weights();
      const state = memoryState();
      const { run: ask } = gateway(stub, state);
      await ask(on());
      await ask(run());
      assert.deepEqual(stub.weights(), [86, 14]);
      const back = await ask(off());
      assert.ok(back._tag === "Success", JSON.stringify(back));
      assert.deepEqual(back.success, { notes: [], providers: [] });
      assert.deepEqual(stub.has, { affinity, strategy });
      assert.deepEqual(stub.weights(), before);
      const count = stub.writes.length;
      await ask(run());
      assert.equal(stub.writes.length, count);
    })
  );
});

test("a weight, or the strategy, somebody else changed is left alone and said", async () => {
  const stub = proxy();
  const state = memoryState();
  const { run: ask } = gateway(stub, state, {
    balance: { minWriteGapSeconds: 0 },
  });
  await ask(on());
  await ask(run());
  stub.set(FIRST, 50);
  stub.set(SECOND, undefined);
  await ask(run());
  assert.deepEqual(stub.weights(), [50, undefined]);
  const said = await ask(call(balanceExplain, {}));
  assert.ok(said._tag === "Success");
  assert.deepEqual(said.success.applying?.notes, [
    "The weight of claude-aaaaaa was changed outside the gateway, so it stays as it is.",
    "The weight of claude-bbbbbb was changed outside the gateway, so it stays as it is.",
  ]);
  stub.has.strategy = "fill-first";
  stub.set(FIRST, 86);
  stub.set(SECOND, 3);
  const count = stub.writes.length;
  await ask(run());
  assert.equal(stub.writes.length, count);
  const back = await ask(off());
  assert.ok(back._tag === "Success");
  assert.deepEqual(back.success.notes, [
    "The proxy's strategy was changed outside the gateway, so it stays as it is.",
    "The weight of claude-bbbbbb was changed outside the gateway, so it stays as it is.",
  ]);
  assert.equal(stub.has.strategy, "fill-first");
  assert.deepEqual(stub.weights(), [undefined, 3]);
});

test("switching on again takes over what somebody changed, and goes back to it", async () => {
  const stub = proxy();
  const state = memoryState();
  const { run: ask } = gateway(stub, state);
  await ask(on());
  await ask(run());
  stub.set(FIRST, 50);
  await ask(on());
  await ask(run());
  assert.deepEqual(stub.weights(), [86, 14]);
  await ask(off());
  assert.deepEqual(stub.weights(), [50, undefined]);
});

test("a crash between two writes loses nothing: the next start goes on, and off still puts all back", async () => {
  await Promise.all(
    [false, true].map(async (lost) => {
      const stub = proxy([undefined, 7]);
      const state = memoryState();
      await gateway(stub, state).run(on());
      stub.fail.on = '"weight":14';
      stub.fail.lost = lost;
      const failed = await gateway(stub, state).run(run());
      assert.equal(failed._tag, "Failure");
      assert.deepEqual(stub.weights(), [86, lost ? 14 : 7]);
      stub.fail.on = "";
      const again = gateway(stub, state, { now: () => FIXTURE_NOW + 61_000 });
      assert.equal(await tagOf(again.run(run())), "Success");
      const said = await again.run(call(balanceExplain, {}));
      assert.ok(said._tag === "Success");
      assert.deepEqual(said.success.applying?.notes, []);
      assert.deepEqual(stub.weights(), [86, 14]);
      await again.run(off());
      assert.deepEqual(stub.weights(), [undefined, 7]);
    })
  );
});

test("a switch-off cut in the middle is finished by the next run", async () => {
  const stub = proxy();
  const state = memoryState();
  const first = gateway(stub, state);
  await first.run(on());
  await first.run(run());
  stub.fail.on = '"weight":null';
  assert.equal(await tagOf(first.run(off())), "Failure");
  assert.equal(stub.has.strategy, "round-robin");
  assert.deepEqual(stub.weights(), [86, 14]);
  stub.fail.on = "";
  assert.equal(await tagOf(gateway(stub, state).run(run())), "Success");
  assert.deepEqual(stub.weights(), [undefined, undefined]);
  assert.deepEqual(stub.has, { affinity: undefined, strategy: "round-robin" });
});

test("no reading keeps an account at 1 or more; only a person's skip makes it 0", async () => {
  const stub = proxy();
  for (const file of stub.files) {
    file.quota.observed_at = "";
  }
  const { run: ask } = gateway(stub, memoryState(), {
    balance: { minChange: 1 },
  });
  await ask(on());
  await ask(run());
  assert.ok(stub.weights().every((weight) => (weight ?? 1) >= 1));

  const reserved = proxy();
  const held = gateway(reserved, memoryState(), {
    balance: { pins: { [SECOND]: "skip" }, reservePercent: 50 },
  });
  await held.run(on());
  await held.run(run());
  assert.deepEqual(reserved.weights(), [undefined, 0]);
});

test("small changes and writes that come too soon wait", async () => {
  const stub = proxy([84, 16]);
  const state = memoryState();
  const { run: ask } = gateway(stub, state);
  await ask(on());
  await ask(run());
  assert.deepEqual(stub.weights(), [84, 16]);
  const soon = proxy();
  const other = memoryState();
  const early = gateway(soon, other);
  await early.run(on());
  await early.run(run());
  const pinned = gateway(soon, other, {
    balance: { pins: { [FIRST]: 40 } },
    now: () => FIXTURE_NOW + 10_000,
  });
  const waiting = await pinned.run(run());
  assert.ok(waiting._tag === "Success", JSON.stringify(waiting));
  assert.deepEqual(soon.weights(), [86, 14]);
  assert.equal(
    waiting.success.nextAt,
    new Date(FIXTURE_NOW + 60_000).toISOString()
  );
  const later = gateway(soon, other, {
    balance: { pins: { [FIRST]: 40 } },
    now: () => FIXTURE_NOW + 60_000,
  });
  await later.run(run());
  assert.deepEqual(soon.weights(), [40, 60]);
});

test("nobody but the gateway's own page switches it, and nothing is written without the switch", async () => {
  await Promise.all(
    ["harness", "mcp-apps", null].map(async (caller) => {
      const stub = proxy();
      const { run: ask } = gateway(stub, memoryState(), { caller });
      assert.equal(await tagOf(ask(on())), "Failure");
      await ask(run());
      assert.deepEqual(stub.writes, []);
    })
  );
  const page = proxy();
  const opened = gateway(page, memoryState(), { caller: "browser:models" });
  assert.equal(await tagOf(opened.run(on())), "Success");
});

test("another proxy address starts without the switch, and the first keeps its way back", async () => {
  const [first, second] = [proxy(), proxy([5])];
  const state = memoryState();
  await gateway(first, state).run(on());
  await gateway(first, state).run(run());
  const moved = {
    instances: [{ ...instance, url: "https://second.example.com" }],
  };
  await gateway(second, state, moved).run(run());
  assert.deepEqual(second.writes, []);
  await gateway(second, state, moved).run(on());
  await gateway(second, state, moved).run(run());
  await gateway(second, state, moved).run(off());
  assert.deepEqual(second.weights(), [5, undefined]);
  await gateway(first, state).run(off());
  assert.deepEqual(first.weights(), [undefined, undefined]);
  assert.equal(first.has.strategy, "round-robin");
});
