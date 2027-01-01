// The guarded proxy every tool in the media container goes out through (container/guard): it
// gives address-guard's answers, resolves a name once, connects to the address it checked, and
// refuses one that is not public; and the forwarder that is the tools' only way to it, from their
// container's loopback to the guard's socket. Its servers run in this process, on this machine's
// loopback and in a folder of the test's own.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, IncomingMessage, request } from "node:http";
import type { Server } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import type { Server as NetServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { isPrivateAddress as guardSays } from "address-guard";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { isPrivateAddress } from "../container/guard/address.ts";
import { forwarder } from "../container/guard/forward.ts";
import {
  guardProxy,
  keepServing,
  PROXY_URL,
} from "../container/guard/proxy.ts";
import type { GuardOptions } from "../container/guard/proxy.ts";
import { download, transcript } from "../src/contracts.ts";
import { makeWorld, ran, WHISPER, withCaptions } from "./harness.ts";

const Bound = Schema.Struct({ port: Schema.Int });

/** Listens on a free loopback port until the test ends; its port. */
const listening = async (t: TestContext, server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return Schema.decodeUnknownSync(Bound)(server.address()).port;
};

/** A site on this machine's loopback that answers with the Host it was asked for, and counts connections. */
const site = async (t: TestContext) => {
  const asked: string[] = [];
  const connections: Socket[] = [];
  const server = createServer((incoming, response) => {
    asked.push(incoming.headers.host ?? "");
    response.end(`hello ${incoming.headers.host ?? ""}`);
  });
  server.on("connection", (socket: Socket) => {
    connections.push(socket);
  });
  const port = await listening(t, server);
  return { asked, connections, port };
};

/** One GET through the proxy: its status and body. */
const viaProxy = async (proxyPort: number, url: string) => {
  const asking = request({
    host: "127.0.0.1",
    method: "GET",
    path: url,
    port: proxyPort,
  });
  asking.end();
  const answered: unknown[] = await once(asking, "response");
  const [answer] = answered;
  assert.ok(answer instanceof IncomingMessage);
  return {
    body: await text(answer),
    phrase: answer.statusMessage ?? "",
    status: answer.statusCode ?? 0,
  };
};

/**
 * The first line a CONNECT through the proxy is answered with, or "" when the proxy closes it
 * without one: a proxy that dialled out instead of refusing ends the test at once, not by timeout.
 */
const tunnelTo = async (proxyPort: number, authority: string) => {
  const socket = connect({ host: "127.0.0.1", port: proxyPort });
  await once(socket, "connect");
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  const first = await Promise.race([
    once(socket, "data").then((received: unknown[]) => String(received[0])),
    once(socket, "close").then(() => ""),
  ]);
  socket.destroy();
  return first.split("\r\n")[0] ?? "";
};

/** The proxy with names resolved from a table, counting each lookup. */
const proxyWith = async (
  t: TestContext,
  names: Readonly<Record<string, readonly (readonly string[])[]>>,
  allowPrivate: boolean
) => {
  const looked: string[] = [];
  const lookup: GuardOptions["lookup"] = async (host) => {
    const answers = names[host] ?? [[]];
    const answer =
      answers[
        Math.min(
          looked.filter((each) => each === host).length,
          answers.length - 1
        )
      ] ?? [];
    looked.push(host);
    return await Promise.resolve(answer);
  };
  const port = await listening(t, guardProxy({ allowPrivate, lookup }));
  return { looked, port };
};

const ADDRESSES =
  // check-public: allow-next-line documentation, reserved and edge addresses, nobody's machine
  "0.0.0.0 10.1.2.3 100.63.255.255 100.64.0.1 100.127.255.255 100.128.0.0 127.0.0.1 169.254.1.1 172.15.255.255 172.16.0.1 172.31.255.255 172.32.0.0 192.168.1.1 198.18.0.1 198.20.0.1 203.0.113.7 224.0.0.1 255.255.255.255 8.8.8.8 ::1 :: ::ffff:127.0.0.1 ::ffff:8.8.8.8 fe80::1 fc00::1 fd12::1 2001:db8::1 2002:a00:1::1 2606:4700::1111 3fff::1 ff02::1";

test("the container's copy of the address rules gives address-guard's answers", () => {
  const sample = ADDRESSES.split(" ");
  // And a spread of IPv4 addresses over every first byte, the same each run.
  for (let a = 0; a < 256; a += 1) {
    sample.push(`${a}.${(a * 37) % 256}.${(a * 101) % 256}.${(a * 7) % 256}`);
  }
  for (const address of sample) {
    assert.equal(isPrivateAddress(address), guardSays(address), address);
  }
});

test("a host that resolves to a private address is refused, and nothing is dialled", async (t) => {
  const target = await site(t);
  const proxy = await proxyWith(t, { "lan.test": [["127.0.0.1"]] }, false);
  // check-public: allow-next-line a reserved .test name, standing for a host on a private network
  const plain = await viaProxy(proxy.port, `http://lan.test:${target.port}/v`);
  assert.equal(plain.status, 403);
  assert.equal(plain.phrase, "Blocked Address");
  // The answer names the host asked for, never the address it resolved to.
  assert.equal(plain.body, "lan.test is not a public address\n");
  // A literal address is checked without a lookup; first, since a proxy that skipped the check
  // would answer it at once from the site on this machine.
  assert.equal(
    await tunnelTo(proxy.port, `127.0.0.1:${target.port}`),
    "HTTP/1.1 403 Blocked Address"
  );
  // One private address among public ones is enough.
  const mixed = await proxyWith(
    t,
    // check-public: allow-next-line a documentation address beside a private one
    { "mixed.test": [["203.0.113.7", "10.0.0.1"]] },
    false
  );
  assert.equal(
    await tunnelTo(mixed.port, "mixed.test:443"),
    "HTTP/1.1 403 Blocked Address"
  );
  assert.deepEqual(target.asked, []);
});

test("a name is resolved once, and the address checked is the one dialled", async (t) => {
  const target = await site(t);
  // Where private addresses are allowed, a name that would answer otherwise the second time is
  // still dialled at its first answer: nothing is resolved twice.
  const proxy = await proxyWith(
    t,
    {
      // check-public: allow-next-line a reserved .test name and a private address nobody has
      "site.test": [["127.0.0.1"], ["10.255.255.1"]],
      "tunnel.test": [["127.0.0.1"]],
    },
    true
  );
  const answer = await viaProxy(
    proxy.port,
    // check-public: allow-next-line a reserved .test name, standing for any site
    `http://site.test:${target.port}/v`
  );
  assert.equal(answer.status, 200);
  assert.equal(answer.body, `hello site.test:${target.port}`);
  assert.deepEqual(proxy.looked, ["site.test"]);
  assert.equal(
    await tunnelTo(proxy.port, `tunnel.test:${target.port}`),
    "HTTP/1.1 200 Connection Established"
  );
});

test("every tool goes out through the guard, with the job's own rule for private addresses", async (t) => {
  const world = await makeWorld(t, {
    allowPrivateAddresses: false,
    program: (program, args) => {
      if (program === "sh" && (args[1] ?? "").includes("stat -c")) {
        return ran("2048\n");
      }
      if (program === "ffprobe") {
        return ran("19.0\n");
      }
      if (program === "cat" && args[0]?.endsWith("said.json") === true) {
        return ran(WHISPER);
      }
      return program === "yt-dlp" && args.includes("after_move:filepath")
        ? ran("/work/download.mp4\n")
        : withCaptions(program, args);
    },
  });
  // check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
  const link = "http://203.0.113.7/v";
  await world.ask(call(download, { link, what: "video" }));
  await world.ask(call(transcript, { fresh: true, link }));
  const ytDlp = world.calls.programs.filter(
    (line) => line.startsWith("yt-dlp ") || line.includes(" yt-dlp ")
  );
  assert.ok(ytDlp.length >= 3, ytDlp.join("\n"));
  for (const line of ytDlp) {
    assert.ok(line.includes(`--proxy ${PROXY_URL} --downloader native`), line);
  }
  // A host that refuses private addresses gives every job's guard the same rule.
  assert.deepEqual(new Set(world.calls.guards), new Set([false]));
});

/** A site on this machine's loopback that answers each request's first bytes by hand. */
const rawSite = async (t: TestContext, answer: (socket: Socket) => void) => {
  const sockets: Socket[] = [];
  const server = createNetServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {
      socket.destroy();
    });
    socket.once("data", () => {
      answer(socket);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.onTestFinished(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    server.close();
  });
  return {
    port: Schema.decodeUnknownSync(Bound)(server.address()).port,
    sockets,
  };
};

/** A site that sends its headers and part of a body, then resets. */
const resetting = async (t: TestContext) => {
  const broken = await rawSite(t, (socket) => {
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\npartial");
    socket.resetAndDestroy();
  });
  return broken.port;
};

test("a site that resets mid-answer, or a client that does, ends that connection and nothing else", async (t) => {
  const target = await site(t);
  const broken = await resetting(t);
  const proxy = await proxyWith(
    t,
    { "flaky.test": [["127.0.0.1"]], "site.test": [["127.0.0.1"]] },
    true
  );
  // The answer begun is cut: the client sees an abort, or the part that came.
  // check-public: allow-next-line a reserved .test name, standing for a flaky site
  const cut = await viaProxy(proxy.port, `http://flaky.test:${broken}/v`)
    .then((answer) => answer.status)
    .catch(() => 0);
  assert.ok(cut === 0 || cut === 200, String(cut));
  // A client that resets inside a tunnel, and one that sends what is not HTTP.
  const tunnelled = connect({ host: "127.0.0.1", port: proxy.port });
  await once(tunnelled, "connect");
  tunnelled.write(`CONNECT site.test:${target.port} HTTP/1.1\r\n\r\n`);
  await once(tunnelled, "data");
  tunnelled.resetAndDestroy();
  const garbled = connect({ host: "127.0.0.1", port: proxy.port });
  await once(garbled, "connect");
  garbled.write("\u0000\u0001 not http\r\n\r\n");
  await once(garbled, "close");
  // The proxy still serves the next request.
  // check-public: allow-next-line a reserved .test name, standing for any site
  const next = await viaProxy(proxy.port, `http://site.test:${target.port}/v`);
  assert.equal(next.status, 200);
});

test("an unexpected error reveals no address or link and the guard keeps serving", () => {
  const handlers: ((failure: Error) => void)[] = [];
  const written: string[] = [];
  keepServing(
    {
      on: (event, handler) => {
        assert.equal(event, "uncaughtException");
        handlers.push(handler);
      },
    },
    (line) => {
      written.push(line);
    }
  );
  assert.equal(handlers.length, 1);
  handlers[0]?.(new Error("connection to http://127.0.0.1:9/private failed"));
  assert.deepEqual(written, [
    "guard: unexpected error while serving a connection\n",
  ]);
});

test("an answer the proxy cannot pass on is cut, and the proxy goes on", async (t) => {
  const target = await site(t);
  // A status below 100, which Node will not send, and a protocol switch, which is not relayed.
  const below = await rawSite(t, (socket) => {
    socket.write("HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n");
  });
  const upgrade = await rawSite(t, (socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: other\r\nConnection: upgrade\r\n\r\n"
    );
  });
  const proxy = await proxyWith(
    t,
    { "odd.test": [["127.0.0.1"]], "site.test": [["127.0.0.1"]] },
    true
  );
  for (const port of [below.port, upgrade.port]) {
    // check-public: allow-next-line a reserved .test name, standing for an odd site
    const url = `http://odd.test:${port}/v`;
    // oxlint-disable-next-line no-await-in-loop -- one site after another
    const answer = await viaProxy(proxy.port, url)
      .then((got) => got.status)
      .catch(() => 0);
    assert.equal(answer, 0, url);
  }
  // check-public: allow-next-line a reserved .test name, standing for any site
  const next = await viaProxy(proxy.port, `http://site.test:${target.port}/v`);
  assert.equal(next.status, 200);
});

