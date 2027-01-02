// The front door's relay: a request in, a request the door builds for the proxy (upstream-request),
// the proxy's answer back unchanged (but for what model-list.ts adds to one model list), and the
// facts of the turn when it ends. Plain Node streams: the bytes never pass through Effect or the
// engine.
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { answerCopy } from "./answer-copy.ts";
import { listFailure } from "./cap-list-answer.ts";
import { dial, doorHeaders } from "./dial.ts";
import { present } from "./fields.ts";
import type { ModelLists } from "./model-list.ts";
import { wasInterrupted } from "./personal-drain.ts";
import { callerOf, passOn, pathOf } from "./relay-headers.ts";
import type { StreamReading } from "./stream-output.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { framingHeaders, upstreamHeaders } from "./upstream-request.ts";
import type { Framing } from "./upstream-request.ts";

export { callerOf } from "./relay-headers.ts";
export { relayUpgrade } from "./relay-upgrade.ts";

/** What the relay needs to know for one request: where to, and its limits. */
export interface Target {
  readonly instance: string;
  readonly url: URL;
  /** The door in front of the proxy: its Unix socket, and the key it knows the gateway by. */
  readonly door?: {
    readonly path: string;
    readonly key: string | undefined;
  };
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

/**
 * Relay one HTTP request to `target` and its answer back. `done` gets the turn's facts once the
 * answer has ended. A capped list has no turn and bypasses the usage reader and recorder.
 */
export const relayHttp = (
  req: IncomingMessage,
  res: ServerResponse,
  target: Target,
  framing: Framing,
  done: (facts: TurnFacts, reading?: StreamReading) => void,
  checkedBody?: Buffer,
  lists?: ModelLists
) => {
  const started = performance.now();
  const caller = callerOf(req);
  let firstByte: number | undefined;
  let status: number | undefined;
  let proxyTrace: string | undefined;
  let copy: ReturnType<typeof answerCopy> | undefined;
  let streamed = false;
  let upstreamSent = false;
  let finished = false;
  let release: ((sent?: () => void) => boolean) | undefined;

  const record = (outcome: TurnFacts["outcome"]) => {
    const reader = copy?.reader;
    const usage = reader?.done() ?? {};
    const { model, ...tokens } = usage;
    const reported = Object.keys(tokens).length > 0;
    const facts: TurnFacts = {
      ...caller,
      durationMs: Math.round(performance.now() - started),
      instance: target.instance,
      method: req.method ?? "GET",
      outcome:
        reader?.failed === true && outcome !== "interrupted"
          ? "upstream-failed"
          : outcome,
      upstreamSent,
      path: pathOf(req.url),
      streamed,
      transport: "http",
      websocket: false,
      ...(firstByte === undefined
        ? {}
        : { firstByteMs: Math.round(firstByte - started) }),
      ...(model === undefined ? {} : { model }),
      ...(proxyTrace === undefined ? {} : { proxyTrace }),
      ...(status === undefined ? {} : { status }),
      ...(reported
        ? {
            tokens:
              reader !== undefined && reader.reasoning > 0
                ? { ...tokens, reasoning: reader.reasoning }
                : tokens,
          }
        : {}),
      ...present({
        usageUnknown: !reported && outcome === "interrupted" ? true : undefined,
      } as const),
    };
    // After the answer's last bytes have gone out, never before.
    setImmediate(() => {
      done(
        facts,
        streamed &&
          reader?.failed === false &&
          (outcome === "client-gone" || outcome === "interrupted")
          ? reader?.cancellation
          : undefined
      );
    });
  };

  const finish = (outcome: TurnFacts["outcome"]) => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(idle);
    clearTimeout(total);
    if (lists?.limited) {
      return;
    }
    const result = wasInterrupted(req.socket) ? "interrupted" : outcome;
    if (copy === undefined) {
      record(result);
    } else {
      copy.drain(() => {
        record(result);
      });
    }
  };

  const send = target.url.protocol === "https:" ? httpsRequest : httpRequest;
  // A connection of its own for every request: nothing one caller sends can reach the proxy on a
  // connection another caller's request uses.
  const upstream = send({
    agent: false,
    headers: [
      ...upstreamHeaders(req.rawHeaders, target.url.host),
      ...doorHeaders(target),
      ...framingHeaders(framing),
    ],
    ...dial(target),
    method: req.method === "POST" ? "POST" : "GET",
    path: req.url,
  });

  const cut = (outcome: TurnFacts["outcome"]) => {
    if (finished) {
      return;
    }
    upstream.destroy();
    const breakOff = () => {
      res.destroy();
    };
    if (release?.(breakOff) === true) {
      // What had arrived goes out first, for as long as the caller takes it.
      const late = setTimeout(breakOff, target.idleMs);
      res.once("close", () => {
        clearTimeout(late);
      });
    } else if (lists?.limited) {
      listFailure(res);
    } else if (res.headersSent) {
      breakOff();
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
  // ClientRequest.finish means the request was handed to the connected
  // transport. Calling end() alone can still leave it waiting for a socket.
  upstream.once("finish", () => {
    upstreamSent = true;
  });
  upstream.on("error", () => {
    cut("upstream-failed");
  });
  upstream.on("response", (answer) => {
    upstreamSent = true;
    firstByte = performance.now();
    touch();
    if (lists?.limited) {
      const fail = () => {
        cut("upstream-failed");
      };
      answer.on("error", fail);
      res.once("finish", () => {
        finish("completed");
      });
      lists.limited(req, res, target, answer, touch, fail);
      return;
    }
    status = answer.statusCode;
    const trace = answer.headers["x-cpa-trace-id"];
    proxyTrace = Array.isArray(trace) ? trace[0] : trace;
    streamed = (answer.headers["content-type"] ?? "").includes(
      "text/event-stream"
    );
    const countDeltas = streamed && checkedBody !== undefined;
    copy = answerCopy(answer.headers["content-encoding"], streamed, {
      messages: pathOf(req.url) === "/v1/messages",
      countDeltas,
    });
    const { feed } = copy;
    const head = () => {
      res.writeHead(
        answer.statusCode ?? 502,
        answer.statusMessage,
        passOn(answer.rawHeaders)
      );
      res.flushHeaders();
    };
    // While the door reads the levels itself, the proxy's silence is not this answer's.
    release = lists?.hold(
      { answer, req, res, target },
      {
        sending: touch,
        untouched: head,
        waiting: () => {
          clearTimeout(idle);
        },
      }
    );
    if (release === undefined) {
      head();
    }
    res.on("drain", () => {
      if (!finished) {
        touch();
      }
    });
    // The proxy may finish with bytes still queued for a slow caller.
    res.once("finish", () => {
      finish("completed");
    });
    if (countDeltas) {
      // Count only writes flushed to the client socket. Pausing on a full
      // buffer preserves the backpressure that pipe supplies on other routes.
      answer.on("data", (chunk: Buffer) => {
        touch();
        const ready = res.write(chunk, (writeFailure) => {
          if (!writeFailure && !finished) {
            feed(chunk);
          }
        });
        if (!ready) {
          answer.pause();
          res.once("drain", () => {
            answer.resume();
          });
        }
      });
      answer.on("end", () => {
        res.end();
      });
    } else {
      answer.on("data", (chunk: Buffer) => {
        touch();
        feed(chunk);
      });
      if (release === undefined) {
        answer.pipe(res);
      }
    }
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
