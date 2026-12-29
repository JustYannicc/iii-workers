// One signed-in WebSocket to Home Assistant: JSON messages in and out. Tests replace it with a
// fake Home Assistant (tests/fake-ha.ts); everything above it is the same code either way.
//
// Only a Connector (connect.ts) hands this file the address and the token, which stay Redacted
// up to the wire: no reason this file gives names the host, so neither reaches a caller or a
// log. The token travels only over https or wss, or to this machine.
import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
} from "effect";
import type { Scope } from "effect";
import { Unavailable } from "smart-home/errors";

import { scrub } from "../model.ts";

export type Message = Schema.JsonObject;
export type JsonValue = Schema.Json | undefined;

export interface DecodedMessages {
  readonly messages: readonly Message[];
  readonly droppedUnreadable: number;
}

/** Decodes WebSocket JSON objects and counts each payload item the protocol cannot read. */
export const decodeMessages = (raw: string): DecodedMessages => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { droppedUnreadable: 1, messages: [] };
  }
  const parsed = Schema.decodeUnknownOption(Schema.Json)(value);
  if (Option.isNone(parsed)) {
    return { droppedUnreadable: 1, messages: [] };
  }
  const values = Schema.is(Schema.Array(Schema.Json))(parsed.value)
    ? parsed.value
    : [parsed.value];
  const messages: Message[] = [];
  let droppedUnreadable = 0;
  for (const item of values) {
    if (Schema.is(Schema.JsonObject)(item)) {
      messages.push(item);
    } else {
      droppedUnreadable += 1;
    }
  }
  return { droppedUnreadable, messages };
};

export interface Wire {
  /** Home Assistant's version, from the handshake. */
  readonly version: string;
  readonly send: (message: Message) => Effect.Effect<void, Unavailable>;
  /** Every message after the handshake. Fails with Unavailable once the socket closes. */
  readonly incoming: Queue.Dequeue<Message, Unavailable>;
}

export interface Opened {
  readonly wire: Wire;
  /**
   * An authenticated GET of a path under the instance, for images. Only a path of plain segments
   * is fetched, at exactly that path on the configured origin, and no redirect is followed.
   */
  readonly fetch: (
    path: string
  ) => Effect.Effect<
    { bytes: Uint8Array; mimeType: string; status: number },
    Unavailable
  >;
}

/** Where Home Assistant is and the token it takes, both kept Redacted until the wire. */
export interface Endpoint {
  readonly url: Redacted.Redacted;
  readonly token: Redacted.Redacted;
}

export class Transport extends Context.Service<
  Transport,
  {
    readonly open: (
      endpoint: Endpoint,
      timeout: number,
      onUnreadableMessage: () => void
    ) => Effect.Effect<Opened, Unavailable, Scope.Scope>;
  }
>()("home-assistant/Transport") {}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;

/**
 * Home Assistant's address, when the token may travel to it: https, or http to this machine only,
 * with no credentials, query or fragment of its own. Null for anything else.
 */
export const checkAddress = (text: string): URL | null => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const plain =
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "";
  const safe =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.test(url.hostname));
  return plain && safe ? url : null;
};

/** http://host:8123 → ws://host:8123/api/websocket; a path already given is kept. check-public: allow a placeholder host */
export const socketUrl = (base: string): string => {
  const url = new URL(base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/$/u, "")}/api/websocket`;
  return url.toString();
};

const unavailable = (reason: string) => new Unavailable({ reason });

// A path segment as the worker builds them: letters, digits, `_`, `-`, `.`; never `.` or `..`.
const SEGMENT = /^[A-Za-z0-9_.-]+$/u;

/**
 * Where a path under Home Assistant is: the configured origin, the configured address's own path,
 * then the path as given. Null when the path is not `/`-led plain segments, or when the address
 * would differ from them in any way (a segment resolved away, a query, a fragment, another host).
 */
export const pathUrl = (base: string, path: string): URL | null => {
  const segments = path.split("/");
  if (
    segments[0] !== "" ||
    segments
      .slice(1)
      .some((part) => !SEGMENT.test(part) || part === "." || part === "..")
  ) {
    return null;
  }
  const root = new URL(base);
  const wanted = `${root.pathname.replace(/\/$/u, "")}${path}`;
  const url = new URL(`${root.origin}${wanted}`);
  return url.origin === root.origin &&
    url.pathname === wanted &&
    url.search === "" &&
    url.hash === ""
    ? url
    : null;
};

/**
 * An authenticated GET of a plain path under Home Assistant's address: exactly that path on that
 * origin, no redirect followed (a redirect would take the token elsewhere), and an answer from any
 * other address refused. Throws on anything else.
 */
export const fetchUnder = async (
  base: string,
  token: Redacted.Redacted,
  path: string,
  timeout: number,
  interrupted: AbortSignal
) => {
  const url = checkAddress(base) === null ? null : pathUrl(base, path);
  if (url === null) {
    throw new Error("not a plain path at a safe address");
  }
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${Redacted.value(token)}` },
    redirect: "error",
    signal: AbortSignal.any([interrupted, AbortSignal.timeout(timeout * 1000)]),
  });
  if (response.url !== url.href) {
    await response.body?.cancel();
    throw new Error("answered from another address");
  }
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mimeType:
      response.headers.get("content-type") ?? "application/octet-stream",
    status: response.status,
  };
};

