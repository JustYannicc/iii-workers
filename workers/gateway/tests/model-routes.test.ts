import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";

import { Effect, Layer, Schema } from "effect";
import { testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { balanceDefaults } from "../src/balance-settings.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import {
  AllowedDestinations,
  decodeDestinations,
} from "../src/destinations.ts";
import { frontDoorLayer } from "../src/front-door.ts";
import { isModelRoute } from "../src/model-routes.ts";
import { settings } from "../src/settings.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";

test("only plain paths under /v1/ and /v1beta/ are model routes", () => {
  const relayed = [
    "/v1/models",
    "/v1/messages?beta=true",
    "/v1/responses",
    "/v1/chat/completions",
    "/v1/responses/compact",
    "/v1/messages/count_tokens",
    "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
  ];
  const refused = [
    "/",
    "/v0/management/config",
    "/v0/management/api-keys",
    "/management.html",
    // The proxy's routes that take no key: its page, health and sign-in callbacks.
    "/healthz",
    "/anthropic/callback?code=x",
    "/codex/callback",
    "/antigravity/callback",
    "/google-ultra/callback",
    "/callback",
    "/devin/callback",
    // Its other API prefixes.
    "/backend-api/codex/responses",
    "/openai/v1/videos",
    "/muse-code/config",
    "/api/hello",
    "/v1",
    "/v1/",
    "/v1/../v0/management/config",
    "/v1/./models",
    "/v1//models",
    "/v1/%2e%2e/v0/management/config",
    "/v1/models%2f..%2f..%2fv0",
    "/v1\\..\\v0/management",
    "/v2/models",
    "/v1beta",
    "/v1/tunnel",
    "/v1/tunnel/peer",
    "/v1/realtime/client_secrets",
    "/v1/realtime/translations/client_secrets",
    "/v1/realtime/sessions",
    "/v1/realtime/transcription_sessions",
    "/v1/realtime",
    "/v1/realtime/calls",
    "/v1/realtime/translations",
    "/v1/live",
    "/v1/live/call-1",
    "http://127.0.0.1:8317/v1/models",
    "//proxy.example.com/v1/models",
    "*",
  ];
  for (const path of relayed) {
    assert.equal(isModelRoute(path), true, path);
  }
  for (const path of refused) {
    assert.equal(isModelRoute(path), false, path);
  }
});

const Bound = Schema.Struct({ port: Schema.Int });

const listenOn = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return Schema.decodeUnknownSync(Bound)(server.address()).port;
};

const freePort = async () => {
  const probe = createServer();
  const port = await listenOn(probe);
  probe.close();
  await once(probe, "close");
  return port;
};

/**
 * One request written as raw bytes, so its path reaches the door exactly as spelled (`fetch`
 * would resolve `..` and `%2e%2e` first), and the whole answer as text.
 */
const raw = async (
  port: number,
  path: string,
  headers = "",
  method = "GET"
) => {
  const client = connect(port, "127.0.0.1");
  const data: Buffer[] = [];
  client.on("data", (chunk: Buffer) => {
    data.push(chunk);
  });
  client.write(
    `${method} ${path} HTTP/1.1\r\nHost: door\r\nConnection: close\r\n${headers}\r\n`
  );
  await once(client, "end");
  client.destroy();
  return Buffer.concat(data).toString();
};

const STATUS = /^HTTP\/1\.1 (?<status>\d{3}) /u;

const statusOf = (answer: string) =>
  Number(STATUS.exec(answer)?.groups?.status ?? 0);

