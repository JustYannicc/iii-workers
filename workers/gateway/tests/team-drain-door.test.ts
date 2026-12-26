// What a caller gets from the writer's own socket while the writer drains.
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";

import { Effect, Fiber, Option } from "effect";
import { waitFor } from "iii-effect";
import { check } from "iii-effect-adapters/generation";
import { test, vi } from "vitest";
import { WebSocket } from "ws";

import { socketDoor } from "../src/team/managed-socket.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { Refusal } from "../src/team/transport.ts";
import { responseOf } from "./relay-fixtures.ts";
import { inbox } from "./team-door-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import {
  accepting,
  directory as socketDirectory,
} from "./team-socket-fixture.ts";
import { proxySocket } from "./team-takeover.ts";
import {
  configFor,
  directory,
  envelope,
  post,
  vaultFixture,
} from "./team-vault-fixture.ts";

const unused = async () => {
  await Promise.reject(new Error("unexpected route"));
};

type Body = Readonly<Record<string, string | boolean>>;

const turn = { model: "version", stream: true };
const create = JSON.stringify({ type: "response.create", model: "version" });

const serve = Effect.gen(function* serveSocket() {
  const dir = yield* directory;
  const config = configFor(dir);
  const path = `${dir}/worker.sock`;
  const proxy = yield* proxySocket(config);
  const vault = yield* vaultFixture;
  const active = yield* owner(
    config,
    vault,
    1,
    undefined,
    undefined,
    socketDoor(path, accepting).open
  );
  const send = async (url: string, method: string, body?: Body) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const req = request({
      socketPath: path,
      path: url,
      method,
      headers: {
        ...(url.startsWith("/v1/") && {
          authorization: `Bearer ${accessKey()}`,
        }),
        "content-type": "application/json",
        "content-length": Buffer.byteLength(text),
      },
    });
    const response = responseOf(req);
    req.end(text);
    return await response;
  };
  const socket = () =>
    new WebSocket(`ws+unix://${path}:/v1/responses`, {
      headers: { authorization: `Bearer ${accessKey()}` },
    });
  const connect = Effect.promise(async () => {
    const ws = socket();
    const events = inbox(ws);
    const closing = async () => {
      await once(ws, "close");
    };
    const closed = closing();
    await once(ws, "open");
    // A cut socket fails the test instead of leaving it to wait.
    const cut = async (): Promise<never> => {
      await closed;
      throw new Error("The socket was cut");
    };
    const unlessCut = async <A>(next: Promise<A>) =>
      await Promise.race([next, cut()]);
    const next = Effect.promise(async () => await unlessCut(events.next()));
    const gone = Effect.promise(async () => {
      await closed;
    });
    return { ws, next, gone, unlessCut };
  });
  const drain = Effect.gen(function* beginDrain() {
    active.service.interruptUnsafe();
    yield* Effect.yieldNow.pipe(
      Effect.repeat({ while: () => !active.status.draining })
    );
  });
  // Long enough for a writer that waits for nothing to release its lease.
  const waits = Effect.gen(function* stillDraining() {
    const ended = yield* Fiber.await(active.service).pipe(
      Effect.timeoutOption("400 millis")
    );
    assert.ok(Option.isNone(ended), "the writer did not wait");
    yield* check(active.token);
  });
  const released = Effect.gen(function* stopped() {
    yield* active.stopped;
    assert.equal(yield* Effect.isFailure(check(active.token)), true);
  });
  return {
    active,
    config,
    connect,
    drain,
    proxy,
    released,
    send,
    socket,
    vault,
    waits,
  };
});

const read = async (res: IncomingMessage) => {
  let text = "";
  for await (const chunk of res) {
    text += String(chunk);
  }
  return text;
};

const run = async <E>(
  body: Effect.Effect<void, E, Effect.Services<typeof serve>>
) => {
  await Effect.runPromise(
    body.pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(20_000))
  );
};

test("a request cut before its first byte must not be sent again", async () => {
  await run(
    Effect.gen(function* cut() {
      const { active, proxy, send, drain, released } = yield* serve;
      const taken = proxy.silence();
      const reply = send("/v1/responses", "POST", { model: "version" });
      yield* Effect.promise(async () => {
        await taken;
      });
      yield* drain;
      yield* active.scheduler.adjust(4000);
      const res = yield* Effect.promise(async () => await reply);
      assert.equal(res.statusCode, 502);
      assert.equal(res.headers["x-should-retry"], "false");
      assert.equal(res.headers["retry-after"], undefined);
      res.resume();
      yield* released;
      assert.equal(proxy.attempts.length, 1);
    })
  );
});

