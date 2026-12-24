import assert from "node:assert/strict";

import { expect, test } from "vitest";

import {
  claudeCode,
  codexModel,
  pinMs,
  pool,
  reserved,
  reuseMs,
} from "./team-conversations-fixture.ts";
import type { Conversation } from "./team-conversations-fixture.ts";

const names = ["alpha", "bravo", "charlie", "delta"];
const kinds = {
  "Claude Code": names.map((name) => claudeCode(name)),
  Codex: names.map((name): Conversation => ({ name, codexKey: name })),
};

test.each(Object.entries(kinds))(
  "%s conversations each stay on one of ten equal accounts",
  async (_kind, conversations) => {
    const p = await pool(10);
    const statuses = await p.play(conversations, 12);
    assert.deepEqual([...new Set(statuses)], [200]);
    const homes = names.map((name) => new Set(p.route(name)));
    assert.deepEqual(
      homes.map((accounts) => accounts.size),
      names.map(() => 1)
    );
    // New conversations still spread over the accounts.
    assert.equal(new Set(homes.flatMap((accounts) => [...accounts])).size, 4);
    // Only each conversation's first turn starts without a cache.
    assert.equal(
      p.turns.filter(({ warm }) => !warm).length,
      conversations.length
    );
  }
);

test("parallel subagents keep accounts of their own and leave the main preference alone", async () => {
  const p = await pool(3, 1);
  const main = claudeCode("main");
  const helpers = ["first", "second"].map((agent) =>
    claudeCode(agent, { agent, session: "main" })
  );
  assert.equal(await p.turn(main), 200);
  // Each account takes one stream, so overlapping turns need two accounts.
  const overlap = async () => {
    const held = p.hold(helpers.length);
    const running = helpers.map(async (helper) => await p.turn(helper));
    await held.arrived;
    held.release();
    assert.deepEqual(await Promise.all(running), [200, 200]);
    assert.deepEqual(await p.play([main]), [200]);
  };
  await overlap();
  // Ranking alone would now take the main conversation elsewhere.
  const [home] = p.route("main");
  assert.ok(home !== undefined);
  p.spent.set(home, 5000);
  p.pass(reuseMs);
  await overlap();
  await overlap();
  const homes = ["main", "first", "second"].map((name) => [
    ...new Set(p.route(name)),
  ]);
  assert.deepEqual(
    homes.map((accounts) => accounts.length),
    [1, 1, 1]
  );
  assert.notDeepEqual(homes[1], homes[2]);
});

test("a resumed conversation returns to its account while the binding lasts", async () => {
  const p = await pool(3);
  const conversation = claudeCode("resumed");
  assert.equal(await p.turn(conversation), 200);
  p.pass(pinMs - 1);
  assert.equal(await p.turn(conversation), 200);
  const [home, again] = p.route("resumed");
  assert.equal(again, home);
  // Past the default cache lifetime there is nothing left to save.
  p.pass(pinMs);
  assert.equal(await p.turn(conversation), 200);
  assert.notEqual(p.route("resumed")[2], home);
});

type Pool = Awaited<ReturnType<typeof pool>>;
const losses = {
  "runs out": (p, account) => {
    p.spent.set(account, 10_000 - reserved + 1);
    return () => {
      p.spent.set(account, 0);
    };
  },
  "is throttled by the provider": (p, account) => {
    p.answers.set(
      account,
      () => new Response(null, { status: 429, headers: { "retry-after": "5" } })
    );
    return () => {
      p.answers.delete(account);
    };
  },
  "is refused by the sidecar": (p, account) => {
    p.answers.set(
      account,
      () =>
        new Response(null, {
          status: 503,
          headers: { "retry-after": "5", "x-pool-refusal": "quota" },
        })
    );
    return () => {
      p.answers.delete(account);
    };
  },
  "is switched off": (p, account) => {
    p.off.add(account);
    return () => {
      p.off.delete(account);
    };
  },
} satisfies Record<string, (p: Pool, account: string) => () => void>;

