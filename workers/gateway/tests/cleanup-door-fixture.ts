// The front door with dictation clean-up, a stand-in for iii's voice worker, and a stand-in proxy
// that keeps every byte it was sent.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { gzipSync } from "node:zlib";

import { Effect, Layer, Logger, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import type { CallFailed } from "iii-effect";
import {
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";

import type { KeyCap } from "../src/cap-settings.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { RAW } from "./cleanup-apps.ts";
import type { Body } from "./cleanup-apps.ts";
import { doorBeside, freePort } from "./door-fixture.ts";
import { KEYS, raw } from "./limits-door-fixture.ts";

export const PATH = "/v1/chat/completions";
export const LIST =
  '{ "data": [{"id":"example","object":"model"} ], "object": "list" }';

/** As the voice worker has it (voice/src/functions/cleanup.rs), for a stand-in. */
const cleanup = defineFunction({
  description: "Stand-in for the voice worker's clean-up.",
  id: "voice::cleanup",
  input: Schema.Struct({
    agreed: Schema.optionalKey(Schema.Array(Schema.String)),
    cleanup: Schema.optionalKey(Schema.Boolean),
    hints: Schema.optionalKey(Schema.Array(Schema.String)),
    text: Schema.String,
  }),
  output: Schema.Struct({
    cleanup_error: Schema.optionalKey(Schema.String),
    cleanup_model: Schema.optionalKey(Schema.String),
    raw_text: Schema.optionalKey(Schema.String),
    text: Schema.String,
  }),
});
type Voice = (
  input: typeof cleanup.input.Type
) => Effect.Effect<typeof cleanup.output.Type>;

export const CLEANED = "Send the report to Jonas by Friday.";
export const cleans: Voice = ({ text }) =>
  Effect.succeed({
    cleanup_model: "example::small",
    raw_text: text,
    text: CLEANED,
  });

const Bound = Schema.Struct({ port: Schema.Int });

const ANSWER = '{"id":"from-the-proxy"}';

/** Answers `/v1/models` by key and any other request alike, once its body is whole. */
export const proxyStandIn = (broken: boolean) => {
  const requests: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let sent = "";
    socket.setEncoding("latin1");
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("data", (chunk: string) => {
      sent += chunk;
      const [head = "", ...rest] = sent.split("\r\n\r\n");
      const body = rest.join("\r\n\r\n");
      const length = /content-length: (?<length>\d+)/iu.exec(head)?.groups
        ?.length;
      const whole = /transfer-encoding/iu.test(head)
        ? body.endsWith("0\r\n\r\n") || body.endsWith("0")
        : body.length >= Number(length ?? 0);
      if (!sent.includes("\r\n\r\n") || !whole) {
        return;
      }
      requests.push(sent);
      const list = head.startsWith("GET /v1/models");
      const known = head.includes(KEYS.narrow);
      if (list && broken) {
        socket.end(
          "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return;
      }
      const packed = list && /accept-encoding: gzip/iu.test(head);
      const answer = Buffer.from(list ? LIST : ANSWER);
      const out = packed ? gzipSync(answer) : answer;
      socket.write(
        `HTTP/1.1 ${known ? "200 OK" : "401 Unauthorized"}\r\nContent-Type: application/json\r\n${packed ? "Content-Encoding: gzip\r\n" : ""}Content-Length: ${out.length}\r\nConnection: close\r\n\r\n`
      );
      socket.end(out);
    });
  });
  return {
    close: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    },
    requests,
    server,
  };
};

export interface Door {
  readonly port: number;
  readonly events: readonly WideEvent[];
  /** What the voice worker was asked. */
  readonly asked: readonly (typeof cleanup.input.Type)[];
  /** Every request the proxy got, as sent, but for the port it was sent to. */
  readonly reached: () => readonly string[];
}

export const withCleanup = async (
  options: {
    readonly caps?: readonly KeyCap[];
    readonly on?: boolean;
    /** The proxy cannot say whether a key is good. */
    readonly proxyBroken?: boolean;
    /** How the call of Voice fails, as the engine hands it back. */
    readonly failure?: CallFailed;
    /** Null for an engine without the voice worker. */
    readonly voice?: Voice | null;
  },
  check: (door: Door) => Promise<void>
) => {
  const {
    caps = [],
    failure,
    on = true,
    proxyBroken = false,
    voice = cleans,
  } = options;
  const proxy = proxyStandIn(proxyBroken);
  const logged: unknown[] = [];
  const events: WideEvent[] = [];
  const asked: (typeof cleanup.input.Type)[] = [];
  proxy.server.listen(0, "127.0.0.1");
  await once(proxy.server, "listening");
  const { port: proxyPort } = Schema.decodeUnknownSync(Bound)(
    proxy.server.address()
  );
  const port = await freePort();
  const worker = testLayer({
    intercept: ({ functionId }, proceed) =>
      failure !== undefined && functionId === cleanup.id
        ? Effect.fail(failure)
        : proceed,
    onEvent: (event) => {
      events.push(event);
    },
    state: memoryState(),
  });
  const standIn =
    voice === null
      ? Layer.empty
      : serve(
          implement(cleanup, (input) => {
            asked.push(input);
            return voice(input);
          })
        );
  const layer = Layer.mergeAll(frontDoorWith(30), standIn).pipe(
    Layer.provide(serve(turnLive)),
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient)(
        HttpClient.make((req) =>
          Effect.succeed(HttpClientResponse.fromWeb(req, Response.json({})))
        )
      )
    ),
    Layer.provide(conversation.layer),
    Layer.provide(doorBeside(port, proxyPort, caps, worker, on))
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
          await check({
            asked,
            events,
            port,
            reached: () =>
              proxy.requests.map((sent) =>
                sent.replaceAll(String(proxyPort), "PORT")
              ),
          });
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Logger.layer(
            [
              Logger.make(({ cause, message }) => {
                logged.push(message, String(cause));
              }),
            ],
            { mergeWithExisting: true }
          )
        )
      )
    );
    // No test's text may be in what the worker logs, whatever the test is about.
    for (const secret of [RAW, CLEANED]) {
      assert.ok(!JSON.stringify(logged).includes(secret), "text in the log");
    }
  } finally {
    proxy.close();
  }
  return events;
};

export const post = async (
  port: number,
  body: Body,
  key: string | null = KEYS.narrow,
  signal: AbortSignal | null = null
) => {
  const headers = new Headers({ "content-type": "application/json" });
  if (key !== null) {
    headers.set("authorization", `Bearer ${key}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}${PATH}`, {
    body: JSON.stringify(body),
    headers,
    method: "POST",
    signal,
  });
  return {
    retryAfter: response.headers.get("retry-after"),
    status: response.status,
    text: await response.text(),
    type: response.headers.get("content-type"),
  };
};
