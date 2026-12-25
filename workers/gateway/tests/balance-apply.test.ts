import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";

import type { AccountShare } from "../src/balance-contract.ts";
import { BalanceSettings, balanceDefaults } from "../src/balance-settings.ts";
import { balanceApply, balanceExplain, balanceRun } from "../src/contracts.ts";
import { list, noFileName } from "./balance-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness, instance } from "./harness.ts";
import type { Answer, Seen } from "./harness.ts";

const share = (index: string): AccountShare => ({
  index,
  label: "Fixture",
  reason: "reading",
  share: 0,
  usable: true,
  weight: 0,
  why: "Fixture rule",
});

const FIRST = "aaaaaa1111111111";
const SECOND = "bbbbbb2222222222";
const PREFIX = /^\/v[08]\/management\//u;
const WeightBody = Schema.Struct({
  name: Schema.String,
  weight: Schema.NullOr(Schema.Int),
});
const StrategyBody = Schema.Struct({ value: Schema.String });

/** What the proxy takes for a strategy; its file may say something else, and it reads that out. */
const KNOWN = new Set(["fill-first", "round-robin", "weighted-round-robin"]);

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
  /** Refuse what holds `on`, or the write number `nth`; `lost`: it lands, only its answer is lost. */
  const fail = { on: "", lost: false, nth: 0 };
  let count = 0;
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
    count += 1;
    const fails =
      count === fail.nth || (fail.on !== "" && said.includes(fail.on));
    if (fails && !fail.lost) {
      return "unreachable";
    }
    if (path === "routing/strategy") {
      const { value } = Schema.decodeUnknownSync(StrategyBody)(request.body);
      if (!KNOWN.has(value)) {
        return { body: { error: "invalid strategy" }, status: 400 };
      }
      has.strategy = value;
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
    return fails ? "unreachable" : { body: { status: "ok" } };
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
type Provider = (typeof balanceApply.input.Type)["provider"];
const PROVIDERS: readonly Provider[] = ["claude", "codex"];
const inUse = () =>
  call(balanceExplain, {}).pipe(
    Effect.map(({ applying }) =>
      PROVIDERS.filter((each) => applying?.providers.includes(each) === true)
    )
  );
/** Switches one provider, knowing what is in use, as the page does. */
const switching = (provider: Provider, isOn: boolean) =>
  Effect.gen(function* switchOne() {
    return yield* call(balanceApply, {
      inUse: yield* inUse(),
      on: isOn,
      provider,
    });
  });
const on = () => switching("claude", true);
const claudeOff = () => switching("claude", false);
const both = () => on().pipe(Effect.andThen(switching("codex", true)));
/** Stops one provider after the other; the last one puts everything back. */
const off = () =>
  Effect.gen(function* stopAll() {
    const [first = "claude", ...rest] = yield* inUse();
    let answer = yield* switching(first, false);
    for (const provider of rest) {
      answer = yield* switching(provider, false);
    }
    return answer;
  });
const later = (seconds: number) => ({
  now: () => FIXTURE_NOW + seconds * 1000,
});
const notesOf = async (gate: ReturnType<typeof gateway>) => {
  const said = await gate.run(call(balanceExplain, {}));
  assert.ok(said._tag === "Success");
  return said.success.applying?.notes;
};
const changed = (label: string) =>
  `The weight of ${label} was changed outside the gateway, so it stays as it is.`;
const AFFINITY =
  "Whether conversations stay on their account was changed outside the gateway, so it stays as it is.";

test("switched on, conversations stay, the strategy reads weights, and a run writes the shares", async () => {
  const stub = proxy();
  const state = memoryState();
  const { eventsOf, run: ask } = gateway(stub, state);
  const switched = await ask(on());
  assert.ok(switched._tag === "Success", JSON.stringify(switched));
  assert.deepEqual(switched.success, {
    notes: [],
    providers: ["claude"],
    unfinished: false,
  });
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
    unfinished: false,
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
      assert.deepEqual(back.success, {
        notes: [],
        providers: [],
        unfinished: false,
      });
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
  const after = gateway(soon, other, {
    balance: { pins: { [FIRST]: 40 } },
    now: () => FIXTURE_NOW + 60_000,
  });
  await after.run(run());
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

test("a renamed instance, or the address written another way, still finds its way back", async () => {
  await Promise.all(
    [
      { ...instance, name: "home" },
      { ...instance, url: `${instance.url}/v0/management/` },
    ].map(async (renamed) => {
      const stub = proxy();
      const state = memoryState();
      await gateway(stub, state).run(on());
      await gateway(stub, state).run(run());
      const again = gateway(stub, state, { instances: [renamed] });
      assert.equal(await tagOf(again.run(off())), "Success");
      assert.deepEqual(stub.weights(), [undefined, undefined]);
      assert.equal(stub.has.strategy, "round-robin");
    })
  );
});

test("a provider taken off the switch is put back, also when that is cut the first time", async () => {
  const stub = proxy();
  const [, second] = stub.files;
  assert.ok(second !== undefined);
  second.provider = "codex";
  const state = memoryState();
  const settings = { balance: { pins: { [SECOND]: 40 } } };
  await gateway(stub, state, settings).run(both());
  await gateway(stub, state, settings).run(run());
  assert.deepEqual(stub.weights(), [100, 100]);
  assert.equal(
    await tagOf(gateway(stub, state, settings).run(claudeOff())),
    "Success"
  );
  stub.fail.on = '"weight":null';
  assert.equal(
    await tagOf(gateway(stub, state, settings).run(run())),
    "Failure"
  );
  assert.deepEqual(stub.weights(), [100, 100]);
  stub.fail.on = "";
  await gateway(stub, state, { ...settings, ...later(90) }).run(run());
  assert.deepEqual(stub.weights(), [undefined, 100]);
});

test("0 is for the person's skip alone: no rule sets it, and cooling down does not lift it", async () => {
  const ruled = proxy();
  const custom = gateway(ruled, memoryState(), {
    balance: { rule: "fixture::shares" },
    ruleVendors: [
      {
        accounts: [
          { ...share(FIRST), share: 0.9, weight: 90 },
          { ...share(SECOND), reason: "skipped", share: 0.1, weight: 10 },
        ],
        even: false,
        kind: "claude",
      },
    ],
  });
  await custom.run(on());
  await custom.run(run());
  assert.deepEqual(ruled.weights(), [90, 10]);

  const skipped = proxy();
  const state = memoryState();
  const pins = { balance: { pins: { [SECOND]: "skip" as const } } };
  await gateway(skipped, state, pins).run(on());
  await gateway(skipped, state, pins).run(run());
  const [, cooling] = skipped.files;
  assert.ok(cooling !== undefined);
  cooling.unavailable = true;
  await gateway(skipped, state, { ...pins, ...later(90) }).run(run());
  assert.deepEqual(skipped.weights(), [100, 0]);
});

test("a cut switch-off goes on although the rule fails, and still says what it left alone", async () => {
  const stub = proxy();
  const state = memoryState();
  await gateway(stub, state).run(on());
  await gateway(stub, state).run(run());
  stub.set(FIRST, 50);
  stub.fail.on = `"weight":null`;
  assert.equal(await tagOf(gateway(stub, state).run(off())), "Failure");
  stub.fail.on = "";
  // A person chooses the weights themselves meanwhile: that step is done, so it stays.
  stub.has.strategy = "weighted-round-robin";
  const broken = gateway(stub, state, {
    balance: { rule: "fixture::shares" },
    ruleFailure: { code: "invocation_failed", message: "broken" },
  });
  await broken.run(run());
  assert.deepEqual(stub.weights(), [50, undefined]);
  assert.deepEqual(stub.has, {
    affinity: undefined,
    strategy: "weighted-round-robin",
  });
  assert.deepEqual(await notesOf(broken), [changed("claude-aaaaaa")]);
  await broken.run(off());
  assert.equal(await notesOf(broken), undefined);
});

test("a weight taken out by hand after a lost write is somebody else's", async () => {
  const stub = proxy();
  const state = memoryState();
  await gateway(stub, state).run(on());
  stub.fail.on = '"weight":14';
  await gateway(stub, state).run(run());
  stub.fail.on = "";
  await gateway(stub, state, later(90)).run(run());
  assert.deepEqual(stub.weights(), [86, 14]);
  stub.set(FIRST, undefined);
  stub.set(SECOND, undefined);
  const last = gateway(stub, state, later(200));
  await last.run(run());
  assert.deepEqual(stub.weights(), [undefined, undefined]);
  assert.deepEqual(await notesOf(last), [
    changed("claude-aaaaaa"),
    changed("claude-bbbbbb"),
  ]);
});

test("stickiness changed outside stays and is said, in a run and at the switch-off", async () => {
  const stub = proxy();
  const state = memoryState();
  const { run: ask, ...rest } = gateway(stub, state);
  await ask(on());
  stub.has.affinity = false;
  await ask(run());
  assert.deepEqual(await notesOf({ run: ask, ...rest }), [AFFINITY]);
  const back = await ask(off());
  assert.ok(back._tag === "Success");
  assert.deepEqual(back.success.notes, [AFFINITY]);
  assert.equal(stub.has.affinity, false);
});

test("it does not switch on what it could not undo, or what would lock another provider's account out", async () => {
  const odd = proxy();
  odd.has.strategy = "random";
  assert.equal(await tagOf(gateway(odd, memoryState()).run(on())), "Failure");
  assert.deepEqual(odd.writes, []);
  const asleep = proxy([undefined, 0]);
  const [, other] = asleep.files;
  assert.ok(other !== undefined);
  other.provider = "codex";
  const { run: ask } = gateway(asleep, memoryState());
  const refused = await ask(on());
  assert.ok(refused._tag === "Failure");
  assert.match(JSON.stringify(refused.failure), /weight_0_on_codex-bbbbbb/u);
  assert.deepEqual(asleep.writes, []);
  // Its own provider first, whose shares then give it a weight.
  assert.equal(await tagOf(ask(switching("codex", true))), "Success");
  assert.equal(await tagOf(ask(on())), "Success");
});

test("a switch-on that failed is off, and the next run puts back what it had done", async () => {
  await Promise.all(
    [false, true].map(async (lost) => {
      const stub = proxy();
      const state = memoryState();
      stub.fail.on = "weighted-round-robin";
      stub.fail.lost = lost;
      assert.equal(await tagOf(gateway(stub, state).run(on())), "Failure");
      stub.fail.on = "";
      const next = gateway(stub, state);
      await next.run(run());
      assert.deepEqual(stub.has, {
        affinity: undefined,
        strategy: "round-robin",
      });
      assert.deepEqual(stub.weights(), [undefined, undefined]);
      assert.equal(await notesOf(next), undefined);
    })
  );
});

test("an account that is gone at the switch-off is named", async () => {
  const stub = proxy();
  const state = memoryState();
  const { run: ask } = gateway(stub, state);
  await ask(on());
  await ask(run());
  stub.files.pop();
  const back = await ask(off());
  assert.ok(back._tag === "Success");
  assert.deepEqual(back.success.notes, [
    "claude-bbbbbb is no longer in the proxy's list, so its weight could not be put back.",
  ]);
});

test("settings stored before applying existed read back unchanged", () => {
  const {
    minChange: _change,
    minWriteGapSeconds: _gap,
    ...stored
  } = {
    minChange: 1,
    minWriteGapSeconds: 1,
    ...balanceDefaults,
  };
  assert.deepEqual(balanceDefaults, stored);
  assert.deepEqual(Schema.decodeUnknownSync(BalanceSettings)(stored), stored);
});

/** The second account as codex's, so each provider has one. */
const twoProviders = (weights: readonly (number | undefined)[]) => {
  const stub = proxy(weights);
  const [, second] = stub.files;
  assert.ok(second !== undefined);
  second.provider = "codex";
  return stub;
};

test("a 0 from before does nothing while other providers stay on, and is back at the end", async () => {
  const stub = twoProviders([0, undefined]);
  const state = memoryState();
  await gateway(stub, state).run(both());
  await gateway(stub, state).run(run());
  assert.deepEqual(stub.weights(), [100, 100]);
  await gateway(stub, state).run(claudeOff());
  await gateway(stub, state).run(run());
  assert.deepEqual(stub.weights(), [1, 100]);
  // The same for a provider a person turns off in the settings.
  const turnedOff = { balance: { mode: { codex: "off" as const } } };
  await gateway(stub, state, { ...turnedOff, ...later(90) }).run(run());
  assert.deepEqual(stub.weights(), [1, undefined]);
  assert.equal(
    await tagOf(gateway(stub, state, turnedOff).run(switching("codex", true))),
    "Failure"
  );
  await gateway(stub, state).run(off());
  assert.deepEqual(stub.weights(), [0, undefined]);
  assert.equal(stub.has.strategy, "round-robin");
});

test("a skip's own 0 does not stand in the way of switching on another provider", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  const pins = { balance: { pins: { [FIRST]: "skip" as const } } };
  await gateway(stub, state, pins).run(on());
  await gateway(stub, state, pins).run(run());
  assert.deepEqual(stub.weights(), [0, undefined]);
  stub.has.strategy = "round-robin";
  const other = gateway(stub, state, pins);
  assert.equal(await tagOf(other.run(switching("codex", true))), "Success");
  assert.equal(await tagOf(other.run(claudeOff())), "Success");
  await gateway(stub, state, pins).run(run());
  assert.deepEqual(stub.weights(), [undefined, 100]);
});

test("notes come and go with what they are about, also in runs that write nothing", async () => {
  const stub = proxy();
  const state = memoryState();
  await gateway(stub, state).run(on());
  await gateway(stub, state).run(run());
  const next = gateway(stub, state, later(90));
  stub.has.affinity = false;
  await next.run(run());
  assert.deepEqual(await notesOf(next), [AFFINITY]);
  stub.has.affinity = true;
  stub.has.strategy = "fill-first";
  await next.run(run());
  const said = await notesOf(next);
  assert.equal(said?.length, 1);
  assert.match(said?.[0] ?? "", /strategy was changed outside/u);
  stub.has.strategy = "weighted-round-robin";
  await next.run(run());
  assert.deepEqual(await notesOf(next), []);
});

test("a changed weight is named when its provider is taken off, and stays named", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  await gateway(stub, state).run(both());
  await gateway(stub, state).run(run());
  stub.set(FIRST, 50);
  await gateway(stub, state).run(claudeOff());
  await gateway(stub, state).run(run());
  const next = gateway(stub, state, later(90));
  await next.run(run());
  assert.deepEqual(stub.weights(), [50, 100]);
  assert.deepEqual(await notesOf(next), [changed("claude-aaaaaa")]);
});

test("an account missing while it is switched on again keeps its way back", async () => {
  const stub = proxy();
  const state = memoryState();
  await gateway(stub, state).run(on());
  await gateway(stub, state).run(run());
  const gone = stub.files.pop();
  assert.ok(gone !== undefined);
  await gateway(stub, state).run(on());
  stub.files.push(gone);
  await gateway(stub, state).run(off());
  assert.deepEqual(stub.weights(), [undefined, undefined]);
});

test("a write that lands after its answer was given up on is still the gateway's", async () => {
  const stub = proxy();
  const state = memoryState();
  await gateway(stub, state).run(on());
  stub.fail.on = '"weight":86';
  await gateway(stub, state).run(run());
  stub.fail.on = "";
  await gateway(stub, state, later(5)).run(run());
  stub.set(FIRST, 86);
  await gateway(stub, state, later(90)).run(run());
  await gateway(stub, state, later(90)).run(off());
  assert.deepEqual(stub.weights(), [undefined, undefined]);
});

test("whichever write fails or loses its answer, a run that went through leaves no account at 0, and off restores all", async () => {
  const start = [0, 7];
  const steps = [
    "both",
    "run",
    "claudeOff",
    "run",
    "both",
    "run",
    "off",
    "run",
    "run",
  ] as const;
  const switchTo = { both, claudeOff, off };
  const attempt = async (nth: number, lost: boolean) => {
    const stub = twoProviders(start);
    const state = memoryState();
    Object.assign(stub.fail, { lost, nth });
    for (const [at, step] of steps.entries()) {
      // Each step is a gateway started anew, a minute and a half after the one before.
      const gate = gateway(stub, state, later(at * 90));
      // oxlint-disable-next-line no-await-in-loop -- the steps follow each other
      const tag = await tagOf(
        step === "run" ? gate.run(run()) : gate.run(switchTo[step]())
      );
      if (
        step === "run" &&
        tag === "Success" &&
        stub.has.strategy === "weighted-round-robin"
      ) {
        assert.ok(!stub.weights().includes(0), `step ${at}, write ${nth}`);
      }
    }
    assert.deepEqual(
      { ...stub.has, weights: stub.weights() },
      { affinity: undefined, strategy: "round-robin", weights: start },
      `write ${nth}, ${lost ? "answer lost" : "refused"}`
    );
    return stub.writes.length;
  };
  const writes = await attempt(0, false);
  assert.ok(writes > 8);
  await Promise.all(
    Array.from({ length: writes + 2 }, (_, at) => at + 1).flatMap((nth) => [
      attempt(nth, false),
      attempt(nth, true),
    ])
  );
});

test("a provider taken off is put back although the rule fails", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  const pins = { [FIRST]: "skip" as const };
  await gateway(stub, state, { balance: { pins } }).run(both());
  await gateway(stub, state, { balance: { pins } }).run(run());
  assert.deepEqual(stub.weights(), [0, 100]);
  const broken = gateway(stub, state, {
    balance: { pins, rule: "fixture::shares" },
    ruleFailure: { code: "invocation_failed", message: "broken" },
  });
  await broken.run(claudeOff());
  await broken.run(run());
  assert.deepEqual(stub.weights(), [undefined, 100]);
});

