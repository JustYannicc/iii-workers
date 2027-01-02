import { once } from "node:events";
import { createServer } from "node:http";
// Stand-ins for what the store touches: iii's state worker with a private namespace (the
// accessors answer `function_not_found` until the claim, as on the engine) and iii's storage
// worker, whose signed addresses point at a server on loopback that keeps objects in memory.
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, implement, serve, testLayer } from "iii-effect";
import { queueNotice } from "iii-effect-adapters/device-notice";
import { deleteObject, presignUrl } from "iii-effect-adapters/storage";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { claimNamespace, privateAccessors } from "iii-effect/private-state";

import { transcriptionMoved } from "../src/contracts.ts";
import { transcriptionMovedLive } from "../src/handlers.ts";
import { StoredCapture } from "../src/store-record.ts";
import type { CaptureRecord } from "../src/store-record.ts";

export interface Sent {
  readonly functionId: string;
  readonly payload: unknown;
}

const OBJECT_PATH = /^\/o\//u;

/** Objects by key, answered on loopback: GET and PUT under /o/<key>. */
export const storageServer = async () => {
  const objects = new Map<string, Buffer>();
  const failing = { puts: false };
  const server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const key = decodeURIComponent(path).replace(OBJECT_PATH, "");
    if (request.method === "PUT") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        if (failing.puts) {
          response.writeHead(500).end();
          return;
        }
        objects.set(key, Buffer.concat(chunks));
        response.writeHead(200).end();
      });
      return;
    }
    const found = objects.get(key);
    if (found === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-length": String(found.length) });
    response.end(found);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    base: `http://127.0.0.1:${port}/o/`,
    close: async () => {
      server.close();
      await once(server, "close");
    },
    failing,
    objects,
  };
};

const PRIVATE = "capture::state::";
export const privateState = privateAccessors("capture", StoredCapture);
const stored = Schema.decodeUnknownSync(StoredCapture);

/** The record a swap writes. */
export const writtenBy = ({ payload }: Sent) =>
  stored(Schema.decodeUnknownSync(privateState.swap.input)(payload).value);

const notFound = (functionId: string) =>
  Effect.fail(
    new CallFailed({
      code: "function_not_found",
      functionId,
      message: `${functionId} is not registered`,
    })
  );

/** What the router answers when the model behind it refuses. */
export interface ModelFailure {
  readonly content: readonly [];
  readonly error_details: {
    readonly resets_at_ms: number;
    readonly usage_limit: boolean;
  } | null;
  readonly error_kind: string;
  readonly error_message: string;
  readonly stop_reason: string;
}

interface Stop {
  failed?: ModelFailure;
  reason: string;
}

interface TranscriptWrite {
  landed: () => void;
  timeout: string;
}

