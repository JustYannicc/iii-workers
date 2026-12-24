import { once } from "node:events";
import { createServer } from "node:net";

import { Predicate, Schema } from "effect";
import { expect, it, onTestFinished } from "vitest";

import { run } from "../src/cli.ts";
import { holderIn } from "../src/port-holder.ts";
import { adminFixture } from "./admin-fixture.ts";

const keys = ["admin", "keys"];
const empty = () => Response.json({ keys: [], next: null });
const endpoint = (r: Request) => new URL(r.url).pathname;
const offered = Schema.decodeUnknownSync(
  Schema.Struct({ redirectUri: Schema.String, codeChallenge: Schema.String })
);

// Another program on this machine. Counts whatever reaches it.
const squatter = async () => {
  const seen: string[] = [];
  const server = createServer((socket) => {
    seen.push("connection");
    socket.on("data", (data) => {
      seen.push(data.toString("utf-8"));
    });
  });
  server.listen({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (address === null || Predicate.isString(address)) {
    throw new Error("No port");
  }
  const close = async () => {
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
  };
  onTestFinished(close);
  return { port: address.port, seen, close };
};
const freePort = async () => {
  const { port, close } = await squatter();
  await close();
  return port;
};

it("holds the port the pool fixed, for one command after another", async () => {
  const fixedPort = await freePort();
  const f = adminFixture({ fixedPort });
  await f.signed();
  f.replies.push(empty(), empty());
  await run(f.rt, keys);
  await run(f.rt, keys);
  expect(f.notes).toEqual(["No active keys.", "No active keys."]);
  expect(f.warnings).toHaveLength(2);
  expect(f.launchTargets.map((target) => new URL(target).host)).toEqual([
    `127.0.0.1:${fixedPort}`,
    `127.0.0.1:${fixedPort}`,
  ]);
  await expect(fetch(f.launchTargets[1] ?? "")).rejects.toThrow();
});

it("stops when another program holds the port, and nothing reaches that program", async () => {
  const other = await squatter();
  const f = adminFixture({ fixedPort: other.port });
  await f.signed();
  // The whole message, so no sign-in value can hide in it.
  await expect(run(f.rt, keys)).rejects.toThrow(
    new RegExp(
      `^Port ${other.port} on 127\\.0\\.0\\.1 is already in use by (?:[\\w .+-]+ \\(process \\d+\\)|another program, possibly one of another user)\\. This pool requires that port for administrator sign-in\\. Wait for any other pools administrator command to finish or close that program, then start again\\. No sign-in was opened\\.$`,
      "u"
    )
  );
  expect(other.seen).toEqual([]);
  // Neither the browser nor Access hears anything more, on this or any port.
  expect(f.launchTargets).toEqual([]);
  expect(f.warnings).toEqual([]);
  expect(f.adminRequests.map(endpoint)).toEqual(["/access/v1/admin/start"]);
  expect(f.requests).toEqual([]);
});

it("refuses a second command while the first waits on the fixed port", async () => {
  const fixedPort = await freePort();
  const first = adminFixture({ fixedPort });
  const second = adminFixture({ fixedPort });
  await first.signed();
  await second.signed();
  first.replies.push(empty());
  await run(
    {
      ...first.rt,
      openBrowser: async (address) => {
        await expect(run(second.rt, keys)).rejects.toThrow(
          `Port ${fixedPort} on 127.0.0.1 is already in use`
        );
        await first.rt.openBrowser(address);
      },
    },
    keys
  );
  expect(second.launchTargets).toEqual([]);
  expect(first.notes).toEqual(["No active keys."]);
});

it("lets two commands sign in at once when the pool fixes no port", async () => {
  const first = adminFixture();
  const second = adminFixture();
  await first.signed();
  await second.signed();
  first.replies.push(empty());
  second.replies.push(empty());
  await run(
    {
      ...first.rt,
      openBrowser: async (address) => {
        await run(second.rt, keys);
        await first.rt.openBrowser(address);
      },
    },
    keys
  );
  expect(first.notes).toEqual(["No active keys."]);
  expect(second.notes).toEqual(["No active keys."]);
  const ports = await Promise.all(
    [first, second].map(async (f) => {
      const { redirectUri } = offered(await f.adminRequests[0]?.json());
      const { port } = new URL(redirectUri);
      expect(new URL(f.launchTargets[0] ?? "").port).toBe(port);
      return port;
    })
  );
  expect(new Set(ports).size).toBe(2);
});

it.each([
  "http://localhost:28741/callback",
  "http://127.0.0.2:28741/callback",
  "http://127.0.0.1:80/callback",
  "http://127.0.0.1:65536/callback",
  "http://127.0.0.1:028741/callback",
  "http://127.0.0.1/callback",
  "http://127.0.0.1:28741/other",
  "http://127.0.0.1:28741/callback?next=1",
  "http://127.0.0.1:28741@example.org/callback",
  "https://127.0.0.1:28741/callback",
])("refuses %s as a callback address before listening on it", async (value) => {
  const f = adminFixture({
    transform: (url) => {
      url.searchParams.set("redirect_uri", value);
    },
  });
  await f.signed();
  await expect(run(f.rt, keys)).rejects.toThrow("Unexpected gateway response");
  expect(f.launchTargets).toEqual([]);
});

it("names a port's holder in plain characters only", () => {
  expect(holderIn("p4242\ncnode\nf23\n")).toBe("node (process 4242)");
  expect(holderIn("p7\ncsafe\u001B[31m\n")).toBe("safe (process 7)");
  expect(holderIn("p7\nc\u001B[31m\n")).toBeUndefined();
  expect(holderIn("")).toBeUndefined();
});
