import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect, FiberSet } from "effect";
import { constVoid } from "effect/Function";
import type { IIIWorker } from "iii-effect";

import { notAllowed, refuse, refuseAdmission } from "./cap-answer.ts";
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
import { turnDrain } from "./turn-drain.ts";

type RecordTurn = (facts: TurnFacts, reading?: StreamReading) => void;
type Reply = ServerResponse | Duplex;

const unsupported = JSON.stringify({
  error: {
    code: "cap_websocket_unsupported",
    message:
      "This key has a spending cap; the door cannot count WebSocket turns yet. Use HTTP streaming.",
  },
});

export const capDoor = (record: RecordTurn) =>
  Effect.gen(function* keyCaps() {
    const turns = yield* turnDrain("HTTP turns");
    const run = yield* FiberSet.runtime(turns)<IIIWorker | CurrentSettings>();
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
        start: (
          done: RecordTurn,
          body?: Buffer,
          models?: readonly string[]
        ) => void
      ) => {
        const cap = caps.size === 0 ? undefined : matchCap(req, caps);
        if (cap === undefined) {
          if ("writeHead" in reply) {
            // HTTP can still be decoding its copy after the socket closes.
            run(
              Effect.callback<undefined>((resume) => {
                start((facts) => {
                  record(facts);
                  resume(Effect.undefined);
                });
              })
            );
          } else {
            // WebSocket records are handed over in the close handler.
            start(record);
          }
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
        const path = pathOf(req.url);
        if (req.method === "GET" && path === "/v1/models") {
          start(constVoid, undefined, cap.models);
          return;
        }
        if (!cap.endpoints.includes(path)) {
          notAllowed(reply, "path");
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
              notAllowed(reply, "model");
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
              refuseAdmission(reply, result, cap.timeZone);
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
            if (turn.outcome === "interrupted") {
              // Only the cap tally needs a conservative charge for a cut reply.
              record(turn);
              yield* result.finish(turn, bound);
              return;
            }
            let recorded = false;
            yield* result
              .finish(turn, bound, (priced) => {
                recorded = true;
                record(priced);
              })
              .pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    // A stalled price lookup must not swallow the provider's counts.
                    if (!recorded) {
                      record(turn);
                    }
                  })
                )
              );
          })
        );
      },
    };
  });
