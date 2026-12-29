// The Gateway keeps a key to the wait the writer gave it.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";

import { onTestFinished, test, vi } from "vitest";

import { keyHolds } from "../src/key-holds.ts";
import { queueShare } from "../src/queue-share.ts";
import { fixture } from "./managed-fixture.ts";

const frozen = () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};

const times = (count: number, work: () => void) => {
  for (let n = 0; n < count; n += 1) {
    work();
  }
};
// The writer refused this key as often as a flood does.
const flooded = () => {
  const share = queueShare(128);
  const first = share.arrive("a");
  times(50, () => first?.refusedThere());
  first?.leave();
  return share;
};

test("fewer than fifty refusals in five seconds are no flood", () => {
  frozen();
  const share = queueShare(128);
  const visit = share.arrive("a");
  // Nine a second, for a minute.
  times(540, () => {
    visit?.refusedThere();
    vi.advanceTimersByTime(112);
    const next = share.arrive("a");
    assert.ok(next);
    next.leave();
  });
});

test("a flood waits five seconds, however often it asks meanwhile", () => {
  frozen();
  const share = flooded();
  const other = share.arrive("b");
  assert.ok(other);
  times(50, () => {
    assert.equal(share.arrive("a"), undefined);
    vi.advanceTimersByTime(100);
  });
  // The next one tells how many that were.
  assert.equal(share.arrive("a")?.refused, 50);
  assert.equal(share.arrive("a")?.refused, 0);
});

test("what was on its way when the wait began does not prolong it", () => {
  frozen();
  const holds = keyHolds();
  times(50, () => {
    holds.refused("a");
  });
  vi.advanceTimersByTime(4900);
  times(75, () => {
    holds.refused("a");
  });
  vi.advanceTimersByTime(100);
  assert.equal(holds.refuses("a", 0), false);
});

test("after a flood eight get in, one more for each that is served, and eight refusals start it again", () => {
  frozen();
  const share = flooded();
  vi.advanceTimersByTime(5000);
  const visits = Array.from({ length: 20 }, () => share.arrive("a"));
  const inside = visits.filter((visit) => visit !== undefined);
  assert.equal(inside.length, 8);
  inside[0]?.served();
  assert.ok(share.arrive("a"));
  assert.equal(share.arrive("a"), undefined);
  for (const visit of inside) {
    visit.refusedThere();
    visit.leave();
  }
  assert.equal(share.arrive("a"), undefined);
});

test("a minute without a refusal gives the key everything back", () => {
  frozen();
  const share = flooded();
  vi.advanceTimersByTime(60_001);
  const visits = Array.from({ length: 56 }, () => share.arrive("a"));
  assert.ok(visits.every((visit) => visit !== undefined));
});

// A writer that lets one person have 24 answers at once, and programs with that
// person's key. Time only passes from one event to the next.
const person = (
  agents: number,
  { waits, gateway }: { waits: boolean; gateway: boolean },
  total: number
) => {
  const share = queueShare(128);
  const events: { at: number; run: () => void }[] = [];
  const later = (ms: number, run: () => void) => {
    events.push({ at: performance.now() + ms, run });
  };
  // The same made-up answers for every way of doing it.
  let seed = 7;
  const seconds = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return 5 + (15 * seed) / 2_147_483_647;
  };
  let running = 0;
  let reached = 0;
  let used = 0;
  let since = performance.now();
  const change = (by: number) => {
    used += running * (performance.now() - since);
    since = performance.now();
    running += by;
  };
  const again = (told: number, ask: () => void) => {
    later(waits ? told * 1000 : 50, ask);
  };
  const ask = () => {
    const visit = gateway ? share.arrive("a") : undefined;
    if (gateway && visit?.wait() !== true) {
      again(5, ask);
      return;
    }
    // The writer needs a moment for each.
    later(50, () => {
      visit?.leave();
      reached += 1;
      if (running >= 24) {
        visit?.refusedThere();
        again(1, ask);
        return;
      }
      change(1);
      visit?.served();
      later(seconds() * 1000, () => {
        change(-1);
        ask();
      });
    });
  };
  times(agents, ask);
  const end = performance.now() + total;
  while (performance.now() < end) {
    events.sort((x, y) => x.at - y.at);
    const next = events.shift();
    assert.ok(next);
    vi.advanceTimersByTime(Math.max(0, next.at - performance.now()));
    next.run();
  }
  change(0);
  return { reached: reached / (total / 1000), used: used / total };
};

test("thirty agents that wait as told use as many of their 24 places as before", () => {
  frozen();
  const tenMinutes = 600_000;
  const before = person(30, { waits: true, gateway: false }, tenMinutes);
  const now = person(30, { waits: true, gateway: true }, tenMinutes);
  assert.ok(before.used > 20, String(before.used));
  // A thousandth of a place is only the rounding of ten minutes of sums.
  assert.ok(now.used > before.used - 0.001, `${now.used} of ${before.used}`);
});

test("two hundred at once no longer keep the writer busy, and get their places", () => {
  frozen();
  const before = person(200, { waits: false, gateway: false }, 60_000);
  const now = person(200, { waits: false, gateway: true }, 60_000);
  assert.ok(before.reached > 1000, String(before.reached));
  assert.ok(now.reached < 10, String(now.reached));
  assert.ok(now.used > 12, String(now.used));
});

// Which of the writer's refusals make the Gateway keep the key waiting.
test.each([
  [
    "the owner asked for too much",
    { "x-pool-own-limit": "5" },
    "rate_limited",
    50,
  ],
  ["the pool is full", {}, "capacity", 51],
] as const)("when %s", async (_what, own, code, connections) => {
  const seen: IncomingMessage[] = [];
  const gate = await fixture(
    createServer((req, res) => {
      seen.push(req);
      req.resume();
      res.writeHead(429, {
        "content-type": "application/json",
        "retry-after": "5",
        ...own,
      });
      res.end(JSON.stringify({ error: { code } }));
    })
  );
  const ask = async () =>
    await gate.get("/v1/responses", {
      method: "POST",
      headers: {
        authorization: "Bearer a",
        "content-type": "application/json",
      },
      body: '{"model":"alias"}',
    });
  const flood = await Promise.all(Array.from({ length: 50 }, ask));
  const [first] = flood;
  assert.equal(first?.status, 429);
  assert.equal(first.headers.get("x-pool-own-limit"), null);
  const next = await ask();
  assert.equal(next.status, 429);
  assert.equal(next.headers.get("retry-after"), "5");
  assert.equal(seen.length, connections);
});
