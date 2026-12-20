import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import pathsNode from "node:path";

import { boundAccessClient } from "access/client";
import { Effect, Exit, Scope, Redacted, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  check,
} from "iii-effect-adapters/generation";
import { handoverRoutes } from "managed-contract/routes";
import { onTestFinished, test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { readStatus, socketDoor } from "../src/team/managed.ts";
import type { AcceptPeer } from "../src/team/managed.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { statusHolder } from "../src/team/runtime.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import { postgres } from "./team-postgres.ts";

// A door whose every dependency records that it was reached. No test here
// gets as far as admission: the socket and its routes are the subject.
const recorder = () => {
  const reached: string[] = [];
  const options: DoorOptions = {
    authorize: async () => {
      reached.push("authorize");
      return await Promise.reject(new Error("not in this test"));
    },
    access: async () => {
      reached.push("access");
      await Promise.reject(new Error("unexpected access route"));
    },
    console: async () => {
      reached.push("console");
      await Promise.reject(new Error("unexpected console route"));
    },
    health: async (probe) => {
      reached.push(probe);
      return await Promise.resolve(true);
    },
    totalMs: 60_000,
  };
  return { reached, options };
};

const directory = () => {
  const dir = mkdtempSync(pathsNode.join(tmpdir(), "pools-socket-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};

const open = async (path: string, accept: AcceptPeer, options: DoorOptions) => {
  const scope = Scope.makeUnsafe();
  const exit = await Effect.runPromiseExit(
    socketDoor(path, accept)
      .open(options)
      .pipe(Effect.provideService(Scope.Scope, scope))
  );
  const close = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  onTestFinished(close);
  return { exit, close };
};

const get = async (path: string, url: string) => {
  const { promise, resolve } = Promise.withResolvers<
    { status: number; body: string } | "closed"
  >();
  const req = request({ socketPath: path, path: url, method: "GET" }, (res) => {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    res.on("end", () => {
      resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString(),
      });
    });
  });
  req.on("error", () => {
    resolve("closed");
  });
  req.end();
  return await promise;
};

const accepting: AcceptPeer = async () => await Promise.resolve(true);

test("an existing path is never replaced: startup refuses", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  writeFileSync(path, "");
  const { reached, options } = recorder();
  const { exit } = await open(path, accepting, options);
  assert.equal(Exit.isFailure(exit), true);
  assert.equal(statSync(path).isFile(), true);
  assert.deepEqual(reached, []);
});

test("the socket is created for its owner and group only", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options } = recorder();
  const { exit } = await open(path, accepting, options);
  assert.equal(Exit.isSuccess(exit), true);
  const stat = statSync(path);
  assert.equal(stat.isSocket(), true);
  assert.equal(stat.mode % 0o1000, 0o660);
});

test("a peer the check refuses is closed before anything is read", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { reached, options } = recorder();
  let asked = 0;
  let paused = false;
  let bytes = -1;
  const refusing: AcceptPeer = async (socket) => {
    paused = socket.isPaused();
    bytes = socket.bytesRead;
    asked += 1;
    return await Promise.resolve(false);
  };
  await open(path, refusing, options);
  assert.equal(await get(path, "/livez"), "closed");
  assert.equal(asked, 1);
  assert.equal(paused, true);
  assert.equal(bytes, 0);
  assert.deepEqual(reached, []);
});

const failing: AcceptPeer = async () =>
  await Promise.reject(new Error("no answer"));

test("a peer check that fails is a refusal", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { reached, options } = recorder();
  await open(path, failing, options);
  assert.equal(await get(path, "/livez"), "closed");
  assert.deepEqual(reached, []);
});

test("an accepted peer reaches the door and unknown control routes stay closed", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { reached, options } = recorder();
  await open(path, accepting, options);
  const live = await get(path, "/livez");
  assert.notEqual(live, "closed");
  assert.equal(live === "closed" ? 0 : live.status, 200);
  await Promise.all(
    ["/access/v1/device", "/pool/v1/status"].map(async (route) => {
      const answer = await get(path, route);
      assert.notEqual(answer, "closed");
      assert.equal(answer === "closed" ? 0 : answer.status, 404);
    })
  );
  assert.deepEqual(reached, ["/livez"]);
});

test("shutdown removes the socket, so the next start can bind it again", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options } = recorder();
  const first = await open(path, accepting, options);
  await first.close();
  assert.equal(statSync(path, { throwIfNoEntry: false }), undefined);
  const second = await open(path, accepting, options);
  assert.equal(Exit.isSuccess(second.exit), true);
});

test("the status is the closed shape: ready, a reason, or starting when the probe fails", async () => {
  const holder = statusHolder();
  assert.deepEqual(await readStatus(holder), {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  holder.probe = async () => {
    await Promise.resolve(undefined);
  };
  assert.deepEqual(await readStatus(holder), { protocol: 1, ready: true });
  holder.probe = async () => await Promise.resolve("stopped");
  assert.deepEqual(await readStatus(holder), {
    protocol: 1,
    ready: false,
    reason: "stopped",
  });
  holder.probe = async () => await Promise.reject(new Error("private detail"));
  assert.deepEqual(await readStatus(holder), {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
});

const post = async (
  path: string,
  url: string,
  key?: string,
  bytes?: number,
  headers: Record<string, string> = {}
) => {
  const { promise, resolve, reject } = Promise.withResolvers<{
    status: number;
    body: string;
  }>();
  const req = request(
    {
      socketPath: path,
      path: url,
      agent: false,
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
        });
      });
    }
  );
  if (key !== undefined) {
    req.setHeader("authorization", `Bearer ${key}`);
  }
  req.on("error", reject);
  if (bytes === undefined) {
    req.end(JSON.stringify({ model: "fixture" }));
  } else {
    // The listener decides from the declared length before reading any body.
    req.setHeader("content-length", bytes);
    req.flushHeaders();
  }
  return await promise;
};

