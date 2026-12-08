// The front door's relay: a request in, the same bytes to the proxy, the proxy's answer back
// unchanged, and the facts of the turn when it ends. Plain Node streams: the bytes never pass
// through Effect or the engine.
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect } from "node:net";
import type { Duplex, Transform } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from "node:zlib";

import type { TurnFacts } from "./turn-contract.ts";
import { usageReader } from "./usage.ts";

/** What the relay needs to know for one request: where to, and its limits. */
export interface Target {
  readonly instance: string;
  readonly url: URL;
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

// Hop-by-hop headers belong to one connection and are not passed on (RFC 9110 7.6.1).
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

const hash = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** `rawHeaders` without hop-by-hop ones, repeated headers kept, as Node takes them back. */
const passOn = (raw: readonly string[], extra: readonly string[] = []) => {
  // Headers the Connection header names are hop-by-hop too.
  const named = new Set(HOP_BY_HOP);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if ((raw[i] ?? "").toLowerCase() === "connection") {
      for (const token of (raw[i + 1] ?? "").split(",")) {
        named.add(token.trim().toLowerCase());
      }
    }
  }
  const kept: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!named.has(name.toLowerCase())) {
      kept.push(name, raw[i + 1] ?? "");
    }
  }
  return [...kept, ...extra];
};

const header = (req: IncomingMessage, name: string) => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** Who asked and in which conversation, from the request's headers; never a key or text. */
export const callerOf = (req: IncomingMessage) => {
  const bearer = /^bearer\s+(?<key>.+)$/iu.exec(
    header(req, "authorization") ?? ""
  )?.groups?.key;
  const key = bearer ?? header(req, "x-api-key");
  const client = key === undefined ? "anonymous" : `key-${hash(key.trim(), 6)}`;
  const agent = header(req, "user-agent");
  const tool =
    agent === undefined ? undefined : agent.split(/\s+/u)[0]?.slice(0, 80);
  // Codex sends session-id (and thread-id); Claude Code x-claude-code-session-id.
  const thread =
    header(req, "x-claude-code-session-id") ??
    header(req, "session-id") ??
    header(req, "thread-id");
  const conversation =
    thread === undefined
      ? `${client}:${tool ?? "unknown"}`
      : `thread-${hash(thread, 16)}`;
  return { client, conversation, ...(tool === undefined ? {} : { tool }) };
};

/**
 * A decompressor for the copy the usage reader gets, by Content-Encoding: undefined for plain
 * bytes, null for an encoding it cannot read (then no usage is read; the relay is unaffected).
 */
const decompressorFor = (
  encoding: string | string[] | undefined
): Transform | null | undefined => {
  const name = (Array.isArray(encoding) ? encoding.join(",") : (encoding ?? ""))
    .trim()
    .toLowerCase();
  switch (name) {
    case "":
    case "identity": {
      return undefined;
    }
    case "gzip":
    case "x-gzip": {
      return createGunzip();
    }
    case "deflate": {
      return createInflate();
    }
    case "br": {
      return createBrotliDecompress();
    }
    case "zstd": {
      return createZstdDecompress();
    }
    default: {
      return null;
    }
  }
};

const pathOf = (url: string | undefined) => (url ?? "/").split("?")[0] ?? "/";

/**
 * Relay one HTTP request to `target` and its answer back. `done` gets the turn's facts once the
 * answer has ended, however it ended; it is called exactly once.
 */
