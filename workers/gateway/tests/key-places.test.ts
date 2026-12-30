// While a person is at their limit the Gateway answers their key itself, and
// lets one in for each answer that ends.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { onTestFinished, test, vi } from "vitest";

import { keyPlaces } from "../src/key-places.ts";
import type { Place } from "../src/key-places.ts";
import { fixture } from "./managed-fixture.ts";

const frozen = () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};
const enter = (places: ReturnType<typeof keyPlaces>, key = "a") => {
  const place = places.enter(key);
  return place.refused ? undefined : place;
};
/** This many answers of a key run, and the writer refused one more. */
const atLimit = (count: number) => {
  const places = keyPlaces();
  const running: Place[] = [];
  for (let n = 0; n < count; n += 1) {
    const place = enter(places);
    assert.ok(place);
    place.admitted();
    running.push(place);
  }
  const over = enter(places);
  assert.ok(over);
  over.tooMany(1);
  over.end();
  return { places, running };
};

test("nobody waits here before the writer has refused one", () => {
  const places = keyPlaces();
  for (let n = 0; n < 500; n += 1) {
    assert.ok(enter(places));
  }
});

test("at the limit one gets in for each answer that ends, and another key is not touched", () => {
  frozen();
  const { places, running } = atLimit(24);
  assert.deepEqual(places.enter("a"), { refused: true, retryAfterSeconds: 1 });
  assert.ok(enter(places, "b"));
  running[0]?.end();
  // Only the first end counts.
  running[0]?.end();
  const next = enter(places);
  // It tells the writer how many were refused here.
  assert.equal(next?.before, 1);
  assert.equal(enter(places), undefined);
});

test("what was refused here is told by the next one that does go to the writer", () => {
  frozen();
  const { places, running } = atLimit(24);
  for (let n = 0; n < 5; n += 1) {
    assert.equal(enter(places), undefined);
  }
  running[0]?.end();
  const stays = enter(places);
  assert.equal(stays?.before, 5);
  // The queue had no room for it.
  stays.turnAway();
  // Itself too.
  assert.equal(enter(places)?.before, 6);
});

test("while others wait, every second place is not for whoever asks at once", () => {
  frozen();
  const { places, running } = atLimit(24);
  running[0]?.end();
  assert.ok(enter(places));
  running[1]?.end();
  assert.equal(enter(places), undefined);
  // Somebody who waited as told comes a moment later.
  vi.advanceTimersByTime(50);
  assert.ok(enter(places));
  assert.equal(enter(places), undefined);
  // The next one is given out at once again.
  running[2]?.end();
  assert.ok(enter(places));
});

test("whoever a held place turned away makes no other place be held", () => {
  frozen();
  const { places, running } = atLimit(24);
  running[0]?.end();
  enter(places)?.admitted();
  vi.advanceTimersByTime(1000);
  running[1]?.end();
  assert.equal(enter(places), undefined);
  vi.advanceTimersByTime(50);
  enter(places)?.admitted();
  // Longer ago than counts, except for the one just turned away.
  vi.advanceTimersByTime(500);
  for (const place of running.slice(2, 6)) {
    place.end();
    const next = enter(places);
    assert.ok(next);
    next.admitted();
  }
});

test("a place is not held if nobody waits", () => {
  frozen();
  const { places, running } = atLimit(24);
  vi.advanceTimersByTime(1500);
  for (const place of running) {
    place.end();
    const next = enter(places);
    assert.ok(next);
    next.admitted();
  }
});

test("once a second the writer is asked anyway, and a higher limit is used up at once", () => {
  frozen();
  const { places } = atLimit(24);
  vi.advanceTimersByTime(999);
  assert.equal(enter(places), undefined);
  vi.advanceTimersByTime(1);
  const asks = enter(places);
  assert.ok(asks);
  assert.equal(enter(places), undefined);
  // The person may have more by now.
  asks.admitted();
  // Near what ran before it goes one by one, so none is sent in vain.
  for (let n = 0; n < 10; n += 1) {
    const more = enter(places);
    assert.ok(more);
    assert.equal(enter(places), undefined);
    more.admitted();
  }
});

