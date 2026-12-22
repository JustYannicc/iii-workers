import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { RequestListener } from "node:http";

import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import { serve, testLayer, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { WebSocketServer } from "ws";

import type { KeyCap } from "../src/cap-settings.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";
import { KEYS, raw } from "./limits-door-fixture.ts";
import { SSE } from "./relay-fixtures.ts";

export const key = KEYS.narrow;
export const identity = {
  label: "Test cap",
  period: "day",
  models: ["private-request-model", "example"],
  endpoints: ["/v1/messages", "/v1/responses"],
  sha256: createHash("sha256").update(key).digest("hex"),
  timeZone: "UTC",
} as const;
export const cap = { ...identity, tokens: 20 };
export const withDoor = async (
  state: MemoryState,
  check: (
    port: number,
    events: WideEvent[],
    reached: string[]
  ) => Promise<void>,
  entries: readonly KeyCap[] = [cap],
  respond?: RequestListener,
  priceClient?: HttpClient.HttpClient
) => {
  const reached: string[] = [];
  const events: WideEvent[] = [];
  const proxy = createServer((req, res) => {
    reached.push(req.method ?? "");
    assert.equal(req.headers["content-encoding"], undefined);
    if (respond !== undefined) {
      respond(req, res);
      return;
    }
    if (req.url === "/v1/responses?hold") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: {}\n\n");
      return;
    }
    if (req.url === "/v1/responses") {
      req.resume();
      req.once("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
      return;
    }
    const body = SSE.join("");
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "content-length": Buffer.byteLength(body),
    });
    res.end(body);
  });
  const sockets = new WebSocketServer({
    server: proxy,
    perMessageDeflate: true,
  });
  sockets.on("connection", (socket) => {
    reached.push("upgrade");
    socket.on("message", (data, binary) => {
      socket.send(data, { binary });
    });
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = testLayer({
    state,
    onEvent: (event) => {
      events.push(event);
    },
  });
  const layer = frontDoorWith(30).pipe(
    Layer.provide(serve(turnLive)),
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient)(
        priceClient ??
          HttpClient.make((req) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                req,
                Response.json({
                  example: {
                    models: {
                      "private-request-model": {
                        limit: { context: 500, output: 12 },
                        cost: { input: 1, output: 2 },
                      },
                    },
                  },
                })
              )
            )
          )
      )
    ),
    Layer.provide(conversation.layer),
    Layer.provide(doorBeside(port, proxyPort, entries, worker))
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* Layer.build(layer);
        yield* waitFor(
          "the listener",
          Effect.promise(async () => {
            const answer = await raw(port, "/v1/iii").catch(() => null);
            return answer?.status === 404;
          })
        );
        yield* Effect.promise(async () => {
          await check(port, events, reached);
        });
      }).pipe(Effect.scoped)
    );
    return events.filter((event) => event.action === "gateway::turn");
  } finally {
    for (const client of sockets.clients) {
      client.terminate();
    }
    sockets.close();
    proxy.closeAllConnections();
    proxy.close();
  }
};
