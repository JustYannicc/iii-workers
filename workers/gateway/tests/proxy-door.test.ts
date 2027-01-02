// A door in front of the proxy: a Unix socket for model traffic and one for the management API, as
// GATEWAY_INSTANCES names them. The addresses in these tests lead nowhere, so a request that took
// one of them instead of its socket would fail.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { accountsList } from "../src/contracts.ts";
import {
  AllowedDestinations,
  decodeDestinations,
  destinationsProblem,
} from "../src/destinations.ts";
import type { Destinations } from "../src/destinations.ts";
import { DOOR_HEADER } from "../src/dial.ts";
import { doorKeys } from "../src/door-keys.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { checkKey } from "../src/limits-keys.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";
import { harness, instance, KEY, tagOf } from "./harness.ts";

/** What `doorBeside` has as the proxy's address: the discard port, where nobody listens. */
const NOWHERE = "http://127.0.0.1:9";
const DOOR_KEY = "fixture-door-key";
const CALLER = { authorization: "Bearer fixture-client-key" };

let folder: string;
let proxy: Server;
let reached: IncomingMessage[];

const resolve = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});
const secrets = (value: () => string) =>
  serve(
    implement(resolve, ({ ref }) =>
      Effect.succeed({ name: ref, value: value() })
    )
  );

const allowed = (secret?: string) =>
  decodeDestinations(
    JSON.stringify({
      main: {
        trafficOrigin: NOWHERE,
        trafficSocket: path.join(folder, "door.sock"),
        ...(secret !== undefined && { trafficSecret: secret }),
      },
    })
  );

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "door-"));
  reached = [];
  const sockets = new WebSocketServer({ noServer: true });
  proxy = createServer((req, res) => {
    reached.push(req);
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"data":[{"id":"gpt-example"}],"files":[]}');
  });
  proxy.on("upgrade", (req, socket, head) => {
    reached.push(req);
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        ws.send(data);
      });
    });
  });
  proxy.listen(path.join(folder, "door.sock"));
  await once(proxy, "listening");
});

afterEach(async () => {
  proxy.closeAllConnections();
  proxy.close();
  await rm(folder, { force: true, recursive: true });
});

/** The front door in front of the socket, for as long as `use` takes. */
const withDoor = async (
  secret: (() => string) | undefined,
  use: (port: number) => Promise<void>,
  to?: { readonly destinations: Destinations; readonly proxyPort: number }
) => {
  const port = await freePort();
  const worker = testLayer();
  const door = frontDoorWith(100).pipe(
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        to?.destinations ??
          allowed(secret === undefined ? undefined : "DOOR_KEY")
      )
    ),
    Layer.provideMerge(
      secret === undefined
        ? serve(turnLive)
        : Layer.merge(serve(turnLive), secrets(secret))
    ),
    Layer.provide(conversation.layer),
    Layer.provide(doorBeside(port, to?.proxyPort ?? 9, [], worker))
  );
  await Effect.runPromise(
    Effect.gen(function* served() {
      yield* Layer.build(door);
      yield* Effect.promise(async () => {
        await expect
          .poll(async () => await ask(port, "/health").catch(() => 0))
          .toBe(404);
        await use(port);
      });
    }).pipe(Effect.scoped)
  );
};

const ask = async (
  port: number,
  where: string,
  headers: Record<string, string> = {}
) => {
  const answer = await fetch(`http://127.0.0.1:${port}${where}`, { headers });
  await answer.arrayBuffer();
  return answer.status;
};

const doorKeysSeen = () =>
  reached.map(({ headers }) => headers[DOOR_HEADER] ?? "none");

test("model traffic goes through the door's socket with the door's key and never with a caller's own", async () => {
  await withDoor(
    () => DOOR_KEY,
    async (port) => {
      await expect
        .poll(async () => await ask(port, "/v1/models", CALLER))
        .toBe(200);
      reached = [];
      assert.equal(
        await ask(port, "/v1/models?client_version=1", {
          ...CALLER,
          [DOOR_HEADER]: "a-callers-own",
        }),
        200
      );
      assert.deepEqual(doorKeysSeen(), [DOOR_KEY]);
      assert.equal(reached[0]?.headers.host, "127.0.0.1:9");
      assert.equal(reached[0]?.headers.authorization, CALLER.authorization);
    }
  );
});