test("a key that was refused with nothing of its own running has all its places back in a few steps", () => {
  frozen();
  // The person's other key had used them all.
  const { places } = atLimit(0);
  assert.equal(enter(places), undefined);
  vi.advanceTimersByTime(1000);
  const steps: number[] = [];
  let running = 0;
  while (running < 24) {
    const more: Place[] = [];
    for (let next = enter(places); next; next = enter(places)) {
      more.push(next);
    }
    assert.ok(more.length > 0);
    for (const place of more) {
      place.admitted();
    }
    running += more.length;
    steps.push(running);
  }
  // Then one by one.
  assert.deepEqual(steps.slice(0, 5), [1, 3, 7, 15, 16]);
});

test("a WebSocket is only counted here", () => {
  frozen();
  const { places } = atLimit(24);
  assert.equal(enter(places), undefined);
  const socket = places.enter("a", true);
  assert.equal(socket.refused, false);
});

test("a lower limit is learned from the next refusal", () => {
  frozen();
  const { places, running } = atLimit(24);
  for (const place of running.slice(10)) {
    place.end();
  }
  vi.advanceTimersByTime(50);
  const over = enter(places);
  over?.tooMany(5);
  over?.end();
  assert.deepEqual(places.enter("a"), { refused: true, retryAfterSeconds: 5 });
  running[0]?.end();
  assert.ok(enter(places));
});

test("a minute after a key's last request nothing is known of it any more", () => {
  frozen();
  const { places, running } = atLimit(1);
  running[0]?.end();
  vi.advanceTimersByTime(60_000);
  assert.ok(enter(places));
  assert.ok(enter(places));
});

// A writer that lets one person have `limit` answers at once, and programs with
// that person's keys. Time only passes from one event to the next.
interface Program {
  readonly agents: number;
  /** Seconds between an answer and the next request, at least and at most. */
  readonly thinks: readonly [number, number];
  /** Otherwise it asks again at once, whatever it is told. */
  readonly waits: boolean;
}
const person = (programs: readonly Program[], gateway: boolean) => {
  const total = 300_000;
  const places = keyPlaces();
  const events: { at: number; run: () => void }[] = [];
  const later = (ms: number, run: () => void) => {
    const at = performance.now() + ms;
    const index = events.findLastIndex((event) => event.at <= at);
    events.splice(index + 1, 0, { at, run });
  };
  // The same made-up times for both ways of doing it.
  let seed = 7;
  const between = (least: number, most: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return (least + ((most - least) * seed) / 2_147_483_647) * 1000;
  };
  let running = 0;
  let reached = 0;
  let used = 0;
  let since = performance.now();
  let busyUntil = 0;
  const change = (by: number) => {
    used += running * (performance.now() - since);
    since = performance.now();
    running += by;
  };
  const got: number[] = [];
  const start = (key: string, { thinks, waits }: Program) => {
    const me = got.push(0) - 1;
    const again = () => {
      later(waits ? 1000 : 50, ask);
    };
    const ask = () => {
      const place = gateway ? places.enter(key) : undefined;
      if (place?.refused === true) {
        again();
        return;
      }
      reached += 1;
      // The writer decides one after the other.
      const arrives = performance.now() + between(0.005, 0.02);
      busyUntil = Math.max(busyUntil, arrives) + 12;
      later(busyUntil - performance.now(), () => {
        const free = running < 24;
        if (free) {
          change(1);
        }
        later(between(0.005, 0.02), () => {
          if (!free) {
            place?.tooMany(1);
            place?.end();
            again();
            return;
          }
          place?.admitted();
          got[me] = (got[me] ?? 0) + 1;
          later(between(5, 20), () => {
            change(-1);
            later(between(0.005, 0.02), () => {
              place?.end();
              later(between(...thinks), ask);
            });
          });
        });
      });
    };
    later(between(0, 1), ask);
  };
  for (const [key, program] of programs.entries()) {
    for (let n = 0; n < program.agents; n += 1) {
      start(String(key), program);
    }
  }
  const end = performance.now() + total;
  for (;;) {
    const next = events.shift();
    if (!next || next.at > end) {
      break;
    }
    vi.advanceTimersByTime(next.at - performance.now());
    next.run();
  }
  change(0);
  return {
    fewest: Math.min(...got),
    reached: reached / (total / 1000),
    used: used / total,
  };
};