test("every reserved handover POST stays closed even for an accepted peer", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  await open(path, accepting, options);
  await Promise.all(
    handoverRoutes.map(async (row) => {
      const answer = await post(
        path,
        row.path,
        row.bearer === "none" ? undefined : "s".repeat(43)
      );
      assert.equal(answer.status, 404, row.path);
      assert.equal(answer.body, "");
      assert.ok(Buffer.byteLength(answer.body) <= row.maxReplyBytes);
    })
  );
  assert.deepEqual(reached, []);
});

test("the listener refuses Sec-Fetch-Site but accepts Sec-Fetch-Mode on closed routes", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  await open(path, accepting, options);
  const url = "/access/v1/device/start";
  const browser = await post(path, url, undefined, 2, {
    "Sec-Fetch-Site": "same-origin",
  });
  assert.equal(browser.status, 400);
  const node = await post(path, url, undefined, 2, {
    "Sec-Fetch-Mode": "cors",
  });
  assert.equal(node.status, 404);
  assert.deepEqual(reached, []);
});

test("the listener checks the declared body cap of each closed row before routing", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  await open(path, accepting, options);
  await Promise.all(
    handoverRoutes.map(async (row) => {
      const key = row.bearer === "none" ? undefined : "s".repeat(43);
      const limit = await post(path, row.path, key, row.maxBodyBytes);
      assert.equal(limit.status, 404, row.path);
      assert.deepEqual(
        await post(path, row.path, key, row.maxBodyBytes + 1),
        { status: 413, body: "" },
        row.path
      );
    })
  );
  assert.deepEqual(reached, []);
});

test("malformed and noncanonical socket paths refuse before binding", async () => {
  const { options } = recorder();
  const dir = directory();
  await Promise.all(
    [
      "relative",
      `${dir}//a`,
      `${dir}/./b`,
      `${dir}/../c`,
      `${dir}/`,
      `/${"a".repeat(108)}`,
      `${dir}/bad\0socket`,
    ].map(async (path) => {
      const { exit } = await open(path, accepting, options);
      assert.ok(Exit.isFailure(exit), path);
    })
  );
});

test("a hanging peer check closes the socket without reading a request", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  const peer = Promise.withResolvers<boolean>();
  await open(path, async () => await peer.promise, options);
  assert.equal(await get(path, "/livez"), "closed");
  assert.deepEqual(reached, []);
});

test("a personal proxy key cannot reach dispatch, the outbox or personal turn events", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options } = recorder();
  const events: string[] = [];
  let upstream = 0;
  await Effect.runPromise(
    Effect.gen(function* rejectPersonal() {
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const sql = yield* SqlClient.SqlClient;
      const outbox = yield* openOutbox(token);
      const router = makeRouter({
        pool: token.pool,
        generation: token.generation,
        check: check(token),
        inventory: Effect.succeed([]),
        key: Redacted.make(randomUUID()),
        maxAgeMs: 60_000,
        maxQueue: 1,
        maxWaitMs: 1000,
        pinMs: 10_000,
      });
      const run = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const authorize = authorization({
        fresh: () => true,
        access: boundAccessClient(1, token),
        router,
        outbox,
        check: check(token),
        restored: Effect.succeed(true),
        fault: () => Effect.die("unexpected write"),
        stopped: () => false,
        proxy: {
          dispatch: async () => {
            upstream += 1;
            return await Promise.resolve(Response.json({}));
          },
        },
        readCatalog: async () => await Promise.resolve([]),
        run: async (task, signal) => await run(task, { signal }),
        reserve: { tokens: 10, micros: 10, basisPoints: 10 },
      });
      const listenUntilFailure = yield* socketDoor(path, accepting).open({
        ...options,
        authorize,
      });
      const listener = yield* Effect.forkChild(listenUntilFailure);
      const reply = yield* Effect.promise(
        async () => await post(path, "/v1/responses", `sk-${randomUUID()}`)
      );
      assert.equal(listener.pollUnsafe(), undefined);
      assert.equal(reply.status, 401);
      assert.deepEqual(JSON.parse(reply.body), {
        error: { code: "unauthorized", message: "unauthorized" },
      });
      assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          postgres,
          testLayer({
            intercept: ({ functionId }, proceed) => {
              events.push(functionId);
              return proceed;
            },
          })
        )
      )
    )
  );
  assert.equal(upstream, 0);
  assert.deepEqual(events, []);
});

test("the managed socket closes even a 404 and never runs a pipelined request", async () => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  await open(path, accepting, options);
  const socket = connect(path);
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  const closed = once(socket, "close");
  socket.write(
    "POST /pool/v1/unknown HTTP/1.1\r\nHost: fixture\r\nContent-Length: 0\r\n\r\nGET /livez HTTP/1.1\r\nHost: fixture\r\n\r\n"
  );
  await closed;
  const response = Buffer.concat(chunks).toString();
  assert.match(response, /^HTTP\/1\.1 404/u);
  assert.match(response, /\r\nconnection: close\r\n/iu);
  assert.deepEqual(reached, []);
});