test("an account missing while its provider is taken off is put back once it is there again", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  await gateway(stub, state).run(both());
  await gateway(stub, state).run(run());
  const gone = stub.files.shift();
  assert.ok(gone !== undefined);
  await gateway(stub, state).run(claudeOff());
  const missing = gateway(stub, state, later(90));
  await missing.run(run());
  assert.deepEqual(await notesOf(missing), [
    "claude-aaaaaa is not in the proxy's list right now, so its weight is put back once it is there again.",
  ]);
  stub.files.unshift(gone);
  const back = gateway(stub, state, later(180));
  await back.run(run());
  assert.deepEqual(stub.weights(), [undefined, 100]);
  assert.deepEqual(await notesOf(back), []);
});

test("undoing a cut switch-on writes the old values also where they still stand", async () => {
  // A write that was given up on can wait in the proxy: only a later one is sure of the last word.
  const stub = proxy([0]);
  const state = memoryState();
  stub.fail.on = "weighted-round-robin";
  assert.equal(await tagOf(gateway(stub, state).run(on())), "Failure");
  stub.fail.on = "";
  stub.writes.length = 0;
  await gateway(stub, state).run(run());
  assert.ok(stub.writes.includes('routing/strategy {"value":"round-robin"}'));
  assert.deepEqual(stub.weights(), [0, undefined]);
  assert.equal(stub.has.affinity, undefined);
});

