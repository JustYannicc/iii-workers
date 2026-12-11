// HttpClient, HttpServer and sockets from @effect/platform-node next to functions served on
// `testLayer`: whether a request leaves in the invocation's trace, and whether what listens on a
// port of the worker's own stops with the worker.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";

import {
  NodeHttpClient,
  NodeHttpServer,
  NodeSocket,
  NodeSocketServer,
} from "@effect/platform-node";
import { Effect, Exit, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import { SocketServer } from "effect/socket";
import type { Socket } from "effect/socket";
import { call, defineFunction, implement, serve } from "iii-effect";

import { at, eventOf, runServed } from "./support/in-process-served.ts";

const LOOPBACK = "127.0.0.1";

/** Whether a TCP connection to the port on loopback is refused. */
const refused = async (port: number) => {
  const socket = connect({ host: LOOPBACK, port });
  try {
    await once(socket, "connect");
    socket.destroy();
    return false;
  } catch {
    return true;
  }
};

/** A plain node:http server on loopback that records each request's headers. */
const recordingServer = async () => {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers);
    response.end("pong");
  });
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  const close = async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  };
  return { close, seen, url: `http://${LOOPBACK}:${port}/ping` };
};

const fetchUrl = defineFunction({
  description: "Fetches a URL with the worker's HttpClient.",
  id: "effx-in-process::fetch",
  input: Schema.Struct({ url: Schema.String }),
  output: Schema.Struct({ body: Schema.String }),
});

const fetchLive = implement(fetchUrl, ({ url }) =>
  Effect.gen(function* fetchIt() {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    return { body: yield* response.text };
  }).pipe(Effect.orDie)
);

const clientTest = async (
  name: string,
  client: Layer.Layer<HttpClient.HttpClient>
) => {
  await test(`${name} sends a request in the invocation's trace`, async () => {
    const server = await recordingServer();
    try {
      const { events, exit } = await runServed(
        serve(fetchLive).pipe(Layer.provide(client)),
        call(fetchUrl, { url: server.url })
      );
      assert.ok(Exit.isSuccess(exit), String(exit));
      assert.equal(exit.value.body, "pong");
      const traceparent = server.seen[0]?.traceparent;
      assert.equal(typeof traceparent, "string");
      // version-traceid-spanid-flags: the request carries the invocation's trace id.
      assert.equal(
        String(traceparent).split("-")[1],
        eventOf(events, fetchUrl.id).traceId
      );
    } finally {
      await server.close();
    }
  });
};

await clientTest("FetchHttpClient", FetchHttpClient.layer);
await clientTest("NodeHttpClient undici", NodeHttpClient.layerUndici);
await clientTest("NodeHttpClient node:http", NodeHttpClient.layerNodeHttp);

const ping = defineFunction({
  description: "Answers pong.",
  id: "effx-in-process::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({ pong: Schema.Boolean }),
});

const pingLive = implement(ping, () => Effect.succeed({ pong: true }));

await test("an HttpServer on a port of the worker's own serves next to iii functions and stops with the worker", async () => {
  const server = createServer();
  const portOf = () => {
    const address = server.address();
    return typeof address === "object" && address !== null ? address.port : 0;
  };
  const app = HttpRouter.serve(
    HttpRouter.add(
      "GET",
      "/hello",
      Effect.gen(function* hello() {
        // A route may call the worker's functions: it is not an invocation, so no caller is named.
        const { pong } = yield* call(ping, {});
        yield* Effect.log("route ran");
        return HttpServerResponse.text(pong ? "hello" : "no");
      }).pipe(Effect.orDie)
    ),
    { disableListenLog: true, disableLogger: true }
  ).pipe(
    Layer.provide(
      NodeHttpServer.layer(() => server, { host: LOOPBACK, port: 0 })
    )
  );
  let port = 0;
  const { events, exit } = await runServed(
    Layer.mergeAll(serve(pingLive), app),
    Effect.gen(function* whileServing() {
      port = portOf();
      const answer = yield* Effect.promise(
        async () => await fetch(`http://${LOOPBACK}:${port}/hello`)
      );
      const viaIii = yield* call(ping, {});
      return {
        body: yield* Effect.promise(async () => await answer.text()),
        viaIii,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.body, "hello");
  assert.equal(exit.value.viaIii.pong, true);
  assert.notEqual(port, 0);
  assert.equal(await refused(port), true);
  // Two events, both of ping: the route's own work (and its Effect.log) is on no wide event.
  assert.equal(events.length, 2);
  const routeCall = events.find(
    (event) => at(event, "iii", "caller") === undefined
  );
  assert.ok(routeCall !== undefined);
  assert.equal(
    events.some((event) => JSON.stringify(event).includes("route ran")),
    false
  );
});

const echo = defineFunction({
  description: "Sends text to the worker's socket server and returns the echo.",
  id: "effx-in-process::echo",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ echoed: Schema.String }),
});

const echoLive = implement(echo, ({ text }) =>
  Effect.gen(function* sendOverSocket() {
    const { address } = yield* SocketServer.SocketServer;
    const port = address._tag === "UnixPathAddress" ? 0 : address.port;
    // The connection belongs to the invocation's scope.
    const socket = yield* NodeSocket.makeNet({ host: LOOPBACK, port });
    const writer = yield* socket.writer;
    const reader = yield* socket.reader;
    yield* writer.write(text);
    const chunks = yield* reader.pull;
    const decoder = new TextDecoder();
    return {
      echoed: chunks
        .map((chunk) =>
          typeof chunk === "string" ? chunk : decoder.decode(chunk)
        )
        .join(""),
    };
  }).pipe(Effect.orDie)
);

const echoConnection = (socket: Socket.Socket) =>
  Effect.gen(function* echoBack() {
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    while (true) {
      yield* writer.writeAll(yield* reader.pull);
    }
  }).pipe(Effect.scoped, Effect.ignore);

await test("NodeSocket reaches a NodeSocketServer of the worker's own from a handler; the server stops with the worker", async () => {
  let port = 0;
  const echoServer = Layer.effectDiscard(
    Effect.gen(function* runEcho() {
      const server = yield* SocketServer.SocketServer;
      port =
        server.address._tag === "UnixPathAddress" ? 0 : server.address.port;
      yield* Effect.forkScoped(server.run(echoConnection));
    })
  );
  const socketServer: Layer.Layer<SocketServer.SocketServer, unknown> =
    NodeSocketServer.layer({ host: LOOPBACK, port: 0 });
  const { events, exit } = await runServed(
    Layer.mergeAll(serve(echoLive), echoServer).pipe(
      Layer.provide(socketServer)
    ),
    call(echo, { text: "over tcp" })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.echoed, "over tcp");
  assert.equal(eventOf(events, echo.id).outcome, "success");
  assert.notEqual(port, 0);
  assert.equal(await refused(port), true);
});
