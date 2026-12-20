import { once } from "node:events";
// The front door with its limits read, in front of two stand-ins: a proxy that answers model
// traffic (`/v1/models` by client key) and records every request it gets, and a management API
// that answers `auth-files` and `auth-files/models` in CLIProxyAPI's shape and counts its reads.
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";

import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { defineFunction, implement, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";

import { balanceDefaults } from "../src/balance-settings.ts";
import type { KeyCap } from "../src/cap-settings.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import {
  AllowedDestinations,
  decodeDestinations,
} from "../src/destinations.ts";
import { present } from "../src/fields.ts";
import { frontDoorWith } from "../src/front-door.ts";
import type { LimitsTiming } from "../src/limits-door.ts";
import { ManagementKeys } from "../src/management.ts";
import { DOOR_LIMITS } from "../src/model-routes.ts";
import { header } from "../src/relay-headers.ts";
import { settings } from "../src/settings.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";
import { freePort, listenOn } from "./door-fixture.ts";
import { FABLE, OPUS } from "./limits-pool-builders.ts";

/** Client keys the stand-in proxy knows, and the models each sees. */
export const KEYS = {
  bad: "fixture-refused-key",
  broken: "fixture-key-the-proxy-fails-on",
  narrow: "fixture-opus-only-key",
  wide: "fixture-both-models-key",
} as const;

const VISIBLE = new Map<string, readonly string[]>([
  [KEYS.narrow, [OPUS]],
  [KEYS.wide, [OPUS, FABLE]],
]);

const resolve = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

const unix = (iso: string) => String(Date.parse(iso) / 1000);

/** Two Claude accounts as `auth-files` lists them: one with room, one spent for the week. */
const authFile = (
  index: string,
  file: string,
  used: string,
  spent: boolean
) => ({
  auth_index: index,
  cooldowns: spent
    ? [
        {
          reason: "credential_quota",
          remaining_seconds: 7200,
          retry_at: "2099-01-01T02:00:00Z",
          scope: "credential",
        },
      ]
    : [],
  disabled: false,
  email: `${file}@example.com`,
  id: `${file}.json`,
  name: `${file}.json`,
  provider: "claude",
  quota: {
    observed_at: "2026-01-01T00:00:00Z",
    signals: {
      "Anthropic-Ratelimit-Unified-7d-Reset": unix("2099-01-01T02:00:00Z"),
      "Anthropic-Ratelimit-Unified-7d-Status": spent ? "rejected" : "allowed",
      "Anthropic-Ratelimit-Unified-7d-Utilization": used,
    },
  },
  status: spent ? "error" : "active",
  unavailable: spent,
});

export const ACCOUNTS = [
  authFile("4be21f09a7c3d6e8", "acct-one", "0.25", false),
  authFile("91d0c7e2b5a84f36", "acct-two", "1.0", true),
];

export interface DoorOptions {
  readonly timing: LimitsTiming;
  readonly caps?: readonly KeyCap[];
  readonly state?: MemoryState;
  /** When the proxy says it listed its accounts; omitted, the gateway's own clock is used. */
  readonly listedAt?: string;
}

/** Answers of the management stand-in, and every path it was asked for. */
const managementStandIn = (options: DoorOptions) => {
  const asked: string[] = [];
  const client = HttpClient.make((request, url) => {
    const path = url.pathname.replace("/v0/management/", "");
    asked.push(path);
    const body =
      path === "auth-files"
        ? {
            files: ACCOUNTS,
            ...present({ observed_at: options.listedAt }),
          }
        : { models: [{ id: OPUS }, { id: FABLE }] };
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json(body))
    );
  });
  return { asked, layer: Layer.succeed(HttpClient.HttpClient)(client) };
};

