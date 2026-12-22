import assert from "node:assert/strict";
import { once } from "node:events";

import { test, vi } from "vitest";

import {
  exchange,
  listen,
  ready,
  reply,
  request,
} from "./socket-status-fixture.ts";

const unavailable =
  "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
const withoutDate = (value: string) => value.replace(/^Date: .*$/imu, "");

test("the verified socket samples the writer for each request and sends only the closed reply", async () => {
  const { status, read, health } = await listen();
  status.restartTracking = true;
  status.fieldRefusals?.record("generate");
  const starting = reply('{"protocol":1,"ready":false,"reason":"starting"}');
  assert.equal(await read(), starting);
  status.probe = async () => {
    await Promise.resolve(undefined);
  };
  assert.equal(await read(), ready);
  status.draining = true;
  assert.equal(
    await read(),
    reply('{"protocol":1,"ready":false,"reason":"draining"}')
  );
  status.draining = false;
  status.probe = async () =>
    await Promise.reject(
      new Error("private account owner caller usage diagnostic")
    );
  assert.equal(await read(), starting);
  assert.deepEqual(health, []);
});

test.each(["access_unavailable", "ledger_unavailable", "stopped"] as const)(
  "the socket reports %s byte for byte",
  async (reason) => {
    const { read, status } = await listen();
    status.probe = async () => await Promise.resolve(reason);
    const bytes = await read();
    assert.equal(
      bytes,
      reply(`{"protocol":1,"ready":false,"reason":"${reason}"}`)
    );
    assert.ok(Buffer.byteLength(bytes) <= 512);
  }
);

test.each([
  { launch: undefined },
  { launch: {} },
  { launch: { runSequence: 12 } },
  { launch: { launchOrdinal: 1 } },
  { beforeLease: true },
  { launch: { runSequence: 0, launchOrdinal: 1 } },
])(
  "incomplete launch or missing lease gives only an empty 503 for %j",
  async (setup) => {
    const { read, status } = await listen(setup);
    assert.equal(await read(), unavailable);
    status.probe = async () => {
      await Promise.resolve(undefined);
    };
    assert.equal(await read(), unavailable);
  }
);

test("only the single private read can sample status or obtain a tuple", async () => {
  const { read, status } = await listen();
  let samples = 0;
  status.probe = async () => {
    samples += 1;
    await Promise.resolve(undefined);
  };
  const malformed = [
    request.replace("GET", "POST"),
    request.replace("status", "status?generation=7"),
    request.replace("status", "status/extra"),
    request.replace("1.1", "1.0"),
    request.replace("localhost", "other"),
    request.replace("close", "keep-alive"),
    request.replace("close", "Upgrade\r\nUpgrade: websocket"),
    request.replace("close\r\n\r\n", "close\r\nContent-Length: 1\r\n\r\nx"),
    request.replace(
      "close\r\n\r\n",
      "close\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"
    ),
    ...[
      "Host: localhost",
      "Cookie: private",
      "Authorization: private",
      "Forwarded: private",
      "Content-Length: 0",
      "RunSequence: 7\r\nLaunchOrdinal: 8\r\nGeneration: 9",
    ].map((header) => request.replace("close", `close\r\n${header}`)),
    request.replace("close", "keep-alive") + request,
  ];
  await Promise.all(
    malformed.map(async (raw) => {
      const bytes = await read(raw);
      assert.doesNotMatch(bytes, /200 OK|runSequence|protocol|private/u);
    })
  );
  assert.equal(samples, 0);
  assert.equal(await read(), ready);
  assert.equal(samples, 1);
});

test("peer refusal gives no bytes and never calls the probe", async () => {
  let checked = false;
  const { status, read } = await listen({
    peer: async () => {
      checked = true;
      return await Promise.resolve(false);
    },
  });
  let sampled = false;
  status.probe = async () => {
    sampled = true;
    await Promise.resolve(undefined);
  };
  assert.equal(await read(), "");
  assert.ok(checked);
  assert.equal(sampled, false);
});

test("readyz stays code-only and a door without the hook keeps its ordinary 404", async () => {
  const { read, health } = await listen();
  const bytes = await read(
    request.replace("/internal/managed/status", "/readyz")
  );
  assert.match(bytes, /^HTTP\/1\.1 200 OK\r\n/u);
  assert.doesNotMatch(bytes, /protocol|generation|runSequence/u);
  assert.deepEqual(health, ["/readyz"]);
  const ordinary = await listen({ withoutHook: true });
  const absent = await ordinary.read();
  assert.match(absent, /^HTTP\/1\.1 404 Not Found\r\n/u);
  assert.equal(
    withoutDate(absent),
    withoutDate(await ordinary.read(request.replace("status", "absent")))
  );
  const variants = [
    "/internal/managed/status?x",
    "/internal/managed/status/",
    "http://localhost/internal/managed/status",
    "/internal/managed/%73tatus",
  ];
  await Promise.all(
    variants.map(async (target) => {
      const raw = request.replace("/internal/managed/status", target);
      assert.equal(withoutDate(await read(raw)), withoutDate(absent));
    })
  );
});

test("a slow peer check and probe can still give a complete late positive", async () => {
  const verifying = Promise.withResolvers<undefined>();
  const verified = Promise.withResolvers<boolean>();
  const probing = Promise.withResolvers<undefined>();
  const probed = Promise.withResolvers<undefined>();
  const { read, status } = await listen({
    peer: async () => {
      verifying.resolve(undefined);
      return await verified.promise;
    },
  });
  status.probe = async () => {
    probing.resolve(undefined);
    await probed.promise;
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = read();
    await verifying.promise;
    await vi.advanceTimersByTimeAsync(1200);
    verified.resolve(true);
    await probing.promise;
    await vi.advanceTimersByTimeAsync(1100);
    probed.resolve(undefined);
    assert.equal(await result, ready);
  } finally {
    vi.useRealTimers();
  }
});

test("a disconnected reader cannot leave its pending sample for another connection", async () => {
  const probing = Promise.withResolvers<undefined>();
  const probed = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<undefined>();
  const { file, status, read } = await listen({
    peer: async (socket) => {
      socket.once("close", () => {
        closed.resolve(undefined);
      });
      return await Promise.resolve(true);
    },
  });
  status.probe = async () => {
    probing.resolve(undefined);
    await probed.promise;
  };
  const { client, response } = exchange(file);
  await probing.promise;
  const done = once(client, "close");
  client.destroy();
  await done;
  await closed.promise;
  assert.equal(await response, "");
  status.probe = async () => await Promise.resolve("stopped" as const);
  probed.resolve(undefined);
  assert.equal(
    await read(),
    reply('{"protocol":1,"ready":false,"reason":"stopped"}')
  );
});
