import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { inspect } from "node:util";

import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  AccessExchangeError,
  boundAccessClient,
  isAccessOutcomeUnknown,
} from "../src/client.ts";
import { secret } from "../src/keys.ts";
import { respondReady } from "../src/testing.ts";

const token = { pool: "test", owner: secret(), generation: 3 };
const session = secret();
const body = Buffer.from(JSON.stringify({ deviceCode: secret() }));
const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Schema.is(Schema.String)(address)) {
    throw new Error("Missing listener");
  }
  return address.port;
};
const stop = (server: Server) => {
  server.close();
  server.closeAllConnections();
};

it("sends each POST on its own freshly proven socket and forwards no response headers", async () => {
  const { signal } = new AbortController();
  const proven = new Set<Socket>();
  const posts: string[] = [];
  const probes: boolean[] = [];
  const valid: boolean[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/internal/ready") {
      probes.push(
        req.headers.authorization === undefined &&
          req.headers["cache-control"] === "no-store" &&
          req.method === "GET"
      );
      proven.add(req.socket);
      respondReady(req, res, token);
      return;
    }
    valid.push(
      proven.delete(req.socket) &&
        req.method === "POST" &&
        req.headers.authorization ===
          ((req.url ?? "").includes("/device/")
            ? undefined
            : `Bearer ${session}`)
    );
    req.resume();
    posts.push(req.url ?? "");
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": session,
    });
    res.end("{}");
  });
  const port = await listen(server);
  try {
    const client = boundAccessClient(port, token);
    const paths = [
      "/access/v1/device/start",
      "/access/v1/device/poll",
      "/access/v1/keys/issue",
      "/access/v1/keys/rotate",
      "/access/v1/logout",
    ] as const;
    await Promise.all(
      paths.map(async (path) => {
        const result = await client.exchange(
          path,
          body,
          path.includes("/device/") ? undefined : session,
          signal
        );
        expect(result.headers.has("set-cookie")).toBe(false);
        expect(await result.text()).toBe("{}");
      })
    );
    expect(posts.toSorted()).toEqual(paths.toSorted());
    expect(probes).toEqual(paths.map(() => true));
    expect(valid).toEqual(probes);
    expect(proven.size).toBe(0);
  } finally {
    stop(server);
  }
});

it("never reconnects when the listener is replaced before the proof is returned", async () => {
  const { signal } = new AbortController();
  let connections = 0;
  const replacement = createServer((_, res) => {
    res.destroy();
  });
  replacement.on("connection", () => {
    connections += 1;
  });
  const original = createServer((req, res) => {
    original.close();
    replacement.listen(port, "127.0.0.1", () => {
      res.setHeader("connection", "close");
      respondReady(req, res, token);
    });
  });
  const port = await listen(original);
  try {
    const client = boundAccessClient(port, token);
    await expect(
      client.exchange("/access/v1/keys/issue", body, session, signal)
    ).rejects.toMatchObject({ reason: "unavailable" });
    expect(replacement.listening).toBe(true);
    expect(connections).toBe(0);
  } finally {
    stop(original);
    stop(replacement);
  }
});

it("rejects stale generation, invalid paths, oversized requests, misplaced or missing bearers and cancellation before writing", async () => {
  const { signal } = new AbortController();
  let probes = 0;
  let posts = 0;
  const server = createServer((req, res) => {
    if (req.method === "GET") {
      probes += 1;
      respondReady(req, res, token);
      return;
    }
    posts += 1;
    res.destroy();
  });
  const port = await listen(server);
  try {
    const { exchange } = boundAccessClient(port, token);
    const stale = boundAccessClient(port, { ...token, generation: 2 });
    await Promise.all(
      [
        // @ts-expect-error An untyped caller must still be confined to the relay routes.
        exchange("/internal/keys", body, session, signal),
        // @ts-expect-error A path with a query is not a relay route.
        exchange("/access/v1/logout?other", body, session, signal),
        exchange("/access/v1/logout", body, undefined, signal),
        exchange("/access/v1/logout", body, `${session}\r\n`, signal),
        exchange("/access/v1/device/start", body, session, signal),
        exchange(
          "/access/v1/device/poll",
          Buffer.alloc(4097),
          undefined,
          signal
        ),
        exchange(
          "/access/v1/logout",
          body,
          session,
          AbortSignal.abort(new AccessExchangeError("outcome_unknown"))
        ),
        stale.exchange("/access/v1/logout", body, session, signal),
      ].map(async (call) => {
        await expect(call).rejects.toMatchObject({ reason: "unavailable" });
      })
    );
    expect(probes).toBe(1);
    expect(posts).toBe(0);
  } finally {
    stop(server);
  }
});

it.each(["closed", "oversized", "redirect", "abort"])(
  "never retries or exposes details after a possible write with a %s response",
  async (mode) => {
    const controller = new AbortController();
    let posts = 0;
    const server = createServer((req, res) => {
      if (req.method === "GET") {
        respondReady(req, res, token);
        return;
      }
      posts += 1;
      req.resume();
      res.writeHead(mode === "redirect" ? 307 : 200, {
        "content-type": "application/json",
        location: "/other",
      });
      res.write(session);
      if (mode === "abort") {
        controller.abort(new Error(session));
      } else if (mode === "closed") {
        res.destroy();
      } else {
        res.end(" ".repeat(16_384));
      }
    });
    const port = await listen(server);
    try {
      const client = boundAccessClient(port, token);
      const [result] = await Promise.allSettled([
        client.exchange(
          "/access/v1/keys/rotate",
          body,
          session,
          controller.signal
        ),
      ]);
      if (result.status !== "rejected") {
        throw new Error("Unexpected success");
      }
      const failure: unknown = result.reason;
      expect(isAccessOutcomeUnknown(failure)).toBe(true);
      expect(inspect(failure)).not.toContain(session);
      expect(posts).toBe(1);
    } finally {
      stop(server);
    }
  }
);
