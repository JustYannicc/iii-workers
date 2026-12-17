import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Schema } from "effect";
import { expect, it } from "vitest";

import { accessClient } from "../src/client.ts";
import { challengeHeader, proofFor } from "../src/ready.ts";

const token = { pool: randomUUID(), owner: randomUUID(), generation: 45 };
it("binds a non-cacheable readiness reply to a single challenge and exact listener", async () => {
  const requests: string[] = [];
  let saved = "";
  let mode = "fresh";
  const server = createServer((req, res) => {
    requests.push(JSON.stringify([req.url, req.headers]));
    const challenge = req.headersDistinct[challengeHeader]?.[0] ?? "";
    const proof = proofFor(token, req.socket.localPort ?? 0, challenge);
    if (mode === "stall") {
      return;
    }
    res.writeHead(mode === "error" ? 503 : 200, {
      "content-type": "application/json",
      "cache-control": mode === "cache" ? "public" : "no-store",
    });
    const body = JSON.stringify({ ready: mode !== "negative", proof });
    if (mode === "fresh") {
      saved = body;
    }
    if (mode === "replay") {
      res.end(saved);
      return;
    }
    if (mode === "malformed") {
      res.end('{"ready":true}');
      return;
    }
    res.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (address === null || Schema.is(Schema.String)(address)) {
      throw new Error("Missing test listener");
    }
    const { ready } = accessClient(address.port);
    expect(await ready(token)).toBe(true);
    expect(saved).not.toContain(token.owner);
    expect(saved).not.toContain(token.pool);
    mode = "replay";
    expect(await ready(token)).toBe(false);
    expect(requests[0]).not.toEqual(requests[1]);
    mode = "fresh";
    expect(await ready({ ...token, generation: 44 })).toBe(false);
    mode = "error";
    expect(await ready(token)).toBe(false);
    mode = "negative";
    expect(await ready(token)).toBe(false);
    mode = "cache";
    expect(await ready(token)).toBe(false);
    mode = "malformed";
    expect(await ready(token)).toBe(false);
    mode = "stall";
    expect(await ready(token, AbortSignal.abort())).toBe(false);
    expect(await ready(token)).toBe(false);
    expect(requests).toHaveLength(8);
    for (const request of requests) {
      expect(request).toContain("/internal/ready");
      expect(request).not.toContain(token.owner);
      expect(request).not.toContain(token.pool);
      expect(request).not.toContain("authorization");
      expect(request).not.toContain("cookie");
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
