import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";
import { WebSocketServer } from "ws";

import { connectAsProgram, EngineSocket } from "../plugin/src/socket.ts";

const Listening = Schema.Struct({ port: Schema.Int });

// The plugin's desktop socket against a real server that, as the engine does on its worker port,
// refuses every upgrade that says which page it came from.
const listening = async (autoPong = true) => {
  const http = createServer();
  const sockets = new WebSocketServer({ autoPong, noServer: true });
  const asked: Record<"extensions" | "origin" | "path", string | undefined>[] =
    [];
  let heard = 0;
  const awaited = { count: 0, ...Promise.withResolvers<null>() };
  /** Resolves once the plugin has asked `count` times whether the server is there. */
  const pings = async (count: number) => {
    awaited.count = count;
    return await awaited.promise;
  };
  http.on("upgrade", (request, socket, head) => {
    const { origin } = request.headers;
    const extensions = request.headers["sec-websocket-extensions"];
    asked.push({ extensions, origin, path: request.url });
    if (origin !== undefined) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (open) => {
      open.on("ping", () => {
        heard += 1;
        if (heard === awaited.count) {
          awaited.resolve(null);
        }
      });
      open.on("message", (data, isBinary) => {
        open.send(data, { binary: isBinary });
      });
    });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  onTestFinished(() => {
    for (const open of sockets.clients) {
      open.terminate();
    }
    http.close();
  });
  const { port } = Schema.decodeUnknownSync(Listening)(http.address());
  return { asked, pings, url: `ws://127.0.0.1:${port}` };
};

test("on a computer the socket says no origin, and speaks as a browser's does", async () => {
  await connectAsProgram();
  const { asked, url } = await listening();
  const socket = new EngineSocket(`${url}/some/path`);
  const heard = Promise.withResolvers<string>();
  socket.addEventListener("message", ({ data }) => {
    heard.resolve(String(data));
  });
  socket.addEventListener("open", () => {
    assert.equal(socket.readyState, EngineSocket.OPEN);
    socket.send("Grüße");
  });
  assert.equal(await heard.promise, "Grüße");
  // Node's own WebSocket, which these tests run beside, names no origin either but offers to
  // compress: no offer means the socket is the one the plugin chose.
  assert.deepEqual(asked, [
    { extensions: undefined, origin: undefined, path: "/some/path" },
  ]);
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", ({ code }) => {
    closed.resolve(code);
  });
  socket.close(1000);
  assert.equal(await closed.promise, 1000);
});

test("an address nobody answers fails as a browser's socket does: an error, then a close", async () => {
  await connectAsProgram();
  const { url } = await listening();
  const socket = new EngineSocket(url.replace(/:\d+$/u, ":1"));
  const said: string[] = [];
  const closed = Promise.withResolvers<null>();
  socket.addEventListener("error", () => {
    said.push("error");
  });
  socket.addEventListener("close", () => {
    said.push("close");
    closed.resolve(null);
  });
  await closed.promise;
  assert.deepEqual(said, ["error", "close"]);
});

test("an engine that no longer answers is noticed: the socket closes by itself", async () => {
  await connectAsProgram(20);
  const { url } = await listening(false);
  const socket = new EngineSocket(url);
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", ({ code }) => {
    closed.resolve(code);
  });
  // 1006: gone without a goodbye, on which the SDK connects again.
  assert.equal(await closed.promise, 1006);
});

test("an engine that answers is left alone", async () => {
  await connectAsProgram(20);
  const { pings, url } = await listening();
  const socket = new EngineSocket(url);
  await pings(3);
  assert.equal(socket.readyState, EngineSocket.OPEN);
  socket.close();
});