test("a WebSocket goes through it too", async () => {
  await withDoor(
    () => DOOR_KEY,
    async (port) => {
      await expect
        .poll(async () => await ask(port, "/v1/models", CALLER))
        .toBe(200);
      reached = [];
      const client = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
        headers: { ...CALLER, [DOOR_HEADER]: "a-callers-own" },
      });
      await once(client, "open");
      client.send('{"type":"example"}');
      const message: unknown[] = await once(client, "message");
      assert.equal(String(message[0]), '{"type":"example"}');
      client.terminate();
      assert.deepEqual(doorKeysSeen(), [DOOR_KEY]);
    }
  );
});

test("a door without a key gets none", async () => {
  await withDoor(undefined, async (port) => {
    assert.equal(await ask(port, "/v1/models?client_version=1", CALLER), 200);
    assert.deepEqual(doorKeysSeen(), ["none"]);
  });
});

test("while the door's key can't be read, requests are refused and the door is not asked", async () => {
  await withDoor(
    () => "",
    async (port) => {
      const answer = await fetch(`http://127.0.0.1:${port}/v1/models`, {
        headers: CALLER,
      });
      assert.equal(answer.status, 503);
      assert.match(await answer.text(), /key of the door/u);
      const client = request({
        headers: {
          connection: "Upgrade",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "sec-websocket-version": "13",
          upgrade: "websocket",
        },
        path: "/v1/responses",
        port,
      });
      client.end();
      const answers: unknown[] = await once(client, "response");
      assert.partialDeepStrictEqual(answers[0], { statusCode: 503 });
      assert.deepEqual(reached, []);
    }
  );
});

