// The proxy says that a request never left it. Only then may another account
// have it: said in any other way, it counts as sent.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { onTestFinished, test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";

const account = (name: string, remaining: number): Route => ({
  ...route,
  account: name,
  windows: route.windows.map((w) => ({ ...w, bucket: name, remaining })),
});
const both = [account("one", 10), account("two", 5)];

const answering =
  (status: number, headers: Readonly<Record<string, string>>) => () =>
    new Response(null, { status, headers });
const unsent = answering(503, { "x-pool-unsent": "1" });
const served = () =>
  Response.json({ usage: { input_tokens: 1, output_tokens: 2 } });

const ask = async (
  answers: readonly (() => Response)[],
  accounts: readonly Route[],
  { leaves = new AbortController(), requests = 1 } = {}
) => {
  const database = databaseInMemory();
  onTestFinished(() => {
    database.main.close();
  });
  database.main.exec("CREATE TABLE deliveries (entry TEXT)");
  const left = [...answers];
  const sent: string[] = [];
  const f = fixture(
    undefined,
    { kind: "inventory", database },
    {
      fresh: () => true,
      inventory: () => accounts,
      dispatch: async (ticket) => {
        sent.push(ticket.account);
        const answer = left.shift();
        assert.ok(answer);
        return await Promise.resolve(answer());
      },
    }
  );
  const signal = AbortSignal.any([AbortSignal.timeout(5000), leaves.signal]);
  const session = await f.authorize(randomUUID(), signal);
  const request = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model })),
    false
  );
  assert.ok(request);
  const again = async (
    more: number
  ): Promise<Awaited<ReturnType<typeof session.dispatch>>> => {
    const refused = await session.dispatch(request, {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    });
    if (more === 0) {
      return refused;
    }
    assert.equal(refused, undefined);
    return await again(more - 1);
  };
  // Nobody is left to answer once the caller has gone. The turn is settled by
  // then all the same.
  const refusal = await again(requests - 1).catch(() => {
    assert.ok(leaves.signal.aborted, "the turn threw");
  });
  assert.deepEqual(left, []);
  const { active, cooldowns, settled } = await f.state();
  assert.deepEqual(active, []);
  return {
    refusal,
    sent,
    charged: settled.map(({ bucket }) => bucket),
    resting: cooldowns.map((c) => c.account),
    entries: database.main
      .prepare("SELECT entry FROM deliveries ORDER BY rowid")
      .all()
      .map((row) => row.entry),
  };
};

const back = { status: 503, code: "unavailable", retryAfterSeconds: 1 };
const uncertain = { status: 502, code: "upstream_failed" };

test.each([
  {
    name: "another account serves",
    answers: [unsent, served],
    refusal: undefined,
    sent: ["one", "two"],
    charged: ["two"],
    entries: ["reselecting", "retried", "ok"],
  },
  {
    name: "both refuse",
    answers: [unsent, unsent],
    refusal: back,
    sent: ["one", "two"],
    entries: ["reselecting", "retried", "failed"],
  },
  {
    name: "no other account",
    answers: [unsent],
    accounts: [account("one", 10)],
    refusal: back,
    sent: ["one"],
    entries: ["reselecting", "failed"],
  },
  {
    // The first account is back in a moment, whatever the other one lacks.
    name: "the other account is used up",
    answers: [unsent],
    accounts: [account("one", 10), account("two", 0)],
    refusal: back,
    sent: ["one"],
    entries: ["reselecting", "failed"],
  },
  {
    // That one was sent, so its own answer counts. The first account still
    // shortens the wait.
    name: "the other account's provider throttles",
    answers: [unsent, answering(429, { "retry-after": "3600" })],
    refusal: { status: 429, code: "capacity", retryAfterSeconds: 1 },
    sent: ["one", "two"],
    resting: ["two"],
    entries: ["reselecting", "retried", "throttled"],
  },
  {
    name: "the proxy finds the other account used up",
    answers: [
      unsent,
      answering(503, { "x-pool-refusal": "quota", "retry-after": "40" }),
    ],
    refusal: back,
    sent: ["one", "two"],
    resting: ["two"],
    entries: ["reselecting", "retried", "failed"],
  },
  {
    name: "the other account fails after the send",
    answers: [unsent, answering(502, {})],
    refusal: uncertain,
    sent: ["one", "two"],
    charged: ["two"],
    entries: ["reselecting", "retried", "failed"],
  },
])(
  "a request that never left costs nothing and gets one other account ($name)",
  async ({
    answers,
    accounts = both,
    charged = [],
    entries,
    refusal,
    resting = [],
    sent,
  }) => {
    assert.deepEqual(await ask(answers, accounts), {
      charged,
      entries,
      refusal,
      resting,
      sent,
    });
  }
);

test.each([
  { name: "no mark", answer: answering(503, {}) },
  { name: "another value", answer: answering(503, { "x-pool-unsent": "0" }) },
  { name: "a word", answer: answering(503, { "x-pool-unsent": "true" }) },
  { name: "said twice", answer: answering(503, { "x-pool-unsent": "1, 1" }) },
  {
    name: "another status",
    answer: answering(502, { "x-pool-unsent": "1" }),
  },
  {
    name: "an answer",
    answer: () =>
      new Response("cut", { status: 200, headers: { "x-pool-unsent": "1" } }),
  },
])("anything else counts as sent ($name)", async ({ answer }) => {
  assert.deepEqual(await ask([answer], both), {
    refusal: uncertain,
    sent: ["one"],
    charged: ["one"],
    resting: [],
    entries: ["failed"],
  });
});

// Closing the refusal's body can take a moment, or fail. What the proxy said
// holds whatever happens meanwhile.
const closing = (cancel: () => void) => () =>
  new Response(new ReadableStream({ cancel }), {
    status: 503,
    headers: { "x-pool-unsent": "1" },
  });

test("a caller who leaves while the refusal is closed is charged nothing", async () => {
  const leaves = new AbortController();
  const refusal = closing(() => {
    leaves.abort();
  });
  const { sent, charged, resting } = await ask([refusal], both, { leaves });
  assert.deepEqual([sent, charged, resting], [["one"], [], []]);
});

test("a refusal whose connection breaks still leads to another account", async () => {
  const refusal = closing(() => {
    throw new Error("broken");
  });
  const { refusal: told, sent, charged } = await ask([refusal, served], both);
  assert.equal(told, undefined);
  assert.deepEqual([sent, charged], [["one", "two"], ["two"]]);
});

// The list calls it ready all the while. Each request loses one attempt to it,
// which usage shows, and is served by the other one.
test("an account that keeps refusing costs nobody an answer", async () => {
  const requests = 4;
  const each = <A>(turn: readonly A[]) =>
    Array.from({ length: requests }, () => turn).flat();
  assert.deepEqual(await ask(each([unsent, served]), both, { requests }), {
    refusal: undefined,
    sent: each(["one", "two"]),
    charged: ["two"],
    resting: [],
    entries: each(["reselecting", "retried", "ok"]),
  });
});
