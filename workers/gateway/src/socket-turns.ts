import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import { responseEnding, responseUsage } from "./team/answer.ts";
import { decodeObject } from "./team/request.ts";
import type { SocketErrorFacts, TurnFacts } from "./turn-contract.ts";

type Message = typeof Schema.JsonObject.Type;
type Ending = NonNullable<ReturnType<typeof responseEnding>>;

const read = (bytes: Buffer) => {
  try {
    return decodeObject(bytes.toString("utf-8"));
  } catch {
    // A decoder error can contain the message itself.
    return null;
  }
};

const object = (value: Schema.Json | undefined) =>
  Schema.is(Schema.JsonObject)(value) ? value : undefined;

const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.NonEmptyString)(value) && value.trim() ? value : undefined;

const fingerprint = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);

const MAX_CLIENT_EVENTS = 128;

interface ResponseRecord {
  readonly clientKey: string | undefined;
  readonly started: number;
  readonly preparation: boolean;
  readonly requestAttribution: NonNullable<TurnFacts["requestAttribution"]>;
  tokens?: TurnFacts["tokens"];
}

const outcomeOf = (ending: Ending) => {
  if (ending.interrupted) {
    return "client-gone";
  }
  return ending.failed ? "upstream-failed" : "completed";
};

export type RecordTurn = (facts: TurnFacts) => void;

export const socketTurns = (
  req: IncomingMessage,
  instance: string,
  record: RecordTurn,
  prepare: RecordTurn,
  socketError: (facts: SocketErrorFacts) => void
) => {
  const started = performance.now();
  const socket = {
    ...callerOf(req),
    instance,
    method: "GET",
    path: pathOf(req.url),
    streamed: true,
    transport: "websocket",
    websocket: true,
  } as const;
  const handshake = (outcome: TurnFacts["outcome"], status?: number) => {
    setImmediate(record, {
      ...socket,
      ...present({ status }),
      outcome,
      durationMs: Math.round(performance.now() - started),
    });
  };

  // Only the proxy opens a response. Keep finished keys until socket close
  // so a repeated terminal or a late event cannot open it again.
  const open = new Map<string, ResponseRecord>();
  const finished = new Set<string>();
  // Only recent client metadata is needed for explicit references. Once a
  // response opens, its link lives until that response ends.
  const requests = new Map<string, "prepare" | "generate" | "control">();
  const linked = new Map<string, string>();

  const finish = (
    responseKey: string,
    current: ResponseRecord,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    open.delete(responseKey);
    if (current.clientKey !== undefined) {
      linked.delete(current.clientKey);
    }
    finished.add(responseKey);
    const facts: TurnFacts = {
      ...socket,
      ...present({
        model: ending?.model,
        tokens: ending ? ending.tokens : current.tokens,
      }),
      responseKey,
      requestAttribution: current.requestAttribution,
      durationMs: Math.round(performance.now() - current.started),
      outcome,
      status: 101,
    };
    setImmediate(current.preparation ? prepare : record, facts);
  };

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (!message || identifier(message.type) === undefined) {
      return false;
    }
    // No queue of client messages. A late interrupt may get no reply at all.
    const id = identifier(message.event_id);
    if (id !== undefined && message.type !== "response.interrupt") {
      const key = fingerprint(id);
      if (requests.size >= MAX_CLIENT_EVENTS) {
        const oldest = requests.keys().next().value;
        if (oldest !== undefined) {
          requests.delete(oldest);
        }
      }
      if (message.type === "response.create" && message.generate === false) {
        requests.set(key, "prepare");
      } else {
        const generate =
          message.type === "response.create" ||
          message.type === "response.append";
        requests.set(key, generate ? "generate" : "control");
      }
    }
    return true;
  };

  const begin = (
    responseKey: string,
    prewarm: boolean,
    event: Message,
    response: Message | undefined
  ) => {
    if (finished.has(responseKey)) {
      return;
    }
    const current = open.get(responseKey);
    if (current) {
      return current;
    }
    const eventId =
      identifier(response?.event_id) ?? identifier(event.client_event_id);
    const key = eventId === undefined ? undefined : fingerprint(eventId);
    const request = key === undefined ? undefined : requests.get(key);
    let clientKey: string | undefined;
    if (
      key !== undefined &&
      (request === "prepare" || request === "generate") &&
      !linked.has(key)
    ) {
      clientKey = key;
      requests.delete(key);
      linked.set(key, responseKey);
    }
    const association = clientKey === undefined ? "unknown" : "client-event";
    const opened: ResponseRecord = {
      clientKey,
      started: performance.now(),
      preparation:
        prewarm || (clientKey !== undefined && request === "prepare"),
      requestAttribution: prewarm ? "prewarm" : association,
    };
    open.set(responseKey, opened);
    return opened;
  };

  const refused = (event: Message, ending: Ending) => {
    const error = object(event.error) ?? object(object(event.response)?.error);
    const eventId = identifier(error?.event_id) ?? identifier(event.event_id);
    const key = eventId === undefined ? undefined : fingerprint(eventId);
    const responseKey = key === undefined ? undefined : linked.get(key);
    if (responseKey !== undefined) {
      const current = open.get(responseKey);
      if (current) {
        finish(responseKey, current, "upstream-failed", ending);
        return;
      }
    }
    const matched = key !== undefined && requests.delete(key);
    const status = Schema.is(Schema.Int)(event.status)
      ? event.status
      : undefined;
    setImmediate(socketError, {
      instance,
      attribution: matched ? "client-event" : "unattributed",
      ...present({ status }),
    });
  };

  const received = (bytes: Buffer) => {
    const event = read(bytes);
    if (!event) {
      return;
    }
    const response = object(event.response);
    const ending = responseEnding(event);
    const id =
      identifier(response?.id) ??
      identifier(event.response_id) ??
      identifier(object(event.error)?.response_id);
    if (id === undefined) {
      if (ending?.failed === true) {
        refused(event, ending);
      }
      return;
    }
    // CLIProxyAPI's synthetic prewarm emits created and completed with
    // the same resp_prewarm_ ID. A zero token count alone proves nothing.
    const responseKey = fingerprint(id);
    const current = begin(
      responseKey,
      id.startsWith("resp_prewarm_"),
      event,
      response
    );
    if (!current) {
      return;
    }
    if (ending) {
      finish(responseKey, current, outcomeOf(ending), ending);
    } else {
      const usage = responseUsage(event);
      if (usage) {
        current.tokens = { ...current.tokens, ...usage };
      }
    }
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    for (const [key, current] of open) {
      finish(key, current, outcome);
    }
    requests.clear();
    finished.clear();
  };
  return { sent, received, close, handshake };
};