test("the front door relays model routes and answers 404 to the proxy's other routes, which never reach it", async () => {
  const reached: string[] = [];
  const seen: string[][] = [];
  const proxy = createServer((req, res) => {
    reached.push(req.url ?? "");
    seen.push(req.rawHeaders);
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"data":[]}');
  });
  proxy.on("upgrade", (req, socket) => {
    reached.push(req.url ?? "");
    seen.push(req.rawHeaders);
    socket.destroy();
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = frontDoorLayer.pipe(
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        decodeDestinations(
          JSON.stringify({
            main: { trafficOrigin: `http://127.0.0.1:${proxyPort}` },
          })
        )
      )
    ),
    Layer.provide(
      settings.of({
        ...historyDefaults,
        ...capacityDefaults,
        caps: [],
        balance: balanceDefaults,
        connectSeconds: 5,
        instances: [
          {
            labels: {},
            managementKey: "secret://UNUSED",
            name: "main",
            trafficUrl: `http://127.0.0.1:${proxyPort}`,
            url: "https://management.example.com",
          },
        ],
        listen: `127.0.0.1:${port}`,
        requestSeconds: 5,
        streamIdleSeconds: 60,
        streamTotalMinutes: 25,
        timeZone: "UTC",
      })
    ),
    Layer.provide(testLayer())
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* routes() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to relay a model listing",
          Effect.promise(async () => {
            const answer = await raw(port, "/v1/models").catch(() => "");
            return statusOf(answer) === 200;
          })
        );
        for (const path of [
          "/",
          "/healthz",
          "/livez",
          "/readyz",
          "/anthropic/callback?code=x&state=y",
          "/codex/callback?code=x&state=y",
          "/v0/management/config",
          "/management.html",
          "/v1/../v0/management/config",
          "/v1/%2e%2e/v0/management/config",
        ]) {
          const answer = yield* Effect.promise(
            async () => await raw(port, path)
          );
          assert.equal(statusOf(answer), 404, path);
          assert.match(answer, /only model routes/u);
        }
        for (const path of [
          "/access/v1/device/start",
          "/access/v1/device/poll",
          "/access/v1/keys/issue",
          "/access/v1/keys/rotate",
          "/access/v1/logout",
          "/access/v1/tools",
          "/access/v1/keys/list",
          "/access/v1/keys/revoke",
          "/pool/v1/sign-in/start",
          "/pool/v1/sign-in/complete",
          "/pool/v1/models/set-enabled",
          "/pool/v1/models/policy",
          "/access/v1/admin/start",
          "/access/v1/admin/complete",
          "/pool/v1/sign-in/status",
        ]) {
          const answer = yield* Effect.promise(
            async () => await raw(port, path, "Content-Length: 0\r\n", "POST")
          );
          assert.equal(statusOf(answer), 404, path);
        }
        const refusedUpgrade = yield* Effect.promise(
          async () =>
            await raw(
              port,
              "/v0/management/ws",
              "Upgrade: websocket\r\nConnection: Upgrade\r\nAuthorization: Bearer fixture-client-key\r\n"
            )
        );
        assert.match(refusedUpgrade, /^HTTP\/1\.1 404 /u);
        // A tunnel to another host, and a target in absolute form naming the proxy itself.
        const tunnel = yield* Effect.promise(
          async () => await raw(port, `127.0.0.1:${proxyPort}`, "", "CONNECT")
        );
        assert.equal(statusOf(tunnel), 404);
        const absolute = yield* Effect.promise(
          async () =>
            await raw(
              port,
              `http://127.0.0.1:${proxyPort}/v0/management/config`
            )
        );
        assert.equal(statusOf(absolute), 404);
        // A model route is relayed, but none of the caller's say on where it came from or was
        // meant for, over HTTP and on a WebSocket upgrade alike.
        const steer =
          "X-Forwarded-For: 127.0.0.1\r\nX-Forwarded-Host: localhost\r\nX-Real-IP: 127.0.0.1\r\nForwarded: for=127.0.0.1;host=localhost\r\nX-Original-URL: /v0/management/config\r\n";
        const steered = yield* Effect.promise(
          async () => await raw(port, "/v1/models", steer)
        );
        assert.equal(statusOf(steered), 200);
        yield* Effect.promise(
          async () =>
            await raw(
              port,
              "/v1/responses",
              `${steer}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n`
            )
        );
        const forwarding =
          /^(?:forwarded|x-forwarded-.*|x-real-ip|x-original-url)$/iu;
        for (const headers of seen) {
          const names = headers.filter((_, i) => i % 2 === 0);
          assert.ok(
            !names.some((name) => forwarding.test(name)),
            names.join(", ")
          );
          assert.equal(
            headers[
              names.findIndex((name) => name.toLowerCase() === "host") * 2 + 1
            ],
            `127.0.0.1:${proxyPort}`
          );
        }
        assert.ok(seen.length > 0);
        assert.ok(reached.length > 0);
        assert.ok(
          reached.every(
            (url) => url === "/v1/models" || url === "/v1/responses"
          ),
          reached.join(", ")
        );
      }).pipe(Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});