test("the last WebSocket answer gets its ending before the lease is released", async () => {
  await run(
    Effect.gen(function* ending() {
      const { active, proxy, connect, drain, waits, released } = yield* serve;
      const { ws, next, gone, unlessCut } = yield* connect;
      ws.send(create);
      assert.match(yield* next, /output_text\.delta/u);
      yield* drain;
      // The key is checked once more between settlement and the ending.
      const held = active.holdVerify();
      proxy.resume();
      const answer = yield* Effect.promise(async () => await unlessCut(held));
      yield* waits;
      answer();
      assert.match(yield* next, /output_text\.delta/u);
      assert.match(yield* next, /response\.completed/u);
      yield* released;
      yield* gone;
    })
  );
});

test("a caller who leaves before the ending does not hold the lease", async () => {
  await run(
    Effect.gen(function* leaves() {
      const { active, proxy, connect, drain, released } = yield* serve;
      const { ws, next, gone, unlessCut } = yield* connect;
      ws.send(create);
      yield* next;
      yield* drain;
      const held = active.holdVerify();
      proxy.resume();
      yield* Effect.promise(async () => await unlessCut(held));
      ws.terminate();
      yield* gone;
      yield* released;
    })
  );
});

test("a drain refuses new requests with a wait and lets the running answer finish", async () => {
  await run(
    Effect.gen(function* refuses() {
      const { proxy, send, socket, connect, drain, released } = yield* serve;
      const idle = yield* connect;
      const live = yield* Effect.promise(
        async () => await send("/v1/responses", "POST", turn)
      );
      assert.equal(live.statusCode, 200);
      const answer = read(live);
      yield* drain;
      for (const [url, method, body] of [
        ["/v1/responses", "POST", turn],
        ["/v1/models", "GET", undefined],
      ] as const) {
        const res = yield* Effect.promise(
          async () => await send(url, method, body)
        );
        assert.equal(res.statusCode, 503, url);
        assert.equal(res.headers["retry-after"], "5", url);
        assert.equal(res.headers["x-should-retry"], undefined, url);
        res.resume();
      }
      const upgrade = yield* Effect.promise(async () => {
        const refused = Promise.withResolvers<IncomingMessage>();
        const ws = socket();
        ws.on("error", refused.reject);
        ws.once("unexpected-response", (_req, res) => {
          refused.resolve(res);
        });
        const res = await refused.promise;
        ws.terminate();
        return res;
      });
      assert.equal(upgrade.statusCode, 503);
      assert.equal(upgrade.headers["retry-after"], "5");
      // An open socket is told, and stays open for the caller to decide.
      idle.ws.send(create);
      assert.deepEqual(JSON.parse(yield* idle.next), {
        type: "error",
        status: 503,
        error: { code: "unavailable", message: "unavailable" },
      });
      assert.equal(idle.ws.readyState, WebSocket.OPEN);
      proxy.resume();
      assert.match(
        yield* Effect.promise(async () => await answer),
        /response\.completed/u
      );
      assert.equal(live.complete, true);
      yield* released;
      yield* idle.gone;
      assert.equal(proxy.attempts.length, 1);
    })
  );
});

test("an open socket without an answer does not hold the drain", async () => {
  await run(
    Effect.gen(function* idles() {
      const { connect, drain, released } = yield* serve;
      const { gone } = yield* connect;
      yield* drain;
      yield* released;
      yield* gone;
    })
  );
});

test("a sign-in in flight gets its answer before the drain goes on", async () => {
  await run(
    Effect.gen(function* signsIn() {
      const { active, send, drain, waits, released } = yield* serve;
      const reply = send("/access/v1/device/start", "POST", {});
      const answer = yield* Effect.promise(async () => await active.exchanged);
      yield* drain;
      yield* waits;
      const late = yield* Effect.promise(
        async () => await send("/access/v1/device/start", "POST", {})
      );
      assert.equal(late.statusCode, 503);
      late.resume();
      answer();
      const res = yield* Effect.promise(async () => await reply);
      assert.equal(res.statusCode, 200);
      assert.equal(
        yield* Effect.promise(async () => await read(res)),
        '{"interval":5}'
      );
      yield* released;
    })
  );
});

