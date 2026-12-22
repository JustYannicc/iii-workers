import { STATUS_CODES } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, FiberSet } from "effect";
import type { IIIWorker } from "iii-effect";

import { matchCap } from "./cap-keys.ts";
import { applyModelSuffix } from "./cap-reasoning.ts";
import { requestBound } from "./cap-request.ts";
import type { KeyCap } from "./cap-settings.ts";
import { makeCaps } from "./cap-state.ts";
import { refuseSocket } from "./model-routes.ts";
import { pathOf } from "./relay-headers.ts";
import { readBodyBytes } from "./request-body.ts";
import type { CurrentSettings } from "./settings.ts";
import type { StreamReading } from "./stream-output.ts";
import type { TurnFacts } from "./turn-contract.ts";

type RecordTurn = (facts: TurnFacts, reading?: StreamReading) => void;
type Reply = ServerResponse | Duplex;

const unsupported = JSON.stringify({
  error: {
    code: "cap_websocket_unsupported",
    message:
      "This key has a spending cap; the door cannot count WebSocket turns yet. Use HTTP streaming.",
  },
});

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
  refuseSocket(reply, `${status} ${STATUS_CODES[status]}`, body);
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
          run(admit.activate(entry));
        }
      },
      relay: (
        req: IncomingMessage,
        reply: Reply,
        start: (done: RecordTurn, body?: Buffer) => void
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
          // One socket may carry many turns. Refuse before reserving a request slot.
          refuseSocket(reply, "403 Forbidden", unsupported);
          return;
        }
        if (!cap.endpoints.includes(pathOf(req.url))) {
          refuse(reply, 403, "cap_not_allowed");
          return;
        }
        run(
          Effect.gen(function* check() {
            const body = yield* Effect.tryPromise(
              async () => await readBodyBytes(req)
            ).pipe(Effect.orElseSucceed(() => null));
            if (reply.destroyed) {
              return;
            }
            if (body === undefined) {
              refuse(reply, 413, "request_too_large");
              return;
            }
            if (body === null) {
              refuse(reply, 400, "invalid_request");
              return;
            }
            const bound = requestBound(body);
            if (bound === "duplicate") {
              refuse(reply, 400, "invalid_request");
              return;
            }
            if (
              bound.model === undefined ||
              !cap.models.includes(bound.model)
            ) {
              refuse(reply, 403, "cap_not_allowed");
              return;
            }
            bound.catalogueModel = applyModelSuffix(bound.model, bound);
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
            const turn = yield* Effect.callback<TurnFacts>((resume) => {
              start((facts, reading) => {
                if (reading !== undefined) {
                  bound.streamedOutput = reading.streamedOutput;
                  bound.reportedReasoning = reading.reportedReasoning;
                }
                resume(Effect.succeed(facts));
              }, body);
            });
            yield* result.finish(turn, bound, record);
          })
        );
      },
    };
  });
