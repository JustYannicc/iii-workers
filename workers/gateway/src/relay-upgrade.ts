import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";

import type { UsageBound } from "./cap-request.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { upstreamHeaders } from "./upstream-request.ts";

/** How much of a refused handshake's answer is passed back to the caller. */
const MAX_REFUSAL_BYTES = 64 * 1024;

/** A WebSocket key: 16 bytes, base64 (RFC 6455 4.1). */
const WEBSOCKET_KEY = /^[A-Za-z0-9+/]{22}==$/u;

const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? undefined : value;

/**
 * Whether an upgrade is a WebSocket handshake and nothing else: a GET without a body, asking for
 * `websocket` alone, with its key and version. Any other upgrade would make the relay a pipe to
 * the proxy for whatever the caller sends next.
 */
export const isWebSocketHandshake = (req: IncomingMessage): boolean =>
  req.method === "GET" &&
  one(req.headers.upgrade)?.toLowerCase() === "websocket" &&
  WEBSOCKET_KEY.test(one(req.headers["sec-websocket-key"]) ?? "") &&
  one(req.headers["sec-websocket-version"]) !== undefined &&
  req.headers["transfer-encoding"] === undefined &&
  (req.headers["content-length"] === undefined ||
    req.headers["content-length"] === "0");

/** The handshake for the proxy: the allowlisted headers, and the upgrade written out by the door. */
const handshakeHeaders = (
  raw: readonly string[],
  host: string,
  extensions: boolean
) => [
  ...upstreamHeaders(raw, host, true, extensions),
  "Connection",
  "Upgrade",
  "Upgrade",
  "websocket",
];

/** An answer's head as it goes back to the caller: status line, headers, blank line. */
const headOf = (status: number, message: string, raw: readonly string[]) => {
  const lines = [`HTTP/1.1 ${status} ${message}`];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    lines.push(`${raw[i]}: ${raw[i + 1]}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
};

/** A refused handshake's headers for the caller: its own, its length, and the end of it. */
const closingHeaders = (raw: readonly string[], length: number) => {
  const kept: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = (raw[i] ?? "").toLowerCase();
    if (
      name !== "connection" &&
      name !== "content-length" &&
      name !== "transfer-encoding" &&
      name !== "keep-alive"
    ) {
      kept.push(raw[i] ?? "", raw[i + 1] ?? "");
    }
  }
  kept.push("Content-Length", String(length), "Connection", "close");
  return kept;
};

/**
 * Relay a WebSocket upgrade. The handshake goes to the proxy on a connection of its own; nothing
 * the caller sends is passed on until the proxy has answered 101, and then every frame goes both
 * ways, byte for byte. Any other answer goes back to the caller with `Connection: close`, and both
 * connections end, so nothing sent after the handshake reaches the proxy. One turn's facts for the
 * whole socket when it closes; frames are not read.
 */
export const relayUpgrade = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: Target,
  done: (facts: TurnFacts) => void,
  wire?: UsageBound
) => {
  const started = performance.now();
  const secure = target.url.protocol === "https:";
  let closed = false;
  let status: number | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let upstream: Duplex | undefined;
  // Nothing of the caller's is read until the proxy has switched protocols.
  socket.pause();
  const outgoing = (secure ? httpsRequest : httpRequest)({
    agent: false,
    headers: handshakeHeaders(
      req.rawHeaders,
      target.url.host,
      wire === undefined
    ),
    host: target.url.hostname,
    method: "GET",
    path: req.url ?? "/",
    port: target.url.port === "" ? undefined : Number(target.url.port),
    servername: secure ? target.url.hostname : undefined,
  });
  // The same limits as an HTTP answer, on traffic in either direction.
  const timers = {
    connecting: setTimeout(() => {
      close("timed-out");
    }, target.connectMs),
    total: setTimeout(() => {
      close("timed-out");
    }, target.totalMs),
  };
  const close = (outcome: TurnFacts["outcome"]) => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(idle);
    clearTimeout(timers.total);
    clearTimeout(timers.connecting);
    upstream?.destroy();
    outgoing.destroy();
    socket.destroy();
    const turn: TurnFacts = {
      ...callerOf(req),
      durationMs: Math.round(performance.now() - started),
      instance: target.instance,
      method: req.method ?? "GET",
      outcome,
      path: pathOf(req.url),
      streamed: true,
      websocket: true,
    };
    const facts = status === undefined ? turn : { ...turn, status };
    setImmediate(() => {
      done(facts);
    });
  };
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      close("timed-out");
    }, target.idleMs);
  };
  outgoing.on("upgrade", (answer, proxied, proxiedHead) => {
    clearTimeout(timers.connecting);
    status = answer.statusCode;
    upstream = proxied;
    touch();
    socket.write(
      headOf(
        101,
        answer.statusMessage ?? "Switching Protocols",
        answer.rawHeaders
      )
    );
    if (proxiedHead.length > 0) {
      socket.write(proxiedHead);
    }
    if (head.length > 0) {
      proxied.write(head);
    }
    if (wire !== undefined) {
      // The HTTP parser may have read the first bytes beyond either handshake.
      wire.input = head.length;
      wire.output = proxiedHead.length;
      socket.on("data", (chunk: Buffer) => {
        wire.input = (wire.input ?? 0) + chunk.length;
      });
      proxied.on("data", (chunk: Buffer) => {
        wire.output = (wire.output ?? 0) + chunk.length;
      });
    }
    proxied.on("data", touch);
    socket.on("data", touch);
    proxied.pipe(socket);
    socket.pipe(proxied);
    socket.resume();
    proxied.on("error", () => {
      close("upstream-failed");
    });
    proxied.on("close", () => {
      close("completed");
    });
  });
  // Not switched: the answer goes back whole (bounded), and the connection ends with it.
  outgoing.on("response", (answer) => {
    clearTimeout(timers.connecting);
    status = answer.statusCode;
    touch();
    const body: Buffer[] = [];
    let size = 0;
    answer.on("data", (chunk: Buffer) => {
      touch();
      if (size < MAX_REFUSAL_BYTES) {
        body.push(chunk.subarray(0, MAX_REFUSAL_BYTES - size));
        size += chunk.length;
      }
    });
    answer.once("end", () => {
      const kept = Buffer.concat(body);
      socket.write(
        headOf(
          answer.statusCode ?? 502,
          answer.statusMessage ?? "",
          closingHeaders(answer.rawHeaders, kept.length)
        )
      );
      socket.write(kept, () => {
        close("upstream-failed");
      });
    });
    answer.once("error", () => {
      close("upstream-failed");
    });
  });
  outgoing.on("error", () => {
    close("upstream-failed");
  });
  outgoing.end();
  // A caller that leaves ends both sides.
  const left = () => {
    close(status === 101 ? "completed" : "client-gone");
  };
  socket.on("end", left);
  socket.on("close", left);
  socket.on("error", () => {
    close("client-gone");
  });
};