test("one of two is stopped without a word to the proxy, whose routing the other still needs", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  await gateway(stub, state).run(both());
  await gateway(stub, state).run(run());
  const before = stub.writes.length;
  // Changed by hand since: stopping one provider is no reason to change it back.
  stub.has.strategy = "fill-first";
  const { run: ask, seen } = gateway(stub, state);
  const answer = await ask(claudeOff());
  assert.ok(answer._tag === "Success");
  assert.deepEqual(answer.success.providers, ["codex"]);
  assert.equal(stub.writes.length, before);
  assert.deepEqual(seen, []);
  assert.equal(stub.has.strategy, "fill-first");
});

test("providers whose modes are off can each be stopped, and stand in nobody's way", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  await gateway(stub, state).run(both());
  await gateway(stub, state).run(run());
  const turnedOff = { mode: { claude: "off", codex: "off" } } as const;
  const quiet = gateway(stub, state, { balance: turnedOff, ...later(90) });
  await quiet.run(run());
  assert.equal(await tagOf(quiet.run(claudeOff())), "Success");
  // The other one's mode is off, and this one's is not.
  const half = gateway(stub, state, { balance: { mode: { codex: "off" } } });
  assert.equal(await tagOf(half.run(on())), "Success");
  assert.equal(await tagOf(half.run(switching("codex", false))), "Success");
  assert.equal(await tagOf(quiet.run(claudeOff())), "Success");
  assert.equal(stub.has.strategy, "round-robin");
  assert.deepEqual(stub.weights(), [undefined, undefined]);
});