const agents = (count: number) =>
  ({
    agents: count,
    thinks: [0.2, 2],
    waits: true,
  }) as const;
const flood = { agents: 200, thinks: [0, 0], waits: false } as const;

test.each([
  ["30 agents", [agents(30)]],
  ["34 agents", [agents(34)]],
  ["40 agents", [agents(40)]],
  ["60 agents", [agents(60)]],
  ["two keys with 20 agents each", [agents(20), agents(20)]],
])(
  "%s that wait as told keep their places as full as without the Gateway",
  (_who, programs) => {
    frozen();
    const before = person(programs, false);
    const now = person(programs, true);
    assert.ok(before.used > 22, String(before.used));
    // Holding places for the others costs a little.
    assert.ok(now.used > before.used - 0.5, `${now.used} of ${before.used}`);
    assert.ok(now.reached < 5, String(now.reached));
    assert.ok(now.fewest > 0, "every agent got answers");
  }
);

test("agents that ask again without any pause leave the others their turns", () => {
  frozen();
  const greedy = [{ agents: 40, thinks: [0.001, 0.002], waits: true }] as const;
  const before = person(greedy, false);
  const now = person(greedy, true);
  assert.ok(now.fewest > 0, "every agent got answers");
  assert.ok(now.used > before.used - 0.5, `${now.used} of ${before.used}`);
});

test("of a flood the writer sees little more than one request for each place", () => {
  frozen();
  const before = person([flood], false);
  const now = person([flood], true);
  assert.ok(before.reached > 80, String(before.reached));
  assert.ok(now.reached < 5, String(now.reached));
  assert.ok(now.used > 23, String(now.used));
});

// What of the writer's answers makes the Gateway answer the next one itself.
const ask = async (gate: Awaited<ReturnType<typeof fixture>>) =>
  await gate.get("/v1/responses", {
    method: "POST",
    headers: {
      authorization: "Bearer a",
      "content-type": "application/json",
    },
    body: '{"model":"alias"}',
  });
const refuse = (
  res: ServerResponse,
  code: string,
  own: Readonly<Record<string, string>>
) => {
  res.writeHead(429, {
    "content-type": "application/json",
    "retry-after": "1",
    ...own,
  });
  res.end(JSON.stringify({ error: { code } }));
};

test.each([
  ["the owner has too many", { "x-pool-own-limit": "1" }, "rate_limited", 1],
  ["the pool is full", {}, "capacity", 2],
] as const)("when %s", async (_what, own, code, connections) => {
  const seen: IncomingMessage[] = [];
  const gate = await fixture(
    createServer((req, res) => {
      seen.push(req);
      req.resume();
      refuse(res, code, own);
    })
  );
  const first = await ask(gate);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("x-pool-own-limit"), null);
  const next = await ask(gate);
  assert.equal(next.status, 429);
  assert.equal(next.headers.get("retry-after"), "1");
  assert.equal(seen.length, connections);
});

test("through the real Gateway a place is free as soon as its answer has ended", async () => {
  const seen: { req: IncomingMessage; res: ServerResponse }[] = [];
  const gate = await fixture(
    createServer((req, res) => {
      req.resume();
      seen.push({ req, res });
      if (seen.length === 2) {
        refuse(res, "rate_limited", { "x-pool-own-limit": "1" });
      } else {
        res.writeProcessing();
        res.write("{");
      }
    })
  );
  const running = await ask(gate);
  const [there, here] = [await ask(gate), await ask(gate)];
  assert.deepEqual([there.status, here.status], [429, 429]);
  assert.equal(seen.length, 2);
  seen[0]?.res.end("}");
  await running.text();
  const next = await vi.waitFor(async () => {
    const answer = await ask(gate);
    assert.equal(answer.status, 200);
    return answer;
  });
  assert.equal(seen.length, 3);
  assert.ok(Number(seen[2]?.req.headers["x-pool-refused"]) >= 1);
  seen[2]?.res.end("}");
  await next.text();
});
