import assert from "node:assert/strict";
import { once } from "node:events";

import { Schema } from "effect";
import { onTestFinished, test, vi } from "vitest";
import { WebSocket } from "ws";

import { queueShare } from "../src/queue-share.ts";
import type { Visit } from "../src/queue-share.ts";
import { ownRefusals } from "../src/team/own-refusals.ts";
import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { Output } from "../src/team/transport.ts";
import { fixture as relayed } from "./managed-fixture.ts";
import { fixture } from "./team-dispatch-fixture.ts";
import { inbox } from "./team-door-fixture.ts";

const places = 128;
const one = { caller: "one", credential: "key-of-one" };
const two = { caller: "two", credential: "key-of-two" };

const setUp = () => {
  const refusals = ownRefusals();
  const share = queueShare(places, refusals.record);
  const come = (key: string, who = one): Visit | undefined => {
    const visit = share.arrive(key);
    visit?.known(who);
    return visit?.wait() === true ? visit : undefined;
  };
  const many = (count: number, key: string, who = one) =>
    Array.from({ length: count }, () => come(key, who)).filter(
      (visit) => visit !== undefined
    );
  return { come, many, refusals, share };
};

test("one person's 56 requests in the same moment all find a place", () => {
  const { many, refusals } = setUp();
  assert.equal(many(56, "a").length, 56);
  assert.equal(refusals.total(), 0);
});

test("people who flood the queue never take the last places, which are for somebody new", () => {
  const { come, many } = setUp();
  const held = many(600, "a");
  assert.equal(held.length, 75);
  // Each next one who floods the queue too gets fewer.
  const others = ["b", "c", "d", "e"].map(
    (key) => many(600, key, { caller: key, credential: key }).length
  );
  assert.ok(others.every((count) => count > 0));
  const taken = held.length + others.reduce((sum, n) => sum + n, 0);
  assert.equal(places - taken, 16);
  // What is left is for people with nothing here, one place each.
  for (let n = 0; n < 16; n += 1) {
    const who = { caller: `new-${n}`, credential: `new-${n}` };
    assert.ok(come(who.caller, who), who.caller);
    assert.equal(come(who.caller, who), undefined);
  }
});

test("a place comes free once, however often it is given back", () => {
  const { come, many } = setUp();
  const [first] = many(600, "a");
  assert.equal(come("a"), undefined);
  first?.leave();
  first?.leave();
  assert.ok(come("a"));
  assert.equal(come("a"), undefined);
});

test("several keys of one person count together", () => {
  const { come, many } = setUp();
  many(600, "a");
  // The second key is unknown at the door, and refused once Access has answered.
  assert.equal(come("another"), undefined);
  assert.ok(come("b", two));
});

test("refusals are counted for the key, and forgotten an hour after the last", () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { many, refusals } = setUp();
  many(90, "a");
  assert.deepEqual(refusals.rows(), [
    { at: 1_000_000, count: 15, credential: "key-of-one", since: 1_000_000 },
  ]);
  vi.setSystemTime(1_000_000 + 3_600_000);
  assert.equal(refusals.rows().length, 1);
  vi.setSystemTime(1_000_001 + 3_600_000);
  assert.deepEqual(refusals.rows(), []);
  assert.equal(refusals.total(), 15);
});

test("a refusal before Access has answered counts, but names nobody", () => {
  const refusals = ownRefusals();
  const share = queueShare(1, refusals.record);
  assert.ok(share.arrive("a"));
  assert.ok(share.arrive("a"));
  assert.equal(share.arrive("a"), undefined);
  assert.deepEqual([refusals.total(), refusals.rows()], [1, []]);
});

test("the private list stays short and keeps those refused last", () => {
  const refusals = ownRefusals();
  for (let n = 0; n < 100; n += 1) {
    refusals.record(`key-${n}`);
  }
  const kept = refusals.rows().map(({ credential }) => credential);
  assert.equal(kept.length, 64);
  assert.ok(kept.includes("key-99") && !kept.includes("key-0"));
});

const route = async () => {
  await Promise.reject(new Error("not used here"));
};
const statusOf = async (sent: Promise<Response>) => {
  const { status } = await sent;
  return status;
};

