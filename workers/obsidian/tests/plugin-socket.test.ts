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
const listening = async () => {
  const http = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  const asked: { origin: string | undefined; path: string | undefined }[] = [];
  http.on("upgrade", (request, socket, head) => {
    const { origin } = request.headers;
    asked.push({ origin, path: request.url });
    if (origin !== undefined) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (open) => {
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
  return { asked, url: `ws://127.0.0.1:${port}` };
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
  assert.deepEqual(asked, [{ origin: undefined, path: "/some/path" }]);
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