test("a sign-in that never ends holds the drain for a fifth of its time at most", async () => {
  await run(
    Effect.gen(function* hangs() {
      const { active, send, drain, waits, released } = yield* serve;
      const outcome = async () => {
        try {
          const res = await send("/access/v1/device/start", "POST", {});
          return String(res.statusCode);
        } catch {
          return "closed";
        }
      };
      const reply = outcome();
      yield* Effect.promise(async () => await active.exchanged);
      yield* drain;
      yield* active.scheduler.adjust(999);
      yield* waits;
      yield* active.scheduler.adjust(1);
      yield* released;
      assert.equal(yield* Effect.promise(async () => await reply), "closed");
    })
  );
});

test("the periodic key check goes on during a drain", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await run(
      Effect.gen(function* checks() {
        const { active, proxy, send, drain, released } = yield* serve;
        const live = yield* Effect.promise(
          async () => await send("/v1/responses", "POST", turn)
        );
        const answer = read(live);
        yield* drain;
        const held = active.holdVerify();
        const before = active.verified();
        vi.advanceTimersByTime(25_000);
        const reply = yield* Effect.promise(async () => await held);
        reply();
        proxy.resume();
        assert.match(
          yield* Effect.promise(async () => await answer),
          /response\.completed/u
        );
        assert.equal(active.verified(), before + 1);
        assert.equal(live.complete, true);
        yield* released;
      })
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a caller who stops reading holds one place, however many turns arrive", async () => {
  const large = JSON.stringify({
    type: "response.completed",
    text: "x".repeat(6 * 1024 * 1024),
  });
  const first = Promise.withResolvers<undefined>();
  let turns = 0;
  const refusals: Refusal[] = [];
  const door = teamDoor({
    authorize: async () =>
      await Promise.resolve({
        discover: async () => await Promise.resolve([]),
        recheck: async () => {
          await Promise.resolve();
        },
        dispatch: async (_request, output) => {
          turns += 1;
          first.resolve(undefined);
          output.sendEvent?.(large);
          return await Promise.resolve(refusals.at(0));
        },
      }),
    access: unused,
    console: unused,
    health: async () => await Promise.resolve(true),
    totalMs: 60_000,
  });
  const accepted = Promise.withResolvers<Socket>();
  door.server.on("upgrade", (_req, socket) => {
    assert.ok(socket instanceof Socket);
    accepted.resolve(socket);
  });
  const socketPath = `${socketDirectory()}/worker.sock`;
  door.server.listen(socketPath);
  await once(door.server, "listening");
  const ws = new WebSocket(`ws+unix://${socketPath}:/v1/responses`, {
    headers: { authorization: `Bearer ${accessKey()}` },
  });
  try {
    const events = inbox(ws);
    await once(ws, "open");
    const socket = await accepted.promise;
    ws.send(create);
    await first.promise;
    ws.pause();
    // The ending is stuck in the door now. The next turn arrives behind it.
    const { bytesRead } = socket;
    ws.send(create);
    await Effect.runPromise(
      waitFor("the second turn", () => socket.bytesRead > bytesRead)
    );
    await setImmediate();
    assert.equal(turns, 1);
    ws.resume();
    const endings = [await events.next(), await events.next()];
    assert.deepEqual(
      endings.map((ending) => ending.length),
      [large.length, large.length]
    );
    assert.equal(turns, 2);
  } finally {
    ws.terminate();
    door.close();
  }
});

test("a sign-in being completed can still store its record, and no refresh starts beside it", async () => {
  await run(
    Effect.gen(function* stores() {
      const { active, config, vault, send, drain, released } = yield* serve;
      const signedIn = { expected: vault.current(), value: envelope() };
      const reply = send("/access/v1/device/start", "POST", {});
      const answer = yield* Effect.promise(async () => await active.exchanged);
      yield* drain;
      assert.equal(yield* post(config, signedIn, "claim"), 403);
      assert.equal(vault.swaps(), 0);
      assert.equal(yield* post(config, signedIn), 200);
      assert.ok(vault.current() === signedIn.value);
      answer();
      const res = yield* Effect.promise(async () => await reply);
      assert.equal(res.statusCode, 200);
      res.resume();
      yield* released;
      assert.equal(vault.swaps(), 1);
    })
  );
});
