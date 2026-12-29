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
const listening = async (
  answers = true,
  /** What it says on each question, in place of or beside the answer. */
  says?: string,
  /** Rests for `restMs` whenever it took more than `bytes`, as a slow line does. */
  slowly?: { readonly bytes: number; readonly restMs: number }
) => {
  const http = createServer();
  const sockets = new WebSocketServer({ autoPong: false, noServer: true });
  const answering = { now: answers };
  const asked: Record<"extensions" | "origin" | "path", string | undefined>[] =
    [];
  let heard = 0;
  const awaited = { count: 0, ...Promise.withResolvers<null>() };
  /** Resolves once the plugin has asked `count` times more whether the server is there. */
  const pings = async (count: number) => {
    awaited.count = heard + count;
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
    if (slowly !== undefined) {
      let taken = 0;
      socket.on("data", (part: Buffer) => {
        taken += part.length;
        if (taken > slowly.bytes) {
          taken = 0;
          socket.pause();
          setTimeout(() => {
            socket.resume();
          }, slowly.restMs);
        }
      });
    }
    sockets.handleUpgrade(request, socket, head, (open) => {
      open.on("ping", (question) => {
        heard += 1;
        if (answering.now) {
          open.pong(question);
        }
        if (says !== undefined) {
          open.send(says);
        }
        if (heard === awaited.count) {
          awaited.resolve(null);
        }
      });
      open.binaryType = "nodebuffer";
      open.on("message", (data: Buffer, isBinary) => {
        if (slowly === undefined) {
          open.send(data, { binary: isBinary });
        } else {
          open.send(`${data.length} arrived`);
        }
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
  return { answering, asked, pings, url: `ws://127.0.0.1:${port}` };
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
  await connectAsProgram(100);
  const { pings, url } = await listening();
  const socket = new EngineSocket(url);
  await pings(5);
  assert.equal(socket.readyState, EngineSocket.OPEN);
  socket.close();
});

test("an engine too busy to answer the question but still sending is left alone", async () => {
  await connectAsProgram(100);
  const { pings, url } = await listening(false, "still here");
  const socket = new EngineSocket(url);
  await pings(6);
  assert.equal(socket.readyState, EngineSocket.OPEN);
  socket.close();
});

test("a push that is slow to leave is not cut off, though no answer can come before it", async () => {
  await connectAsProgram(50);
  const { url } = await listening(true, undefined, {
    bytes: 200_000,
    restMs: 10,
  });
  const socket = new EngineSocket(url);
  const arrived = Promise.withResolvers<string>();
  socket.addEventListener("message", ({ data }) => {
    arrived.resolve(String(data));
  });
  socket.addEventListener("close", () => {
    arrived.resolve("cut off");
  });
  socket.addEventListener("open", () => {
    socket.send("x".repeat(8_000_000));
  });
  assert.equal(await arrived.promise, "8000000 arrived");
  socket.close();
});

test("nor is one that has left the program and still waits in the computer's own buffers", async () => {
  await connectAsProgram(50);
  // Small enough to leave the program at once; the line then rests longer than three questions.
  const { url } = await listening(true, undefined, { bytes: 0, restMs: 300 });
  const socket = new EngineSocket(url);
  const arrived = Promise.withResolvers<string>();
  socket.addEventListener("message", ({ data }) => {
    arrived.resolve(String(data));
  });
  socket.addEventListener("close", () => {
    arrived.resolve("cut off");
  });
  socket.addEventListener("open", () => {
    socket.send("x".repeat(200_000));
  });
  assert.equal(await arrived.promise, "200000 arrived");
  socket.close();
});

test("once a push has arrived, an engine that goes away is noticed as soon as ever", async () => {
  await connectAsProgram(20);
  const { answering, pings, url } = await listening();
  const socket = new EngineSocket(url);
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", ({ code }) => {
    closed.resolve(code);
  });
  const echoed = Promise.withResolvers<null>();
  socket.addEventListener("message", () => {
    echoed.resolve(null);
  });
  socket.addEventListener("open", () => {
    // Were it still counted as leaving, it would be given over a minute.
    socket.send("x".repeat(2_000_000));
  });
  await echoed.promise;
  await pings(3);
  answering.now = false;
  assert.equal(await closed.promise, 1006);
});
