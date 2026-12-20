import { STATUS_CODES } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, FiberSet } from "effect";
import type { IIIWorker } from "iii-effect";

import { matchCap } from "./cap-keys.ts";
import { countRequest } from "./cap-request.ts";
import type { UsageBound } from "./cap-request.ts";
import type { KeyCap } from "./cap-settings.ts";
import { makeCaps } from "./cap-state.ts";
import { refuseSocket } from "./model-routes.ts";
import type { CurrentSettings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";

type RecordTurn = (facts: TurnFacts) => void;
type Reply = ServerResponse | Duplex;

const refuse = (
  reply: Reply,
  status: number,
  code: string,
  retryAfter?: number
) => {
  const body = JSON.stringify({ error: { code } });
  if ("writeHead" in reply) {
    if (retryAfter !== undefined) {
      reply.setHeader("retry-after", String(retryAfter));
    }
    reply.writeHead(status, {
      "cache-control": "no-store",
      connection: "close",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    });
    reply.end(body);
    return;
  }
  refuseSocket(reply, `${status} ${STATUS_CODES[status]}`, body, retryAfter);
};

export const capDoor = (record: RecordTurn) =>
  Effect.gen(function* keyCaps() {
    const turns = yield* FiberSet.make();
    const run = yield* FiberSet.runtime(turns)<IIIWorker | CurrentSettings>();
    // The listener drains first. A relay signals completion on the next event loop
    // turn, so track it from admission through the last state write.
    yield* Effect.addFinalizer(() => FiberSet.awaitEmpty(turns));
    const admit = yield* makeCaps;
    const caps = new Map<string, KeyCap>();
    return {
      caps,
      configure: (entries: readonly KeyCap[]) => {
        caps.clear();
        for (const entry of entries) {
          caps.set(entry.sha256.toLowerCase(), entry);
        }
      },
      relay: (
        req: IncomingMessage,
        reply: Reply,
        start: (done: RecordTurn, wire?: UsageBound) => void
      ) => {
        const cap = caps.size === 0 ? undefined : matchCap(req, caps);
        if (cap === undefined) {
          start(record);
          return;
        }
        if (cap === "invalid") {
          refuse(reply, 400, "invalid_client_key");
          return;
        }
        if (!("writeHead" in reply)) {
          reply.pause();
          reply.once("error", () => {
            reply.destroy();
          });
        }
        run(
          Effect.gen(function* check() {
            const result = yield* admit(cap);
            if (reply.destroyed) {
              if ("finish" in result) {
                yield* result.finish();
              }
              return;
            }
            if ("status" in result) {
              refuse(reply, result.status, result.code, result.retryAfter);
              return;
            }
            const http = "writeHead" in reply;
            const bound = http ? countRequest(req) : { input: 0, output: 0 };
            const turn = yield* Effect.callback<TurnFacts>((resume) => {
              start(
                (facts) => {
                  resume(Effect.succeed(facts));
                },
                http ? undefined : bound
              );
            });
            yield* result.finish(turn, bound, record);
          })
        );
      },
    };
  });