test("nothing is changed when others are in use than the person saw", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  const { run: ask } = gateway(stub, state);
  await ask(both());
  const before = stub.writes.length;
  const asked = (
    [
      [[], "claude", false],
      [["claude"], "claude", false],
      [["codex"], "claude", true],
      [["claude", "claude"], "codex", false],
    ] as const
  ).map(async ([seen, provider, isOn]) => {
    const refused = await ask(
      call(balanceApply, { inUse: seen, on: isOn, provider })
    );
    assert.ok(refused._tag === "Failure");
    assert.match(JSON.stringify(refused.failure), /changed_meanwhile/u);
  });
  await Promise.all(asked);
  assert.equal(stub.writes.length, before);
  const still = await ask(inUse());
  assert.ok(still._tag === "Success");
  assert.deepEqual(still.success, PROVIDERS);
});

test("of two switches at once, one that did not know of the other changes nothing", async () => {
  const stub = twoProviders([]);
  const { run: ask } = gateway(stub, memoryState());
  const answers = await ask(
    Effect.all(
      PROVIDERS.map((provider) =>
        Effect.result(call(balanceApply, { inUse: [], on: true, provider }))
      ),
      { concurrency: "unbounded" }
    )
  );
  assert.ok(answers._tag === "Success");
  assert.deepEqual(answers.success.map((answer) => answer._tag).toSorted(), [
    "Failure",
    "Success",
  ]);
});

