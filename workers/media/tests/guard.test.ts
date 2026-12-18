// The guarded proxy every tool in the media container goes out through (container/guard): it
// gives address-guard's answers, resolves a name once, connects to the address it checked, and
// refuses one that is not public. Its servers run in this process, on this machine's loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage, request } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import { text } from "node:stream/consumers";

import { isPrivateAddress as guardSays } from "address-guard";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { isPrivateAddress } from "../container/guard/address.ts";
import { guardProxy, PROXY_URL } from "../container/guard/proxy.ts";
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

/** A site on this machine's loopback that answers with the Host it was asked for. */
const site = async (t: TestContext) => {
  const asked: string[] = [];
  const port = await listening(
    t,
    createServer((incoming, response) => {
      asked.push(incoming.headers.host ?? "");
      response.end(`hello ${incoming.headers.host ?? ""}`);
    })
  );
  return { asked, port };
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
  return { body: await text(answer), status: answer.statusCode ?? 0 };
};

/** The first line a CONNECT through the proxy is answered with. */
const tunnelTo = async (proxyPort: number, authority: string) => {
  const socket = connect({ host: "127.0.0.1", port: proxyPort });
  await once(socket, "connect");
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  const received: unknown[] = await once(socket, "data");
  const [chunk] = received;
  assert.ok(chunk instanceof Buffer);
  socket.destroy();
  return String(chunk).split("\r\n")[0] ?? "";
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
  assert.match(plain.body, /lan\.test is 127\.0\.0\.1, not a public address/u);
  // One private address among public ones is enough.
  const mixed = await proxyWith(
    t,
    // check-public: allow-next-line a documentation address beside a private one
    { "mixed.test": [["203.0.113.7", "10.0.0.1"]] },
    false
  );
  assert.equal(
    await tunnelTo(mixed.port, "mixed.test:443"),
    "HTTP/1.1 403 Forbidden"
  );
  // A literal address is checked without a lookup.
  assert.equal(
    await tunnelTo(proxy.port, `127.0.0.1:${target.port}`),
    "HTTP/1.1 403 Forbidden"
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
