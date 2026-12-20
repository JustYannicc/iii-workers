import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";

import { NOT_A_WEBSOCKET, refuseSocket } from "./model-routes.ts";
import { passOn } from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import { socketTurns } from "./socket-turns.ts";
import type { RecordTurn } from "./socket-turns.ts";
import { bodyLimit } from "./team/request.ts";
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

// Let ws build the protocol headers. Only the model headers pass between handshakes.
const connect = (req: IncomingMessage, target: Target) => {
  const protocols =
    one(req.headers["sec-websocket-protocol"])
      ?.split(",")
      .map((name) => name.trim()) ?? [];
  return new WebSocket(new URL(req.url ?? "/", target.url.origin), protocols, {
    perMessageDeflate: false,
    maxPayload: bodyLimit,
    finishRequest: (outgoing) => {
      const headers = upstreamHeaders(req.rawHeaders, target.url.host);
      // ws already supplied the proxy's Host.
      for (let i = 2; i + 1 < headers.length; i += 2) {
        outgoing.appendHeader(headers[i] ?? "", headers[i + 1] ?? "");
      }
      outgoing.end();
    },
  });
};

const replyHeaders = (answer: IncomingMessage) => {
  const kept: string[] = [];
  const raw = passOn(answer.rawHeaders);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!/^sec-websocket-|^content-length$/iu.test(name)) {
      kept.push(`${name}: ${raw[i + 1]}`);
    }
  }
  return kept;
};

// A refused handshake is still HTTP. Give the caller the bounded answer and
// end the connection, without ever forwarding the bytes behind its request.
const refused = (answer: IncomingMessage, socket: Duplex, end: () => void) => {
  const body: Buffer[] = [];
  let size = 0;
  answer.on("data", (chunk: Buffer) => {
    if (size < MAX_REFUSAL_BYTES) {
      body.push(chunk.subarray(0, MAX_REFUSAL_BYTES - size));
      size += chunk.length;
    }
  });
  answer.once("end", () => {
    const kept = Buffer.concat(body);
    socket.write(
      [
        `HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ""}`,
        ...replyHeaders(answer),
        `Content-Length: ${kept.length}`,
        "Connection: close",
        "",
        "",
      ].join("\r\n")
    );
    socket.write(kept, end);
  });
  answer.once("error", end);
};

// Slow readers must apply backpressure, just as they do on the HTTP relay.
const forward = (
  from: WebSocket,
  to: WebSocket,
  data: RawData,
  binary: boolean
) => {
  if (to.bufferedAmount < bodyLimit) {
    to.send(data, { binary });
    return;
  }
  from.pause();
  to.send(data, { binary }, () => {
    from.resume();
  });
};

export const relayUpgrade = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: Target,
  record: RecordTurn,
  prepare: RecordTurn
) => {
  socket.pause();
  let upstream: WebSocket;
  try {
    upstream = connect(req, target);
  } catch {
    // ws rejects malformed subprotocol offers before making a request.
    refuseSocket(socket, "400 Bad Request", NOT_A_WEBSOCKET);
    return;
  }

  const turns = socketTurns(req, target.instance, record, prepare);
  let client: WebSocket | undefined;
  let stopped = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const stop = (outcome: TurnFacts["outcome"], code?: number) => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearTimeout(connecting);
    clearTimeout(total);
    clearTimeout(idle);
    turns.close(outcome);
    upstream.terminate();
    if (client && code !== undefined) {
      // ws validates wire codes. These two are local indicators only.
      if (code === 1005) {
        client.close();
      } else {
        client.close(code === 1006 ? 1011 : code);
      }
    } else {
      socket.destroy();
    }
  };
  const timeout = () => {
    stop("timed-out");
  };
  const connecting = setTimeout(timeout, target.connectMs);
  const total = setTimeout(timeout, target.totalMs);
  const touch = () => {
    if (!stopped) {
      clearTimeout(idle);
      idle = setTimeout(timeout, target.idleMs);
    }
  };
  const left = () => {
    stop("client-gone");
  };
  socket.once("close", left);
  socket.once("end", left);
  socket.once("finish", left);
  socket.on("error", left);
  upstream.on("error", () => {
    stop("upstream-failed", 1011);
  });
  upstream.once("close", (code) => {
    stop("upstream-failed", code);
  });

  upstream.once("unexpected-response", (_outgoing, answer) => {
    clearTimeout(connecting);
    touch();
    answer.on("data", touch);
    refused(answer, socket, () => {
      stop("upstream-failed");
    });
  });

  const server = new WebSocketServer({
    clientTracking: false,
    noServer: true,
    handleProtocols: () => upstream.protocol || false,
    perMessageDeflate: false,
    maxPayload: bodyLimit,
  });
  upstream.once("upgrade", (answer) => {
    // Reset idle on wire traffic, including pings and fragments of a message.
    answer.socket.on("data", touch);
    const headers = replyHeaders(answer);
    server.once("headers", (lines) => {
      lines.push(...headers);
    });
  });
  // Wait for ws to validate the upstream handshake before answering 101.
  upstream.once("open", () => {
    clearTimeout(connecting);
    touch();
    server.handleUpgrade(req, socket, head, (ws) => {
      client = ws;
      ws.on("error", left);
      ws.once("close", left);
      ws.on("message", (data, binary) => {
        if (stopped || upstream.readyState !== WebSocket.OPEN) {
          return;
        }
        if (binary || !Buffer.isBuffer(data) || !turns.sent(data)) {
          stop("client-gone", 1008);
          return;
        }
        forward(ws, upstream, data, false);
      });
      upstream.on("message", (data, binary) => {
        if (stopped || ws.readyState !== WebSocket.OPEN) {
          return;
        }
        if (Buffer.isBuffer(data)) {
          turns.received(data);
        }
        forward(upstream, ws, data, binary);
      });
      socket.on("data", touch);
      socket.resume();
    });
  });
};