test("switching one provider on leaves the other one's weights alone where a person set them", async () => {
  await Promise.all(
    [0, 50].map(async (byHand) => {
      const stub = twoProviders([]);
      const state = memoryState();
      await gateway(stub, state).run(on());
      await gateway(stub, state).run(run());
      stub.set(FIRST, byHand);
      await gateway(stub, state).run(switching("codex", true));
      const next = gateway(stub, state, later(90));
      await next.run(run());
      assert.deepEqual(stub.weights(), [byHand, 100]);
      assert.deepEqual(await notesOf(next), [changed("claude-aaaaaa")]);
      // Asked for again on its own provider, the shares take over from what the person set.
      const again = gateway(stub, state, later(180));
      await again.run(on());
      await again.run(run());
      assert.deepEqual(stub.weights(), [100, 100]);
      await again.run(off());
      assert.deepEqual(stub.weights(), [byHand, undefined]);
    })
  );
});

test("a 0 set by hand on the provider that is on is not woken by switching on the other one", async () => {
  const stub = twoProviders([]);
  const state = memoryState();
  await gateway(stub, state).run(on());
  await gateway(stub, state).run(run());
  // The 0 does nothing while the strategy is not weighted, and would once it is again.
  stub.has.strategy = "round-robin";
  stub.set(FIRST, 0);
  const before = stub.writes.length;
  const refused = await gateway(stub, state).run(switching("codex", true));
  assert.ok(refused._tag === "Failure");
  assert.match(JSON.stringify(refused.failure), /weight_0_on_claude-aaaaaa/u);
  assert.equal(stub.writes.length, before);
  assert.deepEqual(stub.weights(), [0, undefined]);
});

const pinned = (first: number) => ({
  balance: { pins: { [FIRST]: first, [SECOND]: 100 - first } },
});

test("switching one provider on does not shorten the gap between two writes for the other", async () => {
  const stub = proxy();
  const [, second] = stub.files;
  assert.ok(second !== undefined);
  stub.files.push({
    ...second,
    auth_index: "cccccc3333333333",
    name: "codex-c.json",
    provider: "codex",
  });
  const state = memoryState();
  await gateway(stub, state, pinned(70)).run(on());
  await gateway(stub, state, pinned(70)).run(run());
  assert.deepEqual(stub.weights(), [70, 30, undefined]);
  await gateway(stub, state, { ...pinned(30), ...later(10) }).run(
    switching("codex", true)
  );
  await gateway(stub, state, { ...pinned(30), ...later(20) }).run(run());
  assert.deepEqual(stub.weights(), [70, 30, 100]);
  await gateway(stub, state, { ...pinned(30), ...later(90) }).run(run());
  assert.deepEqual(stub.weights(), [30, 70, 100]);
});
