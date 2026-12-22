// A visitor's session: cookies a site sets on signed-out calls are kept and sent back, and one the
// site's description has moved on from is started over, since nobody can sign a visitor in again.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Fiber, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { json, register } from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import type { Saved } from "../src/store.ts";
import { harness } from "./harness.ts";

const ELSEWHERE = "https://api.example.com";

/**
 * A site that sets a cookie on each answer and says which cookies and tokens it was sent. With
 * `held`, its first answer waits for it.
 */
const startShop = async (held?: Promise<unknown>) => {
  const sent: string[] = [];
  const tokens: string[] = [];
  const handed: string[] = [];
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/token") {
      handed.push(`token-${handed.length + 1}`);
      res.end(JSON.stringify({ access_token: handed.at(-1) }));
      return;
    }
    sent.push(req.headers.cookie ?? "");
    tokens.push(String(req.headers["x-token"] ?? ""));
    const answer = () => {
      res.end(JSON.stringify({ lessons: ["Yoga"] }));
    };
    if (held !== undefined && sent.length === 1) {
      res.setHeader("set-cookie", "late=1; Path=/");
      void held.then(answer);
      return;
    }
    res.setHeader("set-cookie", `visit=${sent.length}; Path=/`);
    answer();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    const closed = once(server, "close");
    server.closeAllConnections();
    server.close();
    await closed;
  });
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { handed, origin: `http://127.0.0.1:${port}`, sent, tokens };
};

const describe = (origin: string, apis: Site["apis"] = []): Site => ({
  apis,
  endpoints: [{ method: "GET", path: "/api/lessons" }],
  id: "stand-in",
  name: "Shop",
  origins: [origin],
  pace_ms: 250,
  pages: ["/"],
  signed_in: { endpoint: "/api/lessons" },
  transport: "http",
});

const read = call(json, {
  guest: true,
  method: "GET",
  path: "/api/lessons",
  site: "stand-in",
});

test("a visitor's calls go on after the site sets a cookie, and send it back", async () => {
  const shop = await startShop();
  const h = harness({});
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin));
      return [(yield* read).status, (yield* read).status, (yield* read).status];
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, [200, 200, 200]);
  assert.deepEqual(shop.sent, ["", "visit=1", "visit=2"]);
});

const boundTo = {
  "bound to a host the description no longer names": (
    saved: Saved,
    origin: string
  ): Saved => ({
    ...saved,
    hosts: [origin, ELSEWHERE, "https://gone.example.com"],
  }),
  "bound to the hosts of an earlier description": (
    saved: Saved,
    origin: string
  ): Saved => ({ ...saved, hosts: [origin] }),
  "kept before its hosts were": (saved: Saved): Saved => saved,
};

for (const [what, bind] of Object.entries(boundTo)) {
  test(`a visitor's session ${what} is started over: its cookies are sent nowhere, the calls work`, async () => {
    const shop = await startShop();
    const h = harness({});
    const old: Saved = {
      cookies: [
        { domain: "127.0.0.1", name: "visit", path: "/", value: "old" },
        { domain: "127.0.0.1", name: "other", path: "/", value: "old" },
      ],
      saved_at: "2026-12-01T00:00:00.000Z",
      storage: {},
    };
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describe(shop.origin, [{ origin: ELSEWHERE }]));
        h.kept.set("stand-in/_guest", bind(old, shop.origin));
        return [(yield* read).status, (yield* read).status];
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, [200, 200]);
    assert.deepEqual(shop.sent, ["", "visit=1"]);
    const kept = h.kept.get("stand-in/_guest");
    assert.deepEqual(
      kept?.cookies.map(({ name, value }) => [name, value]),
      [["visit", "2"]]
    );
    assert.deepEqual(kept?.hosts, [shop.origin, ELSEWHERE]);
  });
}

test("a visitor's empty session for other hosts does not hand them on to the next cookie", async () => {
  const shop = await startShop();
  const h = harness({});
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin, [{ origin: ELSEWHERE }]));
      h.kept.set("stand-in/_guest", {
        cookies: [],
        hosts: [shop.origin],
        saved_at: "",
        storage: {},
      });
      yield* read;
      yield* read;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(shop.sent, ["", "visit=1"]);
});

/** Lessons on an API host of their own, which takes a token the shop hands out. */
const withApi = (shop: string, api: string): Site => ({
  ...describe(shop, [
    {
      auth: [
        {
          header: "x-token",
          token: { method: "GET", origin: shop, path: "/token" },
        },
      ],
      origin: api,
    },
  ]),
  endpoints: [
    { method: "GET", origin: api, path: "/api/lessons" },
    { method: "GET", path: "/token" },
  ],
  signed_in: { endpoint: "/token" },
});

test("a visitor's token is not sent to a host the site named after it was fetched", async () => {
  const shop = await startShop();
  const first = await startShop();
  const second = await startShop();
  const h = harness({});
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, withApi(shop.origin, first.origin));
      yield* read;
      yield* read;
      yield* call(register, withApi(shop.origin, second.origin));
      yield* read;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(first.tokens, ["token-1", "token-1"]);
  assert.deepEqual(second.tokens, ["token-2"]);
});

test("a call begun under an earlier description adds nothing to the visitor's new session", async () => {
  const held = Promise.withResolvers<null>();
  const shop = await startShop(held.promise);
  const added = await startShop();
  const h = harness({});
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describe(shop.origin));
      const slow = yield* Effect.forkChild(read);
      yield* waitFor(
        "the slow call to reach the site",
        () => shop.sent.length === 1
      );
      yield* call(register, {
        ...describe(shop.origin, [{ origin: added.origin }]),
        endpoints: [
          { method: "GET", path: "/api/lessons" },
          { method: "GET", origin: added.origin, path: "/api/lessons" },
        ],
      });
      yield* read;
      held.resolve(null);
      yield* Fiber.join(slow);
      yield* call(json, {
        guest: true,
        method: "GET",
        origin: added.origin,
        path: "/api/lessons",
        site: "stand-in",
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(added.sent.length, 1);
  assert.doesNotMatch(added.sent.join(";"), /late=/u);
});