test("a client that leaves mid-answer takes the site's connection with it", async (t) => {
  const slow = await rawSite(t, (socket) => {
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\npartial");
  });
  const proxy = await proxyWith(t, { "slow.test": [["127.0.0.1"]] }, true);
  const asking = request({
    host: "127.0.0.1",
    method: "GET",
    // check-public: allow-next-line a reserved .test name, standing for a slow site
    path: `http://slow.test:${slow.port}/v`,
    port: proxy.port,
  });
  asking.on("error", () => {
    asking.destroy();
  });
  asking.end();
  const answered: unknown[] = await once(asking, "response");
  assert.ok(answered[0] instanceof IncomingMessage);
  const [held] = slow.sockets;
  assert.ok(held !== undefined);
  const closed = once(held, "close");
  asking.destroy();
  await closed;
});

test("a client that leaves while the name is looked up gets no site connection", async (t) => {
  const target = await site(t);
  const looking = Promise.withResolvers<undefined>();
  const answer = Promise.withResolvers<readonly string[]>();
  const proxy = guardProxy({
    allowPrivate: true,
    lookup: async (host) => {
      if (host === "site.test") {
        return await Promise.resolve(["127.0.0.1"]);
      }
      looking.resolve(undefined);
      return await answer.promise;
    },
  });
  const left = Promise.withResolvers<undefined>();
  proxy.on("connection", (socket: Socket) => {
    socket.on("close", () => {
      left.resolve(undefined);
    });
  });
  const port = await listening(t, proxy);
  const asking = request({
    host: "127.0.0.1",
    method: "GET",
    // check-public: allow-next-line a reserved .test name, standing for a site asked for and left
    path: `http://left.test:${target.port}/v`,
    port,
  });
  asking.on("error", () => {
    asking.destroy();
  });
  asking.end();
  await looking.promise;
  asking.destroy();
  await left.promise;
  answer.resolve(["127.0.0.1"]);
  // The next request through the proxy reaches the site after any connection the first made.
  // check-public: allow-next-line a reserved .test name, standing for any site
  const next = await viaProxy(port, `http://site.test:${target.port}/v`);
  assert.equal(next.status, 200);
  assert.equal(target.connections.length, 1);
});

