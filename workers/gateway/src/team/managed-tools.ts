import type { IncomingMessage, ServerResponse } from "node:http";

import type { PreparedUsage } from "@iii-workers/pools-tools/server";
import {
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";
import type { boundAccessClient } from "access/client";
import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { toolUpload } from "./identity.ts";
import {
  frame,
  notFound,
  readBytes,
  send,
  unavailable,
  unknown,
  utf8,
} from "./managed-framing.ts";
import type { Answer, Row } from "./managed-framing.ts";
import type { RunTask } from "./managed-models.ts";
import { productionToolIntake } from "./tool-intake.ts";

export interface ToolSources {
  readonly access: Pick<
    ReturnType<typeof boundAccessClient>,
    "verifyTools" | "consumeTools"
  >;
  readonly collector: Pick<PreparedUsage, "prepare"> | null;
  readonly run: RunTask;
  readonly fresh: () => boolean;
}

const invalid: Answer = { status: 400, code: "invalid_request" };
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Json))
);

// Keep the entire claim under one upload permit. The preflight never
// supplies identity or directory evidence. Only the consumed key can do so.
const intake = (
  sources: ToolSources,
  key: string,
  body: readonly Schema.Json[],
  until: number,
  failure: { answer: Answer }
) =>
  Effect.gen(function* admit() {
    const run = Effect.runPromiseWith(
      yield* Effect.context<SqlClient.SqlClient>()
    );
    const settle = async (signal: AbortSignal): Promise<Answer> => {
      const active = () =>
        !signal.aborted && performance.now() < until && sources.fresh();
      if (!sources.collector || !active()) {
        return unavailable;
      }
      try {
        await sources.access.verifyTools(key, signal);
        if (!active()) {
          return unavailable;
        }
        const accept = productionToolIntake(
          {
            consumeTools: async (bearer, deadline) => {
              if (!active()) {
                throw new Error("Tool intake closed");
              }
              failure.answer = unknown;
              return await sources.access.consumeTools(bearer, deadline, () => {
                // Only the transport can rule out a POST. The upload clock
                // starts before the claim's own five-second deadline.
                if (
                  !signal.aborted &&
                  deadline?.aborted === false &&
                  performance.now() < until
                ) {
                  failure.answer = unavailable;
                }
              });
            },
          },
          sources.collector,
          async (task, abort) =>
            await run(task.pipe(privateSql), { signal: abort })
        );
        const accepted = await accept(key, body, signal, until);
        return accepted ? { status: 204 } : invalid;
      } catch (error) {
        if (isAccessDenied(error) || isAccessForbidden(error)) {
          return {
            status: isAccessDenied(error) ? 401 : 403,
            code: "access_denied",
          };
        }
        return isAccessRateLimited(error)
          ? { status: 429, code: "rate_limited", retryAfter: 1 }
          : failure.answer;
      }
    };
    // Access can still commit after a disconnect. Do not return the permit
    // until the claim has released or discarded its reservation.
    let pending: Promise<Answer> | undefined;
    return yield* Effect.promise(async (signal) => {
      pending = settle(signal);
      return await pending;
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.promise(async () => {
          await pending;
        })
      )
    );
  });

export const serveTools = async (
  req: IncomingMessage,
  res: ServerResponse,
  row: Row,
  sources: ToolSources | undefined,
  serving: () => boolean
) => {
  const upload = toolUpload(req, res);
  if (!upload) {
    send(res, notFound);
    return;
  }
  const failure = { answer: unavailable };
  upload.onTimeout(() => {
    send(res, failure.answer);
  });
  const finish = (answer: Answer) => {
    if (upload.active()) {
      send(res, answer);
    }
  };
  try {
    if (!sources) {
      finish(notFound);
      return;
    }
    const framed = frame(req, row);
    if (!framed.ok || framed.session === undefined) {
      finish(framed.ok ? invalid : framed.answer);
      return;
    }
    if (!sources.collector || !serving() || !upload.active()) {
      finish(unavailable);
      return;
    }
    const bytes = await readBytes(req, row.maxBodyBytes, upload.signal);
    const body = decode(bytes && utf8(bytes));
    if (body._tag === "None") {
      finish(invalid);
      return;
    }
    if (!serving() || !upload.active()) {
      finish(unavailable);
      return;
    }
    const reply = await sources.run(
      intake(sources, framed.session, body.value, upload.until, failure),
      upload.signal
    );
    finish(reply);
  } catch {
    finish(failure.answer);
  } finally {
    upload.stop();
  }
};