export const relayHttp = (
  req: IncomingMessage,
  res: ServerResponse,
  target: Target,
  done: (facts: TurnFacts) => void
) => {
  const started = performance.now();
  const caller = callerOf(req);
  let firstByte: number | undefined;
  let status: number | undefined;
  let proxyTrace: string | undefined;
  let reader: ReturnType<typeof usageReader> | undefined;
  let streamed = false;
  let finished = false;

  const finish = (outcome: TurnFacts["outcome"]) => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(idle);
    clearTimeout(total);
    const usage = reader?.done() ?? {};
    const { model, ...tokens } = usage;
    const facts: TurnFacts = {
      ...caller,
      durationMs: Math.round(performance.now() - started),
      instance: target.instance,
      method: req.method ?? "GET",
      outcome,
      path: pathOf(req.url),
      streamed,
      websocket: false,
      ...(firstByte === undefined
        ? {}
        : { firstByteMs: Math.round(firstByte - started) }),
      ...(model === undefined ? {} : { model }),
      ...(proxyTrace === undefined ? {} : { proxyTrace }),
      ...(status === undefined ? {} : { status }),
      ...(Object.keys(tokens).length === 0 ? {} : { tokens }),
    };
    // After the answer's last bytes have gone out, never before.
    setImmediate(() => {
      done(facts);
    });
  };

  const send = target.url.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = send({
    headers: passOn(req.rawHeaders, ["Host", target.url.host]),
    hostname: target.url.hostname,
    method: req.method,
    path: req.url,
    port: target.url.port === "" ? undefined : Number(target.url.port),
  });

  const cut = (outcome: TurnFacts["outcome"]) => {
    upstream.destroy();
    if (res.headersSent) {
      res.destroy();
    } else {
      res.writeHead(outcome === "timed-out" ? 504 : 502, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ error: `front door: ${outcome}` }));
    }
    finish(outcome);
  };
  // Silence counts from the answer's first byte: a model may think a long time before it.
  let idle: ReturnType<typeof setTimeout> | undefined;
  const total = setTimeout(() => {
    cut("timed-out");
  }, target.totalMs);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      cut("timed-out");
    }, target.idleMs);
  };

  // A limit on connecting only: once connected, the idle and total limits apply.
  upstream.on("socket", (socket) => {
    if (!socket.connecting) {
      return;
    }
    const connecting = setTimeout(() => {
      cut("timed-out");
    }, target.connectMs);
    socket.once("connect", () => {
      clearTimeout(connecting);
    });
    socket.once("close", () => {
      clearTimeout(connecting);
    });
  });
  upstream.on("error", () => {
    cut("upstream-failed");
  });
  upstream.on("response", (answer) => {
    firstByte = performance.now();
    touch();
    status = answer.statusCode;
    const trace = answer.headers["x-cpa-trace-id"];
    proxyTrace = Array.isArray(trace) ? trace[0] : trace;
    streamed = (answer.headers["content-type"] ?? "").includes(
      "text/event-stream"
    );
    const decompress = decompressorFor(answer.headers["content-encoding"]);
    reader = decompress === null ? undefined : usageReader(streamed);
    // The copy is read after decompressing it; the relayed bytes stay as the proxy sent them.
    let copyBroken = false;
    decompress?.on("data", (chunk: Buffer) => reader?.feed(chunk));
    decompress?.on("error", () => {
      copyBroken = true;
    });
    res.writeHead(
      answer.statusCode ?? 502,
      answer.statusMessage,
      passOn(answer.rawHeaders)
    );
    res.flushHeaders();
    // A copy of each piece goes to the usage reader; the piece itself goes out as it came.
    answer.on("data", (chunk: Buffer) => {
      touch();
      if (decompress === undefined) {
        reader?.feed(chunk);
      } else if (decompress !== null && !copyBroken) {
        decompress.write(chunk);
      }
    });
    answer.on("end", () => {
      if (decompress === undefined || decompress === null || copyBroken) {
        finish("completed");
        return;
      }
      // The last of the copy comes out of the decompressor after its input ends.
      decompress.once("end", () => {
        finish("completed");
      });
      decompress.once("error", () => {
        finish("completed");
      });
      decompress.end();
    });
    answer.pipe(res);
    answer.on("error", () => {
      cut("upstream-failed");
    });
  });

  // The caller hung up: close the proxy's request too, so the vendor stops.
  res.on("close", () => {
    if (!res.writableFinished) {
      upstream.destroy();
      finish("client-gone");
    }
  });
  req.pipe(upstream);
};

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
    const facts: TurnFacts = {
      ...callerOf(req),
      durationMs: Math.round(performance.now() - started),
      instance: target.instance,
      method: req.method ?? "GET",
      outcome,
      path: pathOf(req.url),
      streamed: true,
      websocket: true,
      ...(status === undefined ? {} : { status }),
    };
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
      if ((raw[i] ?? "").toLowerCase() !== "host") {
        lines.push(`${raw[i]}: ${raw[i + 1]}`);
      }
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) {
      upstream.write(head);
    }
    // The proxy's answer to the handshake, read from its first bytes (which pass on unchanged).
    upstream.once("data", (first: Buffer) => {
      const code = /^HTTP\/1\.[01] (?<code>\d{3})/u.exec(
        first.toString("latin1", 0, 16)
      )?.groups?.code;
      status = code === undefined ? undefined : Number(code);
    });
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
