import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";

const peer: Route = {
  ...route,
  account: "two",
  windows: route.windows.map((w) => ({ ...w, bucket: "peer" })),
};
/** The provider reports it as used up for another minute. */
const spent: Route = {
  ...peer,
  windows: peer.windows.map((w) => ({ ...w, remaining: 0 })),
};
const lost: Route = {
  ...peer,
  connected: false,
  healthy: false,
  windows: [],
  observedAt: 0,
};

const refusing =
  (status: number, headers: Readonly<Record<string, string>>) => () =>
    new Response(null, { status, headers });
const provider = (hint: string) => refusing(429, { "retry-after": hint });
const proxy = (hint: string) =>
  refusing(503, { "retry-after": hint, "x-pool-refusal": "quota" });

/** What the caller is told when each request sent gets the next answer. */
const told = async (answers: readonly (() => Response)[], other: Route) => {
  const database = databaseInMemory();
  try {
    database.main.exec("CREATE TABLE deliveries (entry TEXT)");
    const left = [...answers];
    const f = fixture(
      undefined,
      { kind: "inventory", database },
      {
        fresh: () => true,
        inventory: () => [route, other],
        response: () => {
          const answer = left.shift();
          assert.ok(answer);
          return answer();
        },
      }
    );
    const signal = AbortSignal.timeout(5000);
    const session = await f.authorize(randomUUID(), signal);
    const request = parseInference(
      "/v1/responses",
      Buffer.from(JSON.stringify({ model: route.model })),
      false
    );
    assert.ok(request);
    const refused = await session.dispatch(request, {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    });
    assert.deepEqual(left, []);
    assert.equal(await f.holds(), 0);
    assert.equal(refused?.status, 429);
    assert.equal(refused.code, "capacity");
    return refused.retryAfterSeconds;
  } finally {
    database.main.close();
  }
};

test("two providers' refusals give the shorter wait, in either order", async () => {
  assert.equal(await told([provider("3600"), provider("20")], peer), 20);
  assert.equal(await told([provider("20"), provider("3600")], peer), 20);
});

test("the proxy's own refusal shortens a provider's wait too", async () => {
  assert.equal(await told([proxy("30"), provider("3600")], peer), 30);
  assert.equal(await told([proxy("30"), provider("20")], peer), 20);
});

test("another account that is back sooner shortens a provider's wait", async () => {
  assert.equal(await told([provider("3600")], spent), 60);
  assert.equal(await told([provider("20")], spent), 20);
});

test("an account nobody can use does not shorten a provider's wait", async () => {
  assert.equal(await told([provider("3600")], lost), 3600);
});

test("a provider's wait is never zero or in the past", async () => {
  assert.equal(await told([provider("0")], lost), 1);
  assert.equal(
    await told([provider("Thu, 01 Jan 1970 00:00:00 GMT")], lost),
    1
  );
});