/** A plain listener (the forwarder) on a free loopback port until the test ends; its port. */
const listeningRaw = async (t: TestContext, server: NetServer) => {
  const open: Socket[] = [];
  server.on("connection", (socket: Socket) => {
    open.push(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.onTestFinished(() => {
    for (const socket of open) {
      socket.destroy();
    }
    server.close();
  });
  return Schema.decodeUnknownSync(Bound)(server.address()).port;
};

test("the forwarder hands the tools' requests and tunnels to the guard's socket, and the guard still decides", async (t) => {
  const target = await site(t);
  const folder = mkdtempSync(path.join(tmpdir(), "guard-"));
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  // The guard's container: the proxy on a Unix socket in the shared folder.
  const socket = path.join(folder, "proxy.sock");
  const guard = guardProxy({
    allowPrivate: false,
    lookup: async (host) =>
      // check-public: allow-next-line a private-range address standing for a host on the LAN, nobody's machine
      await Promise.resolve(host === "lan.test" ? ["10.1.2.3"] : ["127.0.0.1"]),
  });
  guard.listen({ path: socket });
  await once(guard, "listening");
  t.onTestFinished(() => {
    guard.closeAllConnections();
    guard.close();
  });
  // The tools' container: the forwarder on loopback, to that socket.
  const port = await listeningRaw(t, forwarder(socket));
  // check-public: allow-next-line a reserved .test name, standing for a private host
  const refused = await viaProxy(port, "http://lan.test/v");
  assert.equal(refused.status, 403);
  assert.equal(refused.phrase, "Blocked Address");
  assert.equal(
    await tunnelTo(port, "lan.test:443"),
    "HTTP/1.1 403 Blocked Address"
  );
  // A guard that may not reach private addresses refuses this host's own too: nothing gets past it.
  const local = await viaProxy(port, `http://127.0.0.1:${target.port}/v`);
  assert.equal(local.status, 403);
  assert.deepEqual(target.asked, []);
});

test("the same forwarder reaches a replacement guard at the same path", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "guard-"));
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const socket = path.join(folder, "proxy.sock");
  const port = await listeningRaw(t, forwarder(socket));
  const first = guardProxy({ allowPrivate: false }).listen(socket);
  await once(first, "listening");
  const ask = async () => await tunnelTo(port, "127.0.0.1:9");
  try {
    assert.equal(await ask(), "HTTP/1.1 403 Blocked Address");
  } finally {
    first.close();
    await once(first, "close");
  }
  const next = guardProxy({ allowPrivate: false }).listen(socket);
  t.onTestFinished(() => {
    next.close();
  });
  await once(next, "listening");
  assert.equal(await ask(), "HTTP/1.1 403 Blocked Address");
});

test("a forwarder whose guard is gone ends each connection, and goes on", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "guard-"));
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const port = await listeningRaw(
    t,
    forwarder(path.join(folder, "nothing.sock"))
  );
  for (const attempt of [1, 2]) {
    const client = connect({ host: "127.0.0.1", port });
    // A reset is how it ends; once() would take it for a failure of the wait.
    const closed = Promise.withResolvers<undefined>();
    client.on("close", () => {
      closed.resolve(undefined);
    });
    client.on("error", () => {
      client.destroy();
    });
    // check-public: allow-next-line a reserved .test name, standing for any site
    client.write("GET http://example.test/ HTTP/1.1\r\n\r\n");
    // oxlint-disable-next-line no-await-in-loop -- one connection after another
    await closed.promise;
    assert.ok(client.destroyed, String(attempt));
  }
});