// A door whose turns wait until the test lets them go.
const doorWith = (size: number) => {
  const refusals = ownRefusals();
  const asked: string[] = [];
  const waiting: Output[] = [];
  const gate = Promise.withResolvers<undefined>();
  const opened = teamDoor({
    access: route,
    console: route,
    health: async () => await Promise.resolve(true),
    share: queueShare(size, refusals.record),
    totalMs: 60_000,
    authorize: async (key) => {
      asked.push(key);
      return await Promise.resolve({
        holder: { caller: key, credential: `of-${key}` },
        discover: async () => await Promise.resolve([]),
        recheck: async () => {
          asked.push(key);
          await Promise.resolve();
        },
        dispatch: async (_request, output) => {
          waiting.push(output);
          await gate.promise;
        },
      });
    },
  });
  onTestFinished(() => {
    gate.resolve(undefined);
    opened.close();
  });
  return { asked, gate, refusals, server: opened.server, waiting };
};
const door = async (size: number) => {
  const { server, ...rest } = doorWith(size);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const post = async (key: string) =>
    await fetch(`http://127.0.0.1:${port}/v1/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: '{"model":"alias"}',
    });
  return { ...rest, port, post };
};

test("the door refuses too many requests of one key without asking Access", async () => {
  const d = await door(2);
  const held = [d.post("a"), d.post("a")];
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 2);
  });
  const before = d.asked.length;
  const refused = await d.post("a");
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "5");
  assert.match(await refused.text(), /rate_limited/u);
  assert.equal(d.asked.length, before);
  assert.deepEqual(
    d.refusals.rows().map(({ count, credential }) => [credential, count]),
    [["of-a", 1]]
  );
  d.gate.resolve(undefined);
  assert.deepEqual(await Promise.all(held.map(statusOf)), [200, 200]);
});

// Refusing before a large upload has arrived breaks the connection, and the
// Gateway then has to say that nobody knows whether the request was sent.
test("the Gateway passes the refusal of a large request on, never an unknown outcome", async () => {
  const d = doorWith(1);
  const { get, port } = await relayed(d.server);
  const post = async (size: number) =>
    await get("/v1/responses", {
      method: "POST",
      headers: {
        authorization: "Bearer a",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "alias", input: "x".repeat(size) }),
    });
  const first = post(1);
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 1);
  });
  const url = `ws://127.0.0.1:${port}/v1/responses`;
  const ws = new WebSocket(url, { headers: { authorization: "Bearer a" } });
  const frames = inbox(ws);
  await once(ws, "open");
  const refused = await post(4_000_000);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "5");
  // The writer said so, and the Gateway keeps the key to it.
  const late = new WebSocket(url, { headers: { authorization: "Bearer a" } });
  assert.match(String(await once(late, "error")), /429/u);
  ws.send(
    JSON.stringify({
      type: "response.create",
      model: "alias",
      input: "x".repeat(4_000_000),
    })
  );
  assert.partialDeepStrictEqual(JSON.parse(await frames.next()), {
    status: 429,
    headers: { "retry-after": "5" },
  });
  ws.close();
  d.gate.resolve(undefined);
  assert.equal(await statusOf(first), 200);
});

test("a request that got its turn holds no place while its answer runs", async () => {
  const d = await door(1);
  const held = d.post("a");
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 1);
  });
  assert.equal(await statusOf(d.post("a")), 429);
  d.waiting[0]?.decided?.();
  const next = d.post("a");
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 2);
  });
  d.gate.resolve(undefined);
  assert.deepEqual(await Promise.all([held, next].map(statusOf)), [200, 200]);
});

test("dispatch gives the place back once admission has decided, before anything is sent", async () => {
  const sample = fixture();
  const { signal } = new AbortController();
  const authorized = await sample.authorize("key", signal);
  assert.deepEqual(authorized.holder, {
    caller: "one",
    credential: "credential",
  });
  const request = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"version"}'),
    false
  );
  assert.ok(request);
  await authorized.dispatch(request, {
    signal,
    decided: () => {
      sample.calls.push("decided");
    },
    write: async () => {
      await Promise.resolve();
    },
  });
  const order = sample.calls.filter(
    (call) => call === "begin" || call === "decided" || call === "proxy"
  );
  assert.deepEqual(order, ["begin", "decided", "proxy"]);
});

test("a WebSocket turn beyond the share gets one error, and the socket goes on", async () => {
  const d = await door(1);
  const held = d.post("a");
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 1);
  });
  const ws = new WebSocket(`ws://127.0.0.1:${d.port}/v1/responses`, {
    headers: { authorization: "Bearer a" },
  });
  const frames = inbox(ws);
  await once(ws, "open");
  const turn = JSON.stringify({ type: "response.create", model: "alias" });
  ws.send(turn);
  assert.match(await frames.next(), /"status":429.*rate_limited/u);
  d.waiting[0]?.decided?.();
  ws.send(turn);
  await vi.waitFor(() => {
    assert.equal(d.waiting.length, 2);
  });
  d.gate.resolve(undefined);
  await held;
  ws.close();
});