const openWebSocket = (
  endpoint: Endpoint,
  timeout: number,
  onUnreadableMessage: () => void
) =>
  Effect.gen(function* openWire() {
    const base = Redacted.value(endpoint.url);
    const { token } = endpoint;
    if (checkAddress(base) === null) {
      return yield* unavailable(
        "Home Assistant's address is neither https nor on this machine, so the token would cross the network in the clear"
      );
    }
    const address = socketUrl(base);
    const incoming = yield* Queue.unbounded<Message, Unavailable>();
    const socket = yield* Effect.acquireRelease(
      Effect.try({
        catch: () => unavailable("cannot open a WebSocket to Home Assistant"),
        try: () => new WebSocket(address),
      }),
      (ws) =>
        Effect.sync(() => {
          ws.close();
        })
    );
    socket.addEventListener("message", (event) => {
      const decoded = decodeMessages(String(event.data));
      for (let index = 0; index < decoded.droppedUnreadable; index += 1) {
        onUnreadableMessage();
      }
      for (const message of decoded.messages) {
        Queue.offerUnsafe(incoming, message);
      }
    });
    socket.addEventListener("close", (event) => {
      Queue.failCauseUnsafe(
        incoming,
        Cause.fail(
          unavailable(
            `the connection closed${event.reason ? `: ${scrub(event.reason)}` : ` (${event.code})`}`
          )
        )
      );
    });
    socket.addEventListener("error", () => {
      Queue.failCauseUnsafe(
        incoming,
        Cause.fail(unavailable("cannot reach Home Assistant"))
      );
    });

    const send = (message: Message) =>
      Effect.try({
        catch: () => unavailable("the connection is not open"),
        try: () => {
          socket.send(JSON.stringify(message));
        },
      });

    // The handshake: auth_required, our token, then auth_ok or auth_invalid.
    const version = yield* Effect.gen(function* handshake() {
      const first = yield* Queue.take(incoming);
      if (first.type !== "auth_required") {
        return yield* unavailable(
          "the address does not answer like Home Assistant"
        );
      }
      yield* send({ access_token: Redacted.value(token), type: "auth" });
      const answer = yield* Queue.take(incoming);
      if (answer.type === "auth_invalid") {
        return yield* unavailable(
          "Home Assistant refused the token: make a new long-lived access token"
        );
      }
      if (answer.type !== "auth_ok") {
        return yield* unavailable("Home Assistant answered the sign-in oddly");
      }
      return Schema.is(Schema.String)(answer.ha_version)
        ? answer.ha_version
        : "unknown";
    }).pipe(
      Effect.timeoutOrElse({
        duration: `${timeout} seconds`,
        orElse: () =>
          Effect.fail(
            unavailable(`no answer from Home Assistant in ${timeout}s`)
          ),
      })
    );

    const fetchPath = (path: string) =>
      Effect.tryPromise({
        // The error names the address: only the path is told.
        catch: () => unavailable(`cannot fetch ${path}`),
        // An interrupted call cancels the fetch too.
        try: async (interrupted) =>
          await fetchUnder(base, token, path, timeout, interrupted),
      });

    return {
      fetch: fetchPath,
      wire: { incoming, send, version },
    } satisfies Opened;
  });

export const webSocketTransport: Layer.Layer<Transport> = Layer.succeed(
  Transport
)({
  open: openWebSocket,
});
