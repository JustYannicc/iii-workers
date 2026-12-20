// The front door's relay: a request in, a request the door builds for the proxy (upstream-request),
// the proxy's answer back unchanged, and the facts of the turn when it ends. Plain Node streams:
// the bytes never pass through Effect or the engine.
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Transform } from "node:stream";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from "node:zlib";

import { callerOf, passOn, pathOf } from "./relay-headers.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { framingHeaders, upstreamHeaders } from "./upstream-request.ts";
import type { Framing } from "./upstream-request.ts";
import { usageReader } from "./usage.ts";

export { callerOf } from "./relay-headers.ts";
export { relayUpgrade } from "./relay-upgrade.ts";

/** What the relay needs to know for one request: where to, and its limits. */
export interface Target {
  readonly instance: string;
  readonly url: URL;
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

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

/**
 * Relay one HTTP request to `target` and its answer back. `done` gets the turn's facts once the
 * answer has ended, however it ended; it is called exactly once.
 */
export const relayHttp = (
  req: IncomingMessage,
  res: ServerResponse,
  target: Target,
  framing: Framing,
  done: (facts: TurnFacts) => void,
  checkedBody?: Buffer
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
  // A connection of its own for every request: nothing one caller sends can reach the proxy on a
  // connection another caller's request uses.
  const upstream = send({
    agent: false,
    headers: [
      ...upstreamHeaders(req.rawHeaders, target.url.host),
      ...framingHeaders(framing),
    ],
    hostname: target.url.hostname,
    method: req.method === "POST" ? "POST" : "GET",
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
  if ("body" in framing && framing.body === "none") {
    req.resume();
    upstream.end();
  } else if (checkedBody === undefined) {
    req.pipe(upstream);
  } else {
    upstream.end(checkedBody);
  }
};