/** A test worker named `capture` whose state and storage calls these stand-ins answer. */
export const storeWorld = (
  base: string,
  objects: Map<string, Buffer>,
  title?: () => string,
  /** A chat model behind the router, given what it was sent and answering with plain text. */
  chat?: (sent: string) => string,
  /** The worker every call comes from, as the engine would say. */
  caller = "capture"
) => {
  const failures = new Map<string, string>();
  /** Why the chat model ended its answer. */
  const stop: Stop = { reason: "end" };
  /** What a function refuses with, as the message a stock worker answers. */
  const refusals = new Map<string, string>();
  /** Loses the answer to a transcript's write, which `landed` can use before the caller knows. */
  const transcriptWrite: TranscriptWrite = {
    landed: () => {
      // Nothing happens in between unless a test says so.
    },
    timeout: "none",
  };
  /** While full, a durable write changes memory and then fails, as the state worker's does. */
  const disk = { full: false };
  const claims = new Set<string>();
  const records = new Map<string, CaptureRecord>();
  const sent: Sent[] = [];
  const standIns = serve(
    transcriptionMovedLive,
    implement(claimNamespace, ({ scopes }) =>
      Effect.sync(() => {
        const fresh = scopes.filter((scope) => !claims.has(scope));
        for (const scope of fresh) {
          claims.add(scope);
        }
        return {
          claimed: fresh.length > 0,
          functions: Object.values(privateState).map(({ id }) => id),
          scopes: [...claims],
        };
      })
    ),
    implement(privateState.get, ({ key }) =>
      Effect.sync(() => records.get(key) ?? null)
    ),
    implement(privateState.list, () =>
      Effect.sync(() => [...records.values()])
    ),
    // Without `expected`, as the store sends it: written only when the key is absent.
    implement(privateState.swap, ({ key, value, expected }) =>
      Effect.sync(() => {
        const current = records.get(key);
        if (!isDeepStrictEqual(current, expected)) {
          return { durable: true, swapped: false } as const;
        }
        records.set(key, stored(value));
        return { durable: true, swapped: true } as const;
      })
    ),
    implement(presignUrl, ({ key }) =>
      Effect.succeed({
        expires_at: "2099-01-01T00:00:00Z",
        url: `${base}${encodeURIComponent(key)}?sig=x`,
      })
    ),
    implement(deleteObject, ({ key }) =>
      Effect.sync(() => ({ deleted: objects.delete(key) }))
    )
  );
  const { layer: notices, queue } = deviceQueue();
  const delivery = { beforeSend: Effect.void };
  const layer = Layer.merge(standIns, notices).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        intercept: ({ functionId, payload }, proceed) => {
          sent.push({ functionId, payload });
          if (functionId === queueNotice.id) {
            return Effect.andThen(delivery.beforeSend, proceed);
          }
          if (
            functionId === privateState.swap.id &&
            transcriptWrite.timeout !== "none" &&
            writtenBy({ functionId, payload }).transcript !== undefined
          ) {
            const lostReply = transcriptWrite.timeout === "after";
            transcriptWrite.timeout = "none";
            const timeout = Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId,
                message: "index timed out",
              })
            );
            return lostReply
              ? proceed.pipe(
                  Effect.andThen(Effect.sync(transcriptWrite.landed)),
                  Effect.andThen(timeout)
                )
              : timeout;
          }
          if (functionId === privateState.swap.id && disk.full) {
            return proceed.pipe(
              Effect.andThen(
                Effect.fail(
                  new CallFailed({
                    code: "invocation_failed",
                    functionId,
                    message:
                      "FLUSH_ERROR: private state could not be persisted",
                  })
                )
              )
            );
          }
          const refusal = refusals.get(functionId);
          if (refusal !== undefined) {
            return Effect.fail(
              new CallFailed({
                code: "invocation_failed",
                functionId,
                message: refusal,
              })
            );
          }
          const code = failures.get(functionId);
          if (code !== undefined) {
            return Effect.fail(
              new CallFailed({ code, functionId, message: "test failure" })
            );
          }
          if (title !== undefined && functionId === "router::title") {
            return Effect.succeed({
              model: "p::test",
              title: title(),
            });
          }
          if (chat && functionId === "router::route") {
            return Effect.succeed({ candidates: ["p"], provider: "p" });
          }
          if (chat && functionId === "router::models::get") {
            return Effect.succeed({
              model: {
                id: "test",
                provider: "p",
                supports_structured_output: true,
              },
            });
          }
          if (chat && functionId === "router::complete") {
            return Effect.succeed({
              message: {
                content: [
                  {
                    type: "text",
                    text: chat(JSON.stringify(payload)),
                  },
                ],
                model: "test",
                provider: "p",
                role: "assistant",
                stop_reason: stop.reason,
                ...stop.failed,
                timestamp: 0,
                usage: { cache_read: 0, cost_usd: 0, input: 10, output: 5 },
              },
              model: "test",
              provider: "p",
            });
          }
          return functionId.startsWith(PRIVATE) && claims.size === 0
            ? notFound(functionId)
            : proceed;
        },
        name: "capture",
        observed: (functionId) => functionId === transcriptionMoved.id,
      })
    )
  );
  return {
    claims,
    delivery,
    disk,
    failures,
    layer,
    queue,
    records,
    refusals,
    sent,
    stop,
    transcriptWrite,
  };
};