test("a key that comes later is taken without a restart", async () => {
  let value = "";
  await Effect.runPromise(
    Effect.gen(function* later() {
      const keys = yield* doorKeys(allowed("DOOR_KEY"));
      yield* TestClock.adjust("1 second");
      assert.equal(keys.waiting("main"), true);
      assert.equal(keys.of("main"), undefined);
      value = ` ${DOOR_KEY}\n`;
      yield* TestClock.adjust("5 seconds");
      assert.equal(keys.waiting("main"), false);
      assert.equal(keys.of("main"), DOOR_KEY);
      assert.equal(keys.waiting("other"), false);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        secrets(() => value).pipe(
          Layer.provideMerge(testLayer()),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
});

test("while the off file exists, requests go to the origin, from the next one on", async () => {
  const off = path.join(folder, "off");
  const old: IncomingMessage[] = [];
  const before = createServer((req, res) => {
    old.push(req);
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"data":[],"files":[]}');
  });
  const beforePort = await listenOn(before);
  const origin = `http://127.0.0.1:${beforePort}`;
  const destinations = decodeDestinations(
    JSON.stringify({
      main: {
        management: {
          origin,
          secrets: ["TEST_MANAGEMENT_KEY"],
          socket: path.join(folder, "door.sock"),
          socketSecret: "DOOR_KEY",
        },
        socketsOffFile: off,
        trafficOrigin: origin,
        trafficSecret: "DOOR_KEY",
        trafficSocket: path.join(folder, "door.sock"),
      },
    })
  );
  const stub = harness(
    { "auth-files": { body: { files: [] } } },
    {
      destinations,
      instances: [{ ...instance, url: origin }],
      secret: (ref) => (ref === "secret://DOOR_KEY" ? DOOR_KEY : KEY),
    }
  );
  const listing = async () => await tagOf(stub.run(call(accountsList, {})));
  try {
    await withDoor(
      () => DOOR_KEY,
      async (port) => {
        await expect
          .poll(async () => await ask(port, "/v1/models", CALLER))
          .toBe(200);
        assert.equal(await listing(), "Success");
        assert.equal(
          reached.at(-1)?.headers.authorization,
          `Bearer ${DOOR_KEY}`
        );
        assert.deepEqual([old, stub.seen], [[], []]);
        await writeFile(off, "");
        reached = [];
        assert.equal(await ask(port, "/v1/models", CALLER), 200);
        assert.equal(await listing(), "Success");
        assert.deepEqual(reached, []);
        assert.equal(old[0]?.headers[DOOR_HEADER], undefined);
        assert.equal(old[0]?.headers.authorization, CALLER.authorization);
        assert.equal(stub.seen[0]?.authorization, `Bearer ${KEY}`);
        await rm(off);
        assert.equal(await ask(port, "/v1/models", CALLER), 200);
        assert.equal(reached.length > 0, true);
      },
      { destinations, proxyPort: beforePort }
    );
  } finally {
    before.closeAllConnections();
    before.close();
  }
});

test("a client key is checked through the door", async () => {
  const check = await Effect.runPromise(
    checkKey(
      {
        connectMs: 1000,
        door: { key: DOOR_KEY, path: path.join(folder, "door.sock") },
        idleMs: 1000,
        instance: "main",
        totalMs: 1000,
        url: new URL(NOWHERE),
      },
      { digest: "x", header: "authorization", sent: CALLER.authorization },
      undefined
    )
  );
  assert.notEqual(check, "unavailable");
  assert.deepEqual(doorKeysSeen(), [DOOR_KEY]);
});

test("the management API is asked through its own socket, and a missing one is no answer", async () => {
  const at = (socket: string) =>
    harness(
      {},
      {
        destinations: decodeDestinations(
          JSON.stringify({
            main: {
              management: {
                origin: NOWHERE,
                secrets: ["TEST_MANAGEMENT_KEY"],
                socket: path.join(folder, socket),
              },
            },
          })
        ),
        instances: [{ ...instance, url: NOWHERE }],
      }
    );
  const stub = at("door.sock");
  const answer = await stub.run(call(accountsList, {}));
  assert.equal(answer._tag, "Success");
  assert.deepEqual(stub.seen, []);
  assert.equal(reached[0]?.url, "/v0/management/auth-files");
  assert.equal(reached[0]?.headers.authorization, `Bearer ${KEY}`);
  const away = await at("nothing.sock").run(call(accountsList, {}));
  assert.ok(away._tag === "Failure");
  assert.match(JSON.stringify(away.failure), /InstanceUnreachable/u);
  assert.match(JSON.stringify(away.failure), /ENOENT/u);
  assert.equal(JSON.stringify(away.failure).includes(folder), false);
});

test("GATEWAY_INSTANCES takes a socket only by a whole path and beside an http origin", () => {
  const main = {
    management: { origin: NOWHERE, secrets: [], socket: "/run/door/a.sock" },
    trafficOrigin: NOWHERE,
    trafficSecret: "DOOR_KEY",
    trafficSocket: "/run/door/t.sock",
  };
  assert.equal(destinationsProblem(JSON.stringify({ main })), null);
  for (const wrong of [
    { trafficSocket: "run/door/t.sock" },
    { trafficSocket: "/run/../t.sock" },
    { trafficSocket: "/run//t.sock" },
    { trafficSocket: "/run/door/" },
    { trafficSocket: `/${"x".repeat(107)}` },
    { trafficSocket: undefined },
    { trafficOrigin: "https://example.com" },
    { trafficOrigin: undefined },
    { trafficSecret: "secret://DOOR_KEY" },
    { management: { ...main.management, origin: "https://example.com" } },
    { management: { origin: NOWHERE, secrets: [], socketSecret: "DOOR_KEY" } },
    { socketsOffFile: "off" },
  ]) {
    assert.equal(
      destinationsProblem(JSON.stringify({ main: { ...main, ...wrong } })),
      "gateway_instances_invalid",
      JSON.stringify(wrong)
    );
  }
});