/** The stand-in proxy: every request's path and headers, and `/v1/models` by key. */
const proxyStandIn = () => {
  const reached: {
    readonly path: string;
    readonly headers: readonly string[];
  }[] = [];
  const proxy: Server = createServer((req, res) => {
    reached.push({ headers: req.rawHeaders, path: req.url ?? "" });
    const key =
      /^Bearer (?<key>.+)$/u.exec(req.headers.authorization ?? "")?.groups
        ?.key ?? header(req, "x-api-key");
    const visible = key === undefined ? undefined : VISIBLE.get(key);
    if (req.url === "/v1/messages/count_tokens" && visible !== undefined) {
      req.resume();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"input_tokens":6}');
      return;
    }
    if (req.url !== "/v1/models" || key === KEYS.broken) {
      res.writeHead(500).end();
      return;
    }
    if (visible === undefined) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"error":"Invalid API key"}');
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: visible.map((id) => ({ id, object: "model" })),
        object: "list",
      })
    );
  });
  proxy.on("upgrade", (req, socket) => {
    reached.push({ headers: req.rawHeaders, path: req.url ?? "" });
    socket.destroy();
  });
  return { proxy, reached };
};

/** The door, its stand-ins, and what each saw. Build `layer` in a scope; `close` after. */
export const limitsDoor = async (options: DoorOptions) => {
  const { proxy, reached } = proxyStandIn();
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const management = managementStandIn(options);
  const door = frontDoorWith(200, DOOR_LIMITS, options.timing).pipe(
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        decodeDestinations(
          JSON.stringify({
            main: {
              management: {
                origin: "https://management.example.com",
                secrets: ["MANAGEMENT_KEY"],
              },
              trafficOrigin: `http://127.0.0.1:${proxyPort}`,
            },
          })
        )
      )
    ),
    Layer.provide(serve(turnLive)),
    Layer.provide(conversation.layer),
    Layer.provide(ManagementKeys.layer),
    Layer.provide(management.layer)
  );
  const layer = Layer.mergeAll(
    door,
    serve(
      implement(resolve, ({ ref }) =>
        Effect.succeed({ name: ref, value: "fixture-management-key" })
      )
    )
  ).pipe(
    Layer.provide(
      settings.of({
        ...historyDefaults,
        ...capacityDefaults,
        caps: options.caps ?? [],
        balance: balanceDefaults,
        connectSeconds: 5,
        instances: [
          {
            labels: {},
            managementKey: "secret://MANAGEMENT_KEY",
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
    Layer.provide(
      testLayer({ name: "gateway", ...present({ state: options.state }) })
    )
  );
  const close = () => {
    proxy.closeAllConnections();
    proxy.close();
  };
  return { close, layer, managementAsked: management.asked, port, reached };
};

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

const STATUS = /^HTTP\/1\.1 (?<status>\d{3}) /u;
const HEADER = /^(?<name>[^:]+):\s*(?<value>.*)$/u;

/** One request written as raw bytes, so its path and method reach the door exactly as spelled. */
export const raw = async (
  port: number,
  path: string,
  headers: readonly string[] = [],
  method = "GET",
  payload = ""
): Promise<Answer> => {
  const client = connect(port, "127.0.0.1");
  const data: Buffer[] = [];
  client.on("data", (chunk: Buffer) => {
    data.push(chunk);
  });
  const length =
    payload === "" ? "" : `Content-Length: ${Buffer.byteLength(payload)}\r\n`;
  client.write(
    `${method} ${path} HTTP/1.1\r\nHost: door\r\nConnection: close\r\n${headers.map((line) => `${line}\r\n`).join("")}${length}\r\n${payload}`
  );
  await once(client, "end");
  client.destroy();
  const text = Buffer.concat(data).toString();
  const [head = "", body = ""] = text.split("\r\n\r\n");
  const lines = head.split("\r\n").slice(1);
  return {
    headers: Object.fromEntries(
      lines.flatMap((line) => {
        const match = HEADER.exec(line)?.groups;
        return match === undefined
          ? []
          : [[match.name?.toLowerCase() ?? "", match.value ?? ""]];
      })
    ),
    status: Number(STATUS.exec(text)?.groups?.status ?? 0),
    text: body,
  };
};

export const bearer = (key: string) => [`Authorization: Bearer ${key}`];