test.each(Object.entries(losses))(
  "a conversation moves once when its account %s and then stays",
  async (_reason, lose) => {
    const p = await pool(3);
    const conversation = claudeCode("moving");
    assert.equal(await p.turn(conversation), 200);
    const [home] = p.route("moving");
    assert.ok(home !== undefined);
    const restore = lose(p, home);
    p.pass(reuseMs);
    assert.equal(await p.turn(conversation), 200);
    // The old account comes back with the best balance of all.
    restore();
    p.spent.set(home, 0);
    p.pass(reuseMs);
    assert.deepEqual(await p.play([conversation], 3), [200, 200, 200]);
    const [, next, ...rest] = p.route("moving");
    assert.notEqual(next, home);
    assert.deepEqual(rest, [next, next, next]);
  }
);

test("a conversation keeps its account down to the last turn it can cover", async () => {
  const p = await pool(2);
  const conversation = claudeCode("nearly");
  await p.play([conversation]);
  const [home] = p.route("nearly");
  assert.ok(home !== undefined);
  p.spent.set(home, 10_000 - reserved);
  p.pass(reuseMs);
  assert.deepEqual(await p.play([conversation], 2), [200, 200]);
  const [, last, moved] = p.route("nearly");
  assert.equal(last, home);
  assert.notEqual(moved, home);
});

test("a turn that finds its account full moves the conversation", async () => {
  const p = await pool(3, 1);
  const conversation = claudeCode("crowded");
  await p.play([conversation]);
  const [home] = p.route("crowded");
  const held = p.hold(1);
  const waiting = p.turn(conversation);
  await held.arrived;
  assert.deepEqual(await p.play([conversation]), [200]);
  held.release();
  assert.equal(await waiting, 200);
  const [, next, last] = p.route("crowded");
  assert.notEqual(next, home);
  assert.equal(last, home);
  // The turn that started last decides, not the one that finished last.
  assert.deepEqual(await p.play([conversation], 2), [200, 200]);
  assert.deepEqual(p.route("crowded").slice(3), [next, next]);
});

const failed = () => new Response(null, { status: 502 });

test("failed answers keep the account at first but never renew the preference", async () => {
  const p = await pool(3);
  const conversation = claudeCode("failing");
  await p.play([conversation]);
  const [home] = p.route("failing");
  assert.ok(home !== undefined);
  p.answers.set(home, failed);
  assert.deepEqual(await p.play([conversation]), [502]);
  p.answers.delete(home);
  // One passing error does not cost the cached prompt.
  assert.deepEqual(await p.play([conversation]), [200]);
  assert.equal(p.route("failing")[1], home);
  p.answers.set(home, failed);
  p.pass(pinMs / 2);
  assert.deepEqual(await p.play([conversation]), [502]);
  p.pass(pinMs / 2);
  assert.deepEqual(await p.play([conversation]), [200]);
  assert.notEqual(p.route("failing")[2], home);
});

test("the identifiers stay out of the provider body and the stored state", async () => {
  const p = await pool(2);
  const session = "0b9c1a52-session";
  const agent = "a51c-agent";
  assert.equal(
    await p.turn(claudeCode("private", { agent, session, metadata: true })),
    200
  );
  const state = await p.state();
  assert.equal(state.pins.length, 1);
  expect(state.pins[0]?.key).toMatch(/^[0-9a-f]{64}$/u);
  const kept = JSON.stringify([state, p.bodies]);
  assert.ok(!kept.includes(session));
  assert.ok(!kept.includes(agent));
  // Another person's identical ID is another conversation.
  assert.equal(
    await p.turn({
      ...claudeCode("private", { agent, session }),
      caller: "other",
    }),
    200
  );
  const both = await p.state();
  assert.equal(new Set(both.pins.map(({ key }) => key)).size, 2);
});

test("the headers are optional and an explicit cache key wins", async () => {
  const p = await pool(2);
  assert.equal(await p.turn({ name: "plain" }), 200);
  const before = await p.state();
  assert.deepEqual(before.pins, []);
  const keyed = { name: "keyed", codexKey: "same" };
  assert.equal(await p.turn({ ...claudeCode("one"), ...keyed }), 200);
  assert.equal(await p.turn({ ...claudeCode("two"), ...keyed }), 200);
  const { pins } = await p.state();
  assert.equal(new Set(pins.map(({ key }) => key)).size, 1);
  assert.equal(p.bodies.at(-1)?.includes(codexModel), true);
});
