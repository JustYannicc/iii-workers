import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf } from "./relay-headers.ts";
import { responseEnding } from "./team/answer.ts";
import { decodeObject } from "./team/request.ts";
import type { TurnFacts } from "./turn-contract.ts";

type Message = typeof Schema.JsonObject.Type;

const read = (bytes: Buffer) => {
  try {
    return decodeObject(bytes.toString("utf-8"));
  } catch {
    // A decoder error can contain the message itself.
    return null;
  }
};

const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.String)(value) && value.length <= 256 ? value : undefined;
const responseId = (event: Message) =>
  Schema.is(Schema.JsonObject)(event.response)
    ? identifier(event.response.id)
    : identifier(event.response_id);

interface Pending {
  readonly started: number;
  readonly preparation: boolean;
  readonly stream: string | undefined;
  id?: string;
  firstByteMs?: number;
}

// Bound the state a caller can leave waiting for an upstream that never answers.
const MAX_PENDING = 128;

export type RecordTurn = (facts: TurnFacts) => void;

export const socketTurns = (
  req: IncomingMessage,
  instance: string,
  record: RecordTurn,
  prepare: RecordTurn
) => {
  const caller = callerOf(req);
  const pending: Pending[] = [];
  const finish = (
    current: Pending,
    outcome: TurnFacts["outcome"],
    ending?: ReturnType<typeof responseEnding>
  ) => {
    const facts: TurnFacts = {
      ...caller,
      ...present({
        firstByteMs: current.firstByteMs,
        model: ending?.model,
        tokens: ending?.tokens,
      }),
      durationMs: Math.round(performance.now() - current.started),
      instance,
      method: "GET",
      outcome,
      path: "/v1/responses",
      status: 101,
      streamed: true,
      transport: "websocket",
      websocket: true,
    };
    setImmediate(current.preparation ? prepare : record, facts);
  };

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (
      !message ||
      !Schema.is(Schema.String)(message.type) ||
      !message.type.trim()
    ) {
      return false;
    }
    if (message.type === "response.create") {
      if (pending.length >= MAX_PENDING) {
        return false;
      }
      pending.push({
        started: performance.now(),
        preparation: message.generate === false,
        stream: identifier(message.stream_id),
      });
    }
    return true;
  };

  const received = (bytes: Buffer) => {
    const event = read(bytes);
    if (!event) {
      return;
    }
    // Responses are ordered within a stream. Named streams can finish in any order.
    const stream = identifier(event.stream_id);
    const current = pending.find((item) => item.stream === stream);
    if (!current) {
      return;
    }
    const id = responseId(event);
    if (id !== undefined && current.id !== undefined && id !== current.id) {
      return;
    }
    if (id !== undefined) {
      current.id = id;
    }
    current.firstByteMs ??= Math.round(performance.now() - current.started);
    const ending = responseEnding(event);
    if (ending) {
      pending.splice(pending.indexOf(current), 1);
      finish(current, ending.failed ? "upstream-failed" : "completed", ending);
    }
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    for (const current of pending.splice(0)) {
      finish(current, outcome);
    }
  };
  return { sent, received, close };
};
