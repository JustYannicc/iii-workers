import type { IncomingMessage } from "node:http";
import { connect as netConnect } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";

import {
  FORWARDING,
  PRIORITY_HEADER,
  callerOf,
  pathOf,
} from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import type { TurnFacts } from "./turn-contract.ts";

const MAX_STATUS_LINE_BYTES = 1024;

/**
 * Relay a WebSocket upgrade: the handshake and every frame both ways, byte for byte. One turn's
 * facts for the whole socket when it closes; frames are not read.
 */
export const relayUpgrade = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: Target,
  done: (facts: TurnFacts) => void
) => {
  const started = performance.now();
  const secure = target.url.protocol === "https:";
  const defaultPort = secure ? 443 : 80;
  const port = target.url.port === "" ? defaultPort : Number(target.url.port);
  const upstream = secure
    ? tlsConnect({
        host: target.url.hostname,
        port,
        servername: target.url.hostname,
      })
    : netConnect({ host: target.url.hostname, port });
  let closed = false;
  let status: number | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const close = (outcome: TurnFacts["outcome"]) => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(idle);
    clearTimeout(total);
    upstream.destroy();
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
  // The same limits as an HTTP answer, on traffic in either direction.
  const total = setTimeout(() => {
    close("timed-out");
  }, target.totalMs);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      close("timed-out");
    }, target.idleMs);
  };
  upstream.setTimeout(target.connectMs, () => {
    close("timed-out");
  });
  upstream.once(secure ? "secureConnect" : "connect", () => {
    upstream.setTimeout(0);
    touch();
    const lines = [
      `${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`,
      `Host: ${target.url.host}`,
    ];
    const raw = req.rawHeaders;
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const name = (raw[i] ?? "").toLowerCase();
      if (
        name !== "host" &&
        name !== PRIORITY_HEADER &&
        !FORWARDING.has(name)
      ) {
        lines.push(`${raw[i]}: ${raw[i + 1]}`);
      }
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) {
      upstream.write(head);
    }
    // The status line can span chunks. Bound the copy and relay every byte unchanged.
    let statusLine = "";
    const readStatus = (chunk: Buffer) => {
      statusLine += chunk.toString(
        "latin1",
        0,
        MAX_STATUS_LINE_BYTES - statusLine.length
      );
      const end = statusLine.indexOf("\r\n");
      if (end !== -1) {
        const code = /^HTTP\/1\.[01] (?<code>\d{3})(?: |$)/u.exec(
          statusLine.slice(0, end)
        )?.groups?.code;
        status = code === undefined ? undefined : Number(code);
      }
      if (end !== -1 || statusLine.length === MAX_STATUS_LINE_BYTES) {
        upstream.off("data", readStatus);
      }
    };
    upstream.on("data", readStatus);
    upstream.on("data", touch);
    socket.on("data", touch);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const ended = () => {
    close(
      status === undefined || status === 101 ? "completed" : "upstream-failed"
    );
  };
  upstream.on("error", () => {
    close("upstream-failed");
  });
  upstream.on("close", ended);
  // A caller that ends its side has closed the socket: both sides go.
  socket.on("end", ended);
  socket.on("error", () => {
    close("client-gone");
  });
  socket.on("close", ended);
};
