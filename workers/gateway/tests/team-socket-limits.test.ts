import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { connect, Server } from "node:net";
import pathsNode from "node:path";
import { setImmediate } from "node:timers/promises";

import { Effect, Exit, Option } from "effect";
import { test, vi } from "vitest";

import { DOOR_LIMITS } from "../src/model-routes.ts";
import { validSocketPath } from "../src/team/managed-socket.ts";
import { TeamUnavailable } from "../src/team/runtime.ts";
import * as transport from "../src/team/transport.ts";
import {
  accepting,
  directory,
  get,
  open,
  recorder,
} from "./team-socket-fixture.ts";

const assertUnavailable = (exit: Awaited<ReturnType<typeof open>>["exit"]) => {
  const failure = Exit.findErrorOption(exit);
  assert.ok(Option.isSome(failure));
  assert.ok(failure.value instanceof TeamUnavailable);
};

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
      assertUnavailable(exit);
    })
  );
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

test("invalid socket bytes are refused before any filesystem lookup", () => {
  const limit = process.platform === "linux" ? 107 : 103;
  assert.equal(validSocketPath("/a\0b"), false);
  assert.equal(validSocketPath(`/${"é".repeat((limit - 1) / 2)}`), true);
  assert.equal(validSocketPath(`/a${"é".repeat((limit - 1) / 2)}`), false);
});

test("a filesystem error at the socket path becomes TeamUnavailable", async () => {
  const { options } = recorder();
  const file = pathsNode.join(directory(), "file");
  writeFileSync(file, "");
  const { exit } = await open(
    pathsNode.join(file, "socket"),
    accepting,
    options
  );
  assertUnavailable(exit);
});

const exchange = async (message: string) => {
  const path = pathsNode.join(directory(), "worker.sock");
  const { options, reached } = recorder();
  const { exit } = await open(path, accepting, options);
  assert.ok(Exit.isSuccess(exit));
  const socket = connect(path);
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  const closed = once(socket, "close");
  socket.end(message);
  await closed;
  return { reached, response: Buffer.concat(chunks).toString() };
};
const old = "GET /livez HTTP/1.0\r\nHost: fixture\r\n\r\n";
const live = "GET /livez HTTP/1.1\r\nHost: fixture\r\n\r\n";
const upgrade = [
  "GET /v1/responses HTTP/1.1",
  "Host: fixture",
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "Authorization: Bearer fixture",
  "",
  "",
].join("\r\n");

test("a first HTTP/1.0 request is refused", async () => {
  const { reached, response } = await exchange(old);
  assert.deepEqual(reached, []);
  assert.equal(response, "");
});

test("an HTTP/1.0 first request closes even with keep-alive", async () => {
  const { reached, response } = await exchange(
    `GET /pool/v1/unknown HTTP/1.0\r\nConnection: keep-alive\r\n\r\n${live}`
  );
  assert.deepEqual(reached, []);
  assert.equal(response, "");
});

test("only a first upgrade can reach authorization", async () => {
  const first = await exchange(upgrade);
  assert.deepEqual(first.reached, ["authorize"]);
  const { reached, response } = await exchange(
    `GET /pool/v1/unknown HTTP/1.1\r\nHost: fixture\r\n\r\n${upgrade}`
  );
  assert.deepEqual(reached, []);
  assert.doesNotMatch(response, /101 Switching Protocols/u);
});

test.each([
  ["unsupported expectation", "Host: fixture\r\nExpect: unsupported\r\n"],
  ["missing Host", ""],
])(
  "a first request with %s leaves no room for an upgrade",
  async (_, headers) => {
    const { reached, response } = await exchange(
      `GET /pool/v1/unknown HTTP/1.1\r\n${headers}\r\n${upgrade}`
    );
    assert.deepEqual(reached, []);
    assert.doesNotMatch(response, /101 Switching Protocols/u);
  }
);

test.each([
  ["health", live, 200],
  [
    "oversize handover",
    "POST /access/v1/device/start HTTP/1.1\r\nHost: fixture\r\nContent-Length: 65536\r\n\r\n",
    413,
  ],
] as const)(
  "the server closes the %s response while the client can still write",
  async (_, message, status) => {
    const path = pathsNode.join(directory(), "worker.sock");
    const { options, reached } = recorder();
    const { exit } = await open(path, accepting, options);
    assert.ok(Exit.isSuccess(exit));
    const socket = connect(path);
    const chunks: Buffer[] = [];
    socket.on("data", (part: Buffer) => {
      chunks.push(part);
      if (status === 413) {
        socket.write(Buffer.alloc(1024));
      }
    });
    // A refused upload can see the reset while the next chunk is in flight.
    socket.on("error", (error: NodeJS.ErrnoException) => {
      assert.ok(
        status === 413 &&
          (error.code === "EPIPE" || error.code === "ECONNRESET")
      );
    });
    const closed = Promise.withResolvers<undefined>();
    socket.once("close", () => {
      closed.resolve(undefined);
    });
    try {
      socket.write(message);
      await Effect.runPromise(
        Effect.promise(async () => {
          await closed.promise;
        }).pipe(Effect.timeout(2000))
      );
    } finally {
      socket.destroy();
    }
    const response = Buffer.concat(chunks).toString();
    assert.ok(response.startsWith(`HTTP/1.1 ${status} `));
    assert.match(response, /\r\nconnection: close\r\n/iu);
    assert.deepEqual(reached, status === 200 ? ["/livez"] : []);
  }
);

test.each(["peer", "listener"])(
  "the front checks the %s again after admission",
  async (which) => {
    const { options, reached } = recorder();
    const listen = vi.spyOn(Server.prototype, "listen");
    const build = vi.spyOn(transport, "teamDoor");
    try {
      const path = pathsNode.join(directory(), "worker.sock");
      const { exit } = await open(
        path,
        async (socket) => {
          if (which === "peer") {
            socket.destroy();
          } else {
            assert.ok(front instanceof Server);
            front.close();
          }
          return await Promise.resolve(true);
        },
        options
      );
      assert.ok(Exit.isSuccess(exit));
      const [front] = listen.mock.contexts;
      assert.ok(front instanceof Server);
      assert.equal(front.maxConnections, DOOR_LIMITS.maxConnections);
      const [result] = build.mock.results;
      assert.ok(result?.type === "return");
      const door = result.value;
      assert.equal(door.server.maxRequestsPerSocket, 1);
      let attached = 0;
      door.server.on("connection", () => {
        attached += 1;
      });
      assert.equal(await get(path, "/livez"), "closed");
      await setImmediate();
      assert.equal(attached, 0);
      assert.deepEqual(reached, []);
    } finally {
      listen.mockRestore();
      build.mockRestore();
    }
  }
);

test("a handover POST without content length is refused", async () => {
  const { response, reached } = await exchange(
    "POST /access/v1/device/start HTTP/1.1\r\nHost: fixture\r\n\r\n"
  );
  assert.match(response, /^HTTP\/1\.1 400/u);
  assert.deepEqual(reached, []);
});

test("a GET on a handover path stays closed without POST framing checks", async () => {
  const { response, reached } = await exchange(
    "GET /access/v1/device/start HTTP/1.1\r\nHost: fixture\r\n\r\n"
  );
  assert.match(response, /^HTTP\/1\.1 404/u);
  assert.deepEqual(reached, []);
});
