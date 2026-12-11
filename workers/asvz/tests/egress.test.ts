// The way out: every public request goes through the exit-node route's proxy (SOCKS5, or HTTP),
// nothing goes out without one, and a proxy that is down fails the call instead of falling back
// to a direct connection. Proxies and a stand-in ASVZ run on loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { createConnection, createServer as createNetServer } from "node:net";
import { test } from "node:test";

import { Effect, Layer } from "effect";

import { AsvzUnavailable, ExitNodeRequired } from "../src/contracts.ts";
import { Public, publicLayer } from "../src/http.ts";

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const close = async (server: Server) => {
  server.close();
  await once(server, "close");
};

// A plain-HTTP proxy: it gets the whole address in the request line, as a proxy does.
const proxied: string[] = [];
const proxy = createServer((request, response) => {
  proxied.push(`${request.method} ${request.url}`);
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ data: { via: "exit node" } }));
});
const proxyPort = await listen(proxy);

// Stands where ASVZ would be. Nothing may reach it directly.
const direct: string[] = [];
const asvz = createServer((request, response) => {
  direct.push(request.url ?? "");
  response.end("{}");
});
const asvzPort = await listen(asvz);
const origins = {
  schalter: `http://127.0.0.1:${asvzPort}/tn-api/api`,
  www: `http://127.0.0.1:${asvzPort}`,
};

const send = async (setting: string) =>
  await Effect.runPromise(
    Effect.result(
      Public.pipe(
        Effect.flatMap((door) =>
          door.send(
            {
              method: "GET",
              path: "/asvz_api/event_search",
              query: { _format: "json" },
              site: "www",
            },
            setting
          )
        )
      )
    ).pipe(Effect.provide(Layer.fresh(publicLayer(origins))), Effect.scoped)
  );

await test("with the exit node's proxy set, the request goes through it and nowhere else", async () => {
  const result = await send(`http://127.0.0.1:${proxyPort}`);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    body: { data: { via: "exit node" } },
    status: 200,
  });
  assert.deepEqual(proxied, [
    `GET http://127.0.0.1:${asvzPort}/asvz_api/event_search?_format=json`,
  ]);
  assert.deepEqual(direct, []);
});

await test("without a proxy, nothing is sent", async () => {
  const result = await send("");
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeRequired
  );
  assert.deepEqual(direct, []);
});

await test("with the proxy down, the call fails and nothing goes out directly", async () => {
  await close(proxy);
  const result = await send(`http://127.0.0.1:${proxyPort}`);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AsvzUnavailable
  );
  assert.deepEqual(direct, []);
  await close(asvz);
});

await test("over HTTPS the tunnel goes through the proxy too: refused there, the call fails and nothing goes direct", async () => {
  // A proxy that refuses every tunnel, as one whose exit node is down does.
  const tunnels: string[] = [];
  const refusing = createServer();
  refusing.on("connect", (request, socket) => {
    tunnels.push(request.url ?? "");
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  const refusingPort = await listen(refusing);
  // Where ASVZ would be over TLS: a plain socket that records anything that reaches it.
  const reached: string[] = [];
  const target = createNetServer((socket) => {
    reached.push("direct");
    socket.destroy();
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  const address = target.address();
  const targetPort =
    typeof address === "object" && address !== null ? address.port : 0;
  const result = await Effect.runPromise(
    Effect.result(
      Public.pipe(
        Effect.flatMap((door) =>
          door.send(
            { method: "GET", path: "/Lessons/1", site: "schalter" },
            `http://127.0.0.1:${refusingPort}`
          )
        )
      )
    ).pipe(
      Effect.provide(
        Layer.fresh(
          publicLayer({
            schalter: `https://127.0.0.1:${targetPort}/tn-api/api`,
            www: `https://127.0.0.1:${targetPort}`,
          })
        )
      ),
      Effect.scoped
    )
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AsvzUnavailable,
    JSON.stringify(result)
  );
  assert.deepEqual(tunnels, [`127.0.0.1:${targetPort}`]);
  assert.deepEqual(reached, []);
  await close(refusing);
  target.close();
});

await test("through the route's SOCKS5 proxy, host names are resolved at the exit node, not here", async () => {
  // A minimal SOCKS5 server, as a userspace tailscaled offers: no auth, CONNECT only. It records
  // the target it was given and joins it to the stand-in ASVZ, whatever the name.
  const targets: string[] = [];
  const answers = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ path: request.url }));
  });
  const answersPort = await listen(answers);
  const socks = createNetServer((client) => {
    client.once("data", () => {
      client.write(Buffer.from([5, 0]));
      client.once("data", (connect: Buffer) => {
        // VER CMD RSV ATYP, then for a name: its length and the name.
        const [kind, length = 0] = connect.subarray(3, 5);
        const host =
          kind === 3
            ? connect.subarray(5, 5 + length).toString("utf-8")
            : `type ${kind}`;
        targets.push(host);
        const upstream = createConnection(answersPort, "127.0.0.1", () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on("error", () => {
          client.destroy();
        });
      });
    });
  });
  socks.listen(0, "127.0.0.1");
  await once(socks, "listening");
  const address = socks.address();
  const socksPort =
    typeof address === "object" && address !== null ? address.port : 0;
  const result = await Effect.runPromise(
    Effect.result(
      Public.pipe(
        Effect.flatMap((door) =>
          door.send(
            { method: "GET", path: "/Lessons/1", site: "schalter" },
            `socks5h://127.0.0.1:${socksPort}`
          )
        )
      )
    ).pipe(
      Effect.provide(
        Layer.fresh(
          publicLayer({
            // A name that resolves nowhere here: only the proxy can reach it.
            // check-public: allow-next-line a reserved name that never resolves
            schalter: "http://asvz.invalid/tn-api/api",
            // check-public: allow-next-line a reserved name that never resolves
            www: "http://asvz.invalid",
          })
        )
      ),
      Effect.scoped
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.body, { path: "/tn-api/api/Lessons/1" });
  assert.deepEqual(targets, ["asvz.invalid"]);
  socks.close();
  await close(answers);
});
